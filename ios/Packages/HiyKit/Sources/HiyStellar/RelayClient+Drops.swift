import Foundation
import HiyCore

// The client side of docs/relay-v2-drops.md: escrow drops, phone verification, refunds. It reuses the
// transport, the error mapping and the prepare / submit / status bodies of the v1 client.

// MARK: - Wire types

/// The two things a recipient can do with an open drop.
public enum DropOp: String, Sendable, Equatable, Codable {
    case claim
    case decline
}

/// The contract's state of a drop (`DropState` in `contracts/escrow`), lowercase on the wire.
public enum DropState: String, Sendable, Equatable, Codable {
    case open
    case claimed
    case declined
    case refunded
}

/// A request the client refuses to send because the relay would refuse it, or because it could not mean
/// what the caller meant. Nothing has been sent when one of these is thrown.
public enum DropRequestError: Error, Equatable, Sendable {
    case invalidIntent(EscrowIntentError)
    /// `create` needs a reason of 1 to 140 characters.
    case reasonMissing
    case reasonTooLong(Int)
    /// A drop for someone not yet on Hiy (no recipient) needs their phone number.
    case phoneRequired
    /// A phone number was given for a drop that already names its recipient, or for claim / decline.
    case phoneNotAllowed
    /// Not E.164: `+`, a non-zero digit, then 7 to 14 more digits.
    case invalidPhone
    /// `reason` was given for claim or decline.
    case reasonNotAllowed
    /// The attested claim and phone verification are for a smart account (`C...`).
    case recipientNotContract
    /// The phone code is exactly 6 ASCII digits.
    case invalidCode
}

/// The recipient's proof from the relay: an ed25519 signature over the escrow's attestation message
/// (`contracts/escrow/README.md`) for exactly one drop, recipient and op. Public data once issued, but
/// only the contract decides whether it is valid.
public struct DropAttestation: Sendable, Equatable {
    public static let signatureByteCount = 64

    public let signature: Data
    /// Ledger-timestamp seconds after which the contract refuses the attestation.
    public let validUntil: UInt64
    public let op: DropOp

    public init(signature: Data, validUntil: UInt64, op: DropOp) throws {
        guard signature.count == Self.signatureByteCount else { throw DropAttestationError.wrongSignatureLength(signature.count) }
        self.signature = signature
        self.validUntil = validUntil
        self.op = op
    }
}

public enum DropAttestationError: Error, Equatable, Sendable {
    case wrongSignatureLength(Int)
}

/// One drop as the relay reports it (`GET /v1/drops`). Public data only (testnet).
public struct DropRecord: Sendable, Equatable, Decodable {
    public let dropID: DropID
    public let sender: StellarAddress
    /// `nil` for a drop claimed by phone and not settled yet.
    public let recipient: StellarAddress?
    public let recipientIsPhone: Bool
    public let amount: USDCAmount
    public let reason: String
    /// Unix seconds.
    public let createdAt: UInt64
    public let expiresAt: UInt64
    public let state: DropState
    public let createTxHash: String?
    public let settleTxHash: String?

    private enum CodingKeys: String, CodingKey {
        case dropId, sender, recipient, recipientIsPhone, amount, reason, createdAt, expiresAt, state, createTxHash, settleTxHash
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        dropID = try container.decode(DropID.self, forKey: .dropId)
        sender = try Self.address(try container.decode(String.self, forKey: .sender), expecting: .contract, key: .sender, in: container)
        recipient = try container.decodeIfPresent(String.self, forKey: .recipient).map {
            try Self.address($0, expecting: nil, key: .recipient, in: container)
        }
        recipientIsPhone = try container.decode(Bool.self, forKey: .recipientIsPhone)
        amount = try container.decode(USDCAmount.self, forKey: .amount)
        reason = try container.decode(String.self, forKey: .reason)
        createdAt = try container.decode(UInt64.self, forKey: .createdAt)
        expiresAt = try container.decode(UInt64.self, forKey: .expiresAt)
        guard expiresAt > createdAt else {
            throw DecodingError.dataCorruptedError(forKey: .expiresAt, in: container, debugDescription: "expiresAt is not after createdAt")
        }
        state = try container.decode(DropState.self, forKey: .state)
        createTxHash = try Self.hash(try container.decodeIfPresent(String.self, forKey: .createTxHash), key: .createTxHash, in: container)
        settleTxHash = try Self.hash(try container.decodeIfPresent(String.self, forKey: .settleTxHash), key: .settleTxHash, in: container)
    }

    private static func address(
        _ text: String, expecting kind: StellarAddress.Kind?, key: CodingKeys, in container: KeyedDecodingContainer<CodingKeys>
    ) throws -> StellarAddress {
        do {
            return try StellarAddress(text, expecting: kind)
        } catch {
            throw DecodingError.dataCorruptedError(forKey: key, in: container, debugDescription: "not a valid address")
        }
    }

