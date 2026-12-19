import Foundation
import HiyCore

// MARK: - Errors

public enum RelayError: Error, Equatable, Sendable {
    case invalidIdempotencyKey
    case invalidPreparedID
    /// The request never completed (offline, timeout, TLS).
    case transport(String)
    /// The relay answered with an error body: `{ "error": { "code", "message", "cause"? } }`.
    /// `cause` is the decoded Soroban diagnostic, when the failure came from the network.
    case server(status: Int, code: String, message: String, cause: String?)
    case unexpectedStatus(Int)
    case invalidResponse(String)
    /// The relay is on another network than the app is configured for.
    case networkMismatch(expected: String, actual: String)
}

// MARK: - Transport

public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionTransport: HTTPTransport {
    private let session: URLSession

    public init(session: URLSession = .shared) { self.session = session }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw RelayError.invalidResponse("not an HTTP response") }
        return (data, http)
    }
}

// MARK: - Wire types (docs/relay-v1.md)

public struct DeployedAccount: Sendable, Equatable {
    public let address: StellarAddress
    /// `nil` when the relay did not send a deploy transaction because the account was already on chain
    /// and the relay does not know the original hash.
    public let txHash: String?
}

public struct PreparedHiy: Sendable, Equatable {
    public let preparedID: String
    /// base64 XDR of the unsigned `SorobanAuthorizationEntry`.
    public let authEntryXDR: String
    public let latestLedger: UInt32
    public let networkPassphrase: String
}

public enum HiyState: String, Sendable, Equatable, Decodable {
    /// Prepared, not submitted yet.
    case prepared
    /// Submitted to the network, no final result yet.
    case pending
    case success
    case failed
    /// Closed by the relay after three rejected submits (D-028). Nothing was sent. The client must prepare a
    /// new transfer with a new idempotency key; submitting this one again is `409 conflict`.
    case rejected
}

public struct SubmittedHiy: Sendable, Equatable {
    public let txHash: String
    public let status: HiyState
}

public struct HiyStatus: Sendable, Equatable {
    public let preparedID: String
    public let status: HiyState
    public let txHash: String?
    /// Set when `status` is `failed` (the transaction failed on chain) or `rejected` (the last rejection).
    public let failure: Failure?

    public struct Failure: Sendable, Equatable, Decodable {
        public let code: String
        public let message: String
        public let cause: String?
    }
}

// MARK: - Client

/// The app's side of the relay protocol (D-021): the relay builds and funds every transaction, the
/// client only ever signs an authorization entry. All amounts are base-unit integer strings; binary
/// values are lowercase hex.
public struct RelayClient: Sendable {
    public let baseURL: URL
    public let network: NetworkConfig
    private let transport: any HTTPTransport

    public init(baseURL: URL, network: NetworkConfig, transport: any HTTPTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.network = network
        self.transport = transport
    }

    public static func newIdempotencyKey() -> String { UUID().uuidString.lowercased() }

    // MARK: Endpoints

    /// `POST /v1/accounts/predict`: the C address the factory will create for this passkey.
    public func predictAccount(credentialID: Data, publicKey65: Data) async throws -> StellarAddress {
        let body = AccountRequest(credentialId: credentialID.hexString, publicKey: publicKey65.hexString, idempotencyKey: nil)
        let response: PredictResponse = try await post("/v1/accounts/predict", body)
        return try contractAddress(response.address, field: "address")
    }

    /// `POST /v1/accounts/deploy`: idempotent on `idempotencyKey`. Factory only.
    public func deployAccount(credentialID: Data, publicKey65: Data, idempotencyKey: String) async throws -> DeployedAccount {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = AccountRequest(credentialId: credentialID.hexString, publicKey: publicKey65.hexString, idempotencyKey: idempotencyKey)
        let response: DeployResponse = try await post("/v1/accounts/deploy", body)
        return DeployedAccount(
            address: try contractAddress(response.address, field: "address"),
            txHash: try response.txHash.map(transactionHash)
        )
    }

    /// `POST /v1/hiys/prepare`: the relay simulates the transfer and returns the entry to sign.
    public func prepareHiy(intent: TransferIntent, reason: String? = nil, askID: String? = nil, voiceID: String? = nil, billID: String? = nil, idempotencyKey: String) async throws -> PreparedHiy {
        try Self.validate(idempotencyKey: idempotencyKey)
        let note = reason.flatMap { $0.isEmpty ? nil : $0 }
        let body = PrepareRequest(
            from: intent.from.string, to: intent.to.string, amount: intent.amount.baseUnitsString, idempotencyKey: idempotencyKey, reason: note, askId: askID, voiceId: voiceID, billId: billID)
        return try preparedHiy(from: try await post("/v1/hiys/prepare", body))
    }

    /// `POST /v1/hiys/submit`: the relay re-checks the entry, simulates in enforcing mode,
    /// submits and waits for the result.
    public func submitHiy(preparedID: String, signed: SignedAuthEntry) async throws -> SubmittedHiy {
        try Self.validate(preparedID: preparedID)
        let body = SubmitRequest(
            preparedId: preparedID, signedAuthEntryXdr: signed.entryXDR, signatureExpirationLedger: signed.signatureExpirationLedger)
        return try submittedHiy(from: try await post("/v1/hiys/submit", body))
    }

    /// `GET /v1/hiys/:preparedId`
    public func hiyStatus(preparedID: String) async throws -> HiyStatus {
        try Self.validate(preparedID: preparedID)
        return try hiyStatus(from: try await send(request(method: "GET", path: "/v1/hiys/\(preparedID)", body: nil)), expecting: preparedID)
    }

    // MARK: Shared response handling (v1 transfers and v2 claims answer with the same bodies)

