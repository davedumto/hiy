import CryptoKit
import Foundation
import HiyCore
import HiyPasskey
import HiyStellar
import XCTest
@testable import HiyMacUI

/// Replies to the relay's HTTP calls from a script, keyed by "METHOD /path", and remembers every request.
actor ScriptedTransport: HTTPTransport {
    struct Reply {
        var status = 200
        var body: Data
    }

    private var replies: [String: [Reply]]
    private let failure: (any Error)?
    private(set) var requests: [URLRequest] = []

    init(_ replies: [String: [Reply]] = [:], failing failure: (any Error)? = nil) {
        self.replies = replies
        self.failure = failure
    }

    func add(_ key: String, _ reply: Reply) { replies[key, default: []].append(reply) }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        if let failure { throw failure }
        let key = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        guard var queue = replies[key], !queue.isEmpty else { throw ScriptError.unexpected(key) }
        let reply = queue.count > 1 ? queue.removeFirst() : queue[0]
        replies[key] = queue
        return (reply.body, HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: nil)!)
    }

    /// The JSON body of the requests sent to `key`, oldest first.
    func bodies(for key: String) -> [JSONBody] {
        requests.filter { "\($0.httpMethod ?? "GET") \($0.url?.path ?? "")" == key }.compactMap {
            $0.httpBody.flatMap { (try? JSONSerialization.jsonObject(with: $0) as? [String: Any]).map(JSONBody.init) }
        }
    }

    func firstBody(for key: String, file: StaticString = #filePath, line: UInt = #line) throws -> JSONBody {
        guard let first = bodies(for: key).first else {
            XCTFail("no request was sent to \(key)", file: file, line: line)
            throw ScriptError.unexpected(key)
        }
        return first
    }

    func paths() -> [String] { requests.map { "\($0.httpMethod ?? "GET") \($0.url?.path ?? "")" } }
}

enum ScriptError: Error { case unexpected(String) }

/// A request body as the test reads it. JSON objects are not `Sendable`; this one is built once and never changed.
struct JSONBody: @unchecked Sendable {
    let value: [String: Any]
    init(_ value: [String: Any]) { self.value = value }
    subscript(_ key: String) -> Any? { value[key] }
}

/// A sample from `docs/vectors/relay-v2/`: the files the relay's schema tests check too.
struct RelaySample {
    let request: [String: Any]?
    let response: Data
    let responseObject: [String: Any]

    init(_ name: String, directory: String = "relay-v2", file: StaticString = #filePath) throws {
        // .../ios/Packages/HiyKit/Tests/HiyMacUITests/<file>  ->  repo root is six deletions up
        var root = URL(fileURLWithPath: "\(file)")
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("docs/vectors/\(directory)/\(name).json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        request = object["request"] as? [String: Any]
        responseObject = try XCTUnwrap(object["response"] as? [String: Any])
        response = try JSONSerialization.data(withJSONObject: responseObject)
    }

    func replying(status: Int = 200) -> ScriptedTransport.Reply { .init(status: status, body: response) }

    static func error(status: Int, code: String, message: String = "") -> ScriptedTransport.Reply {
        let body = try! JSONSerialization.data(withJSONObject: ["error": ["code": code, "message": message]])
        return .init(status: status, body: body)
    }
}

/// A network with the escrow the relay-v2 samples were built for, and a software passkey that signs for it.
struct EscrowRig {
    static let escrow = try! StellarAddress("CCM3EVGB5DITF7JNCCWOPG3IWUDAI3EMQAFHGCKQVWPVTVPYS74AITZE")
    static let sender = try! StellarAddress("CC5RGSN3ZEOGTXAPUIS45NXQ6O3XNMF6YPVPZ4VR7526KOZ4VH7RXOXJ")
    static let recipient = try! StellarAddress("CCBOBNWU3GUWNTBTXLU4EASK4DBBA4PNFIJLUBKVVFP2NZJZL3SEHZW6")
    /// The claim of `prepare-claim.json` and `prepare-create.json`.
    static let claimID = try! ClaimID(hex: "2efc47f9c920a82bb3b9c3e2d8594aa35ebd6bcf9316a30b623e9ae8648b8ab5")
    /// The claim of `claim-attested.json` and `phone-verify.json`.
    static let phoneClaimID = try! ClaimID(hex: "cdd8f6f0d801f189e00041f614eae08768a095d4053a3325c797483672194716")

    let network: NetworkConfig
    let signer: AuthEntrySigner
    let transport: ScriptedTransport
    let relay: RelayClient

    init(transport: ScriptedTransport = ScriptedTransport()) throws {
        let bundled = try NetworkConfig.bundledTestnet()
        network = try NetworkConfig(
            name: bundled.name, passphrase: bundled.passphrase, usdcIssuer: bundled.usdcIssuer, usdcContract: bundled.usdcContract,
            webauthnVerifier: bundled.webauthnVerifier, accountFactory: bundled.accountFactory, accountWasmHash: bundled.accountWasmHash,
            escrowContract: Self.escrow)
        let key = P256.Signing.PrivateKey()
        let credentialID = Data([9, 9, 9, 9])
        let passkey = try SoftwarePasskeySigner(
            privateKey: key, credentialID: credentialID, rpID: "rp.hiy.invalid", origin: "https://rp.hiy.invalid", flags: [.userPresent, .userVerified])
        signer = AuthEntrySigner(
            network: network, signer: try WebAuthnSigner(verifier: network.webauthnVerifier, publicKey65: key.publicKey.x963Representation, credentialID: credentialID),
            passkey: passkey)
        self.transport = transport
        relay = RelayClient(baseURL: URL(string: "https://relay.example")!, network: network, transport: transport)
    }

    func repository(relayer: (any RelayerClient)? = nil, identity: RelaySendService.WalletIdentity? = nil) -> RelayPaymentsRepository {
        let signer = signer
        return RelayPaymentsRepository(relay: relay, relayer: relayer, identity: identity, makeSigner: { signer }, pollAttempts: 2, pollDelay: .milliseconds(1))
    }
}