    private static func hash(_ text: String?, key: CodingKeys, in container: KeyedDecodingContainer<CodingKeys>) throws -> String? {
        guard let text else { return nil }
        guard RelayClient.isTransactionHash(text) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: container, debugDescription: "not 64 lowercase hex characters")
        }
        return text
    }
}

/// An authorization entry the relay prepared for a drop call. Same shape as a prepared transfer.
public typealias PreparedDrop = PreparedTransfer

// MARK: - Endpoints

extension RelayClient {
    public static let maximumReasonLength = 140

    /// `POST /v1/drops/prepare`. The signer is `intent.account`: the sender for `create`, the recipient
    /// for `claim` and `decline`. `reason` is required for `create` (it is stored by the relay and shown
    /// in the thread); `recipientPhone` (E.164) is required exactly when a created drop has no recipient.
    /// Both are refused for claim and decline.
    public func prepareDrop(
        intent: EscrowIntent, recipientPhone: String? = nil, reason: String? = nil, idempotencyKey: String
    ) async throws -> PreparedDrop {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = try Self.prepareBody(intent: intent, recipientPhone: recipientPhone, reason: reason, idempotencyKey: idempotencyKey)
        return try preparedTransfer(from: try await post("/v1/drops/prepare", body))
    }

    /// `POST /v1/drops/submit`: same body and answer as `submitTransfer`.
    public func submitDrop(preparedID: String, signed: SignedAuthEntry) async throws -> SubmittedTransfer {
        try Self.validate(preparedID: preparedID)
        let body = SubmitRequest(
            preparedId: preparedID, signedAuthEntryXdr: signed.entryXDR, signatureExpirationLedger: signed.signatureExpirationLedger)
        return try submittedTransfer(from: try await post("/v1/drops/submit", body))
    }

    /// `GET /v1/drops/prepared/:preparedId`: same answer as `transferStatus`.
    public func dropStatus(preparedID: String) async throws -> TransferStatus {
        try Self.validate(preparedID: preparedID)
        return try transferStatus(
            from: try await send(request(method: "GET", path: "/v1/drops/prepared/\(preparedID)", body: nil)), expecting: preparedID)
    }

    /// `POST /v1/drops/claim`: claim or decline with the relay's attestation. No user signature. The relay
    /// submits it as given; the contract decides whether the attestation is valid.
    public func attestedClaim(
        dropID: DropID, recipient: StellarAddress, attestation: DropAttestation, idempotencyKey: String
    ) async throws -> SubmittedTransfer {
        try Self.validate(idempotencyKey: idempotencyKey)
        try Self.requireContract(recipient)
        let body = AttestedClaimRequest(
            dropId: dropID.hex, recipient: recipient.string, op: attestation.op, attestation: attestation.signature.hexString,
            validUntil: attestation.validUntil, idempotencyKey: idempotencyKey)
        return try settledTransfer(from: try await post("/v1/drops/claim", body))
    }

    /// `POST /v1/drops/refund`: anyone may ask; the contract pays only the stored sender, and only after
    /// the drop has expired. The relay answers `409 conflict` when the contract would refuse.
    public func refundDrop(dropID: DropID, idempotencyKey: String) async throws -> SubmittedTransfer {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = RefundRequest(dropId: dropID.hex, idempotencyKey: idempotencyKey)
        return try settledTransfer(from: try await post("/v1/drops/refund", body))
    }

    /// `POST /v1/phone/start`: asks for a code by SMS (a mock in this build). The answer is always "sent" for
    /// a well-formed request, so it says nothing about whether the phone matched. Throws only if the request
    /// fails or the relay's answer is not `{ "status": "sent" }`.
    public func phoneStart(dropID: DropID, phone: String) async throws {
        try Self.validate(phone: phone)
        let response: PhoneStartResponse = try await post("/v1/phone/start", PhoneStartRequest(dropId: dropID.hex, phone: phone))
        guard response.status == "sent" else { throw RelayError.invalidResponse("phone/start status is not \"sent\"") }
    }

    /// `POST /v1/phone/verify`: a correct code yields the attestation for exactly this `recipient` and `op`.
    public func phoneVerify(dropID: DropID, phone: String, code: String, recipient: StellarAddress, op: DropOp) async throws -> DropAttestation {
        try Self.validate(phone: phone)
        try Self.validate(code: code)
        try Self.requireContract(recipient)
        let body = PhoneVerifyRequest(dropId: dropID.hex, phone: phone, code: code, recipient: recipient.string, op: op)
        let response: PhoneVerifyResponse = try await post("/v1/phone/verify", body)
        guard response.op == op else { throw RelayError.invalidResponse("the attestation is for another op") }
        guard response.attestation == response.attestation.lowercased(), let signature = try? Data(hexString: response.attestation) else {
            throw RelayError.invalidResponse("attestation is not lowercase hex")
        }
        do {
            return try DropAttestation(signature: signature, validUntil: response.validUntil, op: response.op)
        } catch {
            throw RelayError.invalidResponse("attestation is not 64 bytes")
        }
    }