    func preparedHiy(from response: PrepareResponse) throws -> PreparedHiy {
        guard response.networkPassphrase == network.passphrase else {
            throw RelayError.networkMismatch(expected: network.passphrase, actual: response.networkPassphrase)
        }
        guard !response.authEntryXdr.isEmpty else { throw RelayError.invalidResponse("authEntryXdr is empty") }
        try Self.validate(preparedID: response.preparedId, asResponse: true)
        return PreparedHiy(
            preparedID: response.preparedId, authEntryXDR: response.authEntryXdr,
            latestLedger: response.latestLedger, networkPassphrase: response.networkPassphrase)
    }

    func submittedHiy(from response: SubmitResponse) throws -> SubmittedHiy {
        SubmittedHiy(txHash: try transactionHash(response.txHash), status: response.status)
    }

    func hiyStatus(from response: StatusResponse, expecting preparedID: String) throws -> HiyStatus {
        guard response.preparedId == preparedID else { throw RelayError.invalidResponse("preparedId does not match the request") }
        return HiyStatus(
            preparedID: response.preparedId, status: response.status,
            txHash: try response.txHash.map(transactionHash), failure: response.error)
    }

    // MARK: Validation

    /// 1 to 128 characters of `[A-Za-z0-9._:-]` that start with a letter or a digit, so an identifier can
    /// never be `.` or `..` and can never smuggle a separator into a URL path or a log line.
    static func validate(idempotencyKey: String) throws {
        guard Self.isSafeIdentifier(idempotencyKey) else { throw RelayError.invalidIdempotencyKey }
    }

    static func validate(preparedID: String, asResponse: Bool = false) throws {
        guard Self.isSafeIdentifier(preparedID) else {
            throw asResponse ? RelayError.invalidResponse("preparedId is malformed") : RelayError.invalidPreparedID
        }
    }

    private static func isSafeIdentifier(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard (1...128).contains(bytes.count), isAlphanumeric(bytes[0]) else { return false }
        return bytes.allSatisfy { isAlphanumeric($0) || $0 == UInt8(ascii: "-") || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: ":") }
    }

    private static func isAlphanumeric(_ byte: UInt8) -> Bool {
        (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z")) || (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z"))
            || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))
    }

    func contractAddress(_ text: String, field: String) throws -> StellarAddress {
        do {
            return try StellarAddress(text, expecting: .contract)
        } catch {
            throw RelayError.invalidResponse("\(field) is not a valid contract address")
        }
    }

    func transactionHash(_ text: String) throws -> String {
        guard Self.isTransactionHash(text) else { throw RelayError.invalidResponse("txHash is not 64 lowercase hex characters") }
        return text
    }

    static func isTransactionHash(_ text: String) -> Bool {
        text.utf8.count == 64 && text.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
    }

    // MARK: HTTP

    func post<Body: Encodable, Response: Decodable>(_ path: String, _ body: Body) async throws -> Response {
        try await send(request(method: "POST", path: path, body: try JSONEncoder().encode(body)))
    }

    func request(method: String, path: String, body: Data?, query: [URLQueryItem] = []) -> URLRequest {
        var url = baseURL.appendingPathComponent(path)
        if !query.isEmpty, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            components.queryItems = query
            url = components.url ?? url
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        // /submit waits for the transaction to land, which can take a while.
        request.timeoutInterval = 60
        return request
    }

    func send<Response: Decodable>(_ request: URLRequest) async throws -> Response {
        let data = try await sendRaw(request)
        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw RelayError.invalidResponse(String(describing: error))
        }
    }

    /// The body of a successful answer, undecoded. Errors are mapped exactly as for `send`.
    func sendRaw(_ request: URLRequest) async throws -> Data {
        let data: Data
        let http: HTTPURLResponse
        do {
            (data, http) = try await transport.send(request)
        } catch let error as RelayError {
            throw error
        } catch {
            throw RelayError.transport(error.localizedDescription)
        }
        guard (200..<300).contains(http.statusCode) else {
            if let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: data) {
                throw RelayError.server(
                    status: http.statusCode, code: envelope.error.code, message: envelope.error.message, cause: envelope.error.cause)
            }
            throw RelayError.unexpectedStatus(http.statusCode)
        }
        return data
    }
}

// MARK: - JSON bodies

private struct AccountRequest: Encodable {
    let credentialId: String
    let publicKey: String
    let idempotencyKey: String?
}

private struct PrepareRequest: Encodable {
    let from: String
    let to: String
    let amount: String
    let idempotencyKey: String
    /// A note of up to 280 characters; left out when there is none.
    let reason: String?
    /// The ask this hiy pays (D-077). The relay checks the payer, the asker and the amount.
    let askId: String?
    /// A voice note uploaded for this recipient (D-079). The relay checks the sender and the recipient.
    let voiceId: String?
    /// The bill whose share this hiy pays (D-091). The relay checks the payer, the creator and the amount.
    let billId: String?
}

struct SubmitRequest: Encodable {
    let preparedId: String
    let signedAuthEntryXdr: String
    let signatureExpirationLedger: UInt32
}

private struct PredictResponse: Decodable { let address: String }
private struct DeployResponse: Decodable { let address: String; let txHash: String? }

struct PrepareResponse: Decodable {
    let preparedId: String
    let authEntryXdr: String
    let latestLedger: UInt32
    let networkPassphrase: String
}

struct SubmitResponse: Decodable { let txHash: String; let status: HiyState }

struct StatusResponse: Decodable {
    let preparedId: String
    let status: HiyState
    let txHash: String?
    let error: HiyStatus.Failure?
}

private struct ErrorEnvelope: Decodable {
    struct Body: Decodable {
        let code: String
        let message: String
        let cause: String?
    }

    let error: Body
}