    /// `GET /v1/drops?account=C...`: drops where `account` is the sender or the recipient, newest first.
    public func listDrops(account: StellarAddress) async throws -> [DropRecord] {
        try Self.requireContract(account)
        let response: DropsResponse = try await send(
            request(method: "GET", path: "/v1/drops", body: nil, query: [URLQueryItem(name: "account", value: account.string)]))
        return response.drops
    }

    /// `GET /v1/drops/:dropId`
    public func getDrop(dropID: DropID) async throws -> DropRecord {
        let drop: DropRecord = try await send(request(method: "GET", path: "/v1/drops/\(dropID.hex)", body: nil))
        guard drop.dropID == dropID else { throw RelayError.invalidResponse("dropId does not match the request") }
        return drop
    }

    // MARK: Validation

    private static func prepareBody(intent: EscrowIntent, recipientPhone: String?, reason: String?, idempotencyKey: String) throws -> PrepareDropRequest {
        do {
            try intent.validate()
        } catch let error as EscrowIntentError {
            throw DropRequestError.invalidIntent(error)
        }
        switch intent {
        case .create(let from, let dropID, let recipient, let amount):
            guard let reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw DropRequestError.reasonMissing }
            guard reason.utf16.count <= maximumReasonLength else { throw DropRequestError.reasonTooLong(reason.utf16.count) }
            switch (recipient, recipientPhone) {
            case (nil, nil): throw DropRequestError.phoneRequired
            case (.some, .some): throw DropRequestError.phoneNotAllowed
            case (nil, .some(let phone)): try validate(phone: phone)
            case (.some, nil): break
            }
            return PrepareDropRequest(
                kind: "create", account: from.string, dropId: dropID.hex, idempotencyKey: idempotencyKey,
                amount: amount.baseUnitsString, recipient: recipient?.string, phone: recipientPhone, reason: reason)
        case .claim(let account, let dropID):
            try requireNoCreateDetails(recipientPhone: recipientPhone, reason: reason)
            return PrepareDropRequest(kind: "claim", account: account.string, dropId: dropID.hex, idempotencyKey: idempotencyKey)
        case .decline(let account, let dropID):
            try requireNoCreateDetails(recipientPhone: recipientPhone, reason: reason)
            return PrepareDropRequest(kind: "decline", account: account.string, dropId: dropID.hex, idempotencyKey: idempotencyKey)
        }
    }

    private static func requireNoCreateDetails(recipientPhone: String?, reason: String?) throws {
        guard recipientPhone == nil else { throw DropRequestError.phoneNotAllowed }
        guard reason == nil else { throw DropRequestError.reasonNotAllowed }
    }

    /// E.164: `+`, a digit 1 to 9, then 7 to 14 more ASCII digits (8 to 15 digits in all).
    static func validate(phone: String) throws {
        let bytes = Array(phone.utf8)
        let digits = bytes.dropFirst()
        let valid = bytes.first == UInt8(ascii: "+") && (8...15).contains(digits.count)
            && digits.first.map { $0 >= UInt8(ascii: "1") && $0 <= UInt8(ascii: "9") } == true
            && digits.allSatisfy { $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }
        guard valid else { throw DropRequestError.invalidPhone }
    }

    static func validate(code: String) throws {
        let bytes = Array(code.utf8)
        guard bytes.count == 6, bytes.allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }) else {
            throw DropRequestError.invalidCode
        }
    }

    private static func requireContract(_ address: StellarAddress) throws {
        guard address.kind == .contract else { throw DropRequestError.recipientNotContract }
    }

    /// A claim, decline or refund answers `success` or `pending` (docs/relay-v2-drops.md); anything else is
    /// not an answer this client knows how to act on.
    private func settledTransfer(from response: SubmitResponse) throws -> SubmittedTransfer {
        let submitted = try submittedTransfer(from: response)
        guard submitted.status == .success || submitted.status == .pending else {
            throw RelayError.invalidResponse("status \"\(submitted.status.rawValue)\" is not success or pending")
        }
        return submitted
    }
}

// MARK: - JSON bodies

private struct PrepareDropRequest: Encodable {
    let kind: String
    let account: String
    let dropId: String
    let idempotencyKey: String
    var amount: String?
    var recipient: String?
    var phone: String?
    var reason: String?
}

private struct AttestedClaimRequest: Encodable {
    let dropId: String
    let recipient: String
    let op: DropOp
    let attestation: String
    let validUntil: UInt64
    let idempotencyKey: String
}

private struct RefundRequest: Encodable {
    let dropId: String
    let idempotencyKey: String
}

private struct PhoneStartRequest: Encodable {
    let dropId: String
    let phone: String
}

private struct PhoneVerifyRequest: Encodable {
    let dropId: String
    let phone: String
    let code: String
    let recipient: String
    let op: DropOp
}

private struct PhoneStartResponse: Decodable { let status: String }

private struct PhoneVerifyResponse: Decodable {
    let attestation: String
    let validUntil: UInt64
    let op: DropOp
}

private struct DropsResponse: Decodable { let drops: [DropRecord] }
