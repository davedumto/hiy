import Foundation
import HiyCore

// The client side of docs/relay-v2-claims.md: escrow claims, phone verification, refunds. It reuses the
// transport, the error mapping and the prepare / submit / status bodies of the v1 client.

// MARK: - Wire types

/// The two things a recipient can do with an open claim.
public enum ClaimOp: String, Sendable, Equatable, Codable {
    case accept
    case decline
}

/// The contract's state of a claim (`ClaimState` in `contracts/escrow`), lowercase on the wire.
public enum ClaimState: String, Sendable, Equatable, Codable {
    case open
    case accepted
    case declined
    case refunded
}

/// A request the client refuses to send because the relay would refuse it, or because it could not mean
/// what the caller meant. Nothing has been sent when one of these is thrown.
public enum ClaimRequestError: Error, Equatable, Sendable {
    case invalidIntent(EscrowIntentError)
    /// `create` needs a reason of 1 to 140 characters.
    case reasonMissing
    case reasonTooLong(Int)
    /// A claim for someone not yet on Hiy (no recipient) needs their phone number.
    case phoneRequired
    /// A phone number was given for a claim that already names its recipient, or for claim / decline.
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
/// (`contracts/escrow/README.md`) for exactly one claim, recipient and op. Public data once issued, but
/// only the contract decides whether it is valid.
public struct ClaimAttestation: Sendable, Equatable {
    public static let signatureByteCount = 64

    public let signature: Data
    /// Ledger-timestamp seconds after which the contract refuses the attestation.
    public let validUntil: UInt64
    public let op: ClaimOp

    public init(signature: Data, validUntil: UInt64, op: ClaimOp) throws {
        guard signature.count == Self.signatureByteCount else { throw ClaimAttestationError.wrongSignatureLength(signature.count) }
        self.signature = signature
        self.validUntil = validUntil
        self.op = op
    }
}

public enum ClaimAttestationError: Error, Equatable, Sendable {
    case wrongSignatureLength(Int)
}

/// One claim as the relay reports it (`GET /v1/claims`). Public data only (testnet).
public struct ClaimRecord: Sendable, Equatable, Decodable {
    public let claimID: ClaimID
    public let sender: StellarAddress
    /// `nil` for a claim claimed by phone and not settled yet.
    public let recipient: StellarAddress?
    public let recipientIsPhone: Bool
    public let amount: USDCAmount
    public let reason: String
    /// Unix seconds.
    public let createdAt: UInt64
    public let expiresAt: UInt64
    public let state: ClaimState
    public let createTxHash: String?
    public let settleTxHash: String?

    private enum CodingKeys: String, CodingKey {
        case claimId, sender, recipient, recipientIsPhone, amount, reason, createdAt, expiresAt, state, createTxHash, settleTxHash
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        claimID = try container.decode(ClaimID.self, forKey: .claimId)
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
        state = try container.decode(ClaimState.self, forKey: .state)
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

/// An authorization entry the relay prepared for a claim call. Same shape as a prepared transfer.
public typealias PreparedClaim = PreparedHiy

// MARK: - Endpoints

extension RelayClient {
    public static let maximumReasonLength = 140

    /// `POST /v1/claims/prepare`. The signer is `intent.account`: the sender for `create`, the recipient
    /// for `accept` and `decline`. `reason` is required for `create` (it is stored by the relay and shown
    /// in the thread); `recipientPhone` (E.164) is required exactly when a created claim has no recipient.
    /// Both are refused for claim and decline.
    public func prepareClaim(
        intent: EscrowIntent, recipientPhone: String? = nil, reason: String? = nil, idempotencyKey: String
    ) async throws -> PreparedClaim {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = try Self.prepareBody(intent: intent, recipientPhone: recipientPhone, reason: reason, idempotencyKey: idempotencyKey)
        return try preparedHiy(from: try await post("/v1/claims/prepare", body))
    }

    /// `POST /v1/claims/submit`: same body and answer as `submitHiy`.
    public func submitClaim(preparedID: String, signed: SignedAuthEntry) async throws -> SubmittedHiy {
        try Self.validate(preparedID: preparedID)
        let body = SubmitRequest(
            preparedId: preparedID, signedAuthEntryXdr: signed.entryXDR, signatureExpirationLedger: signed.signatureExpirationLedger)
        return try submittedHiy(from: try await post("/v1/claims/submit", body))
    }

    /// `GET /v1/claims/prepared/:preparedId`: same answer as `hiyStatus`.
    public func claimStatus(preparedID: String) async throws -> HiyStatus {
        try Self.validate(preparedID: preparedID)
        return try hiyStatus(
            from: try await send(request(method: "GET", path: "/v1/claims/prepared/\(preparedID)", body: nil)), expecting: preparedID)
    }

    /// `POST /v1/claims/accept`: claim or decline with the relay's attestation. No user signature. The relay
    /// submits it as given; the contract decides whether the attestation is valid.
    public func attestedAccept(
        claimID: ClaimID, recipient: StellarAddress, attestation: ClaimAttestation, idempotencyKey: String
    ) async throws -> SubmittedHiy {
        try Self.validate(idempotencyKey: idempotencyKey)
        try Self.requireContract(recipient)
        let body = AttestedAcceptRequest(
            claimId: claimID.hex, recipient: recipient.string, op: attestation.op, attestation: attestation.signature.hexString,
            validUntil: attestation.validUntil, idempotencyKey: idempotencyKey)
        return try settledHiy(from: try await post("/v1/claims/accept", body))
    }

    /// `POST /v1/claims/refund`: anyone may ask; the contract pays only the stored sender, and only after
    /// the claim has expired. The relay answers `409 conflict` when the contract would refuse.
    public func refundClaim(claimID: ClaimID, idempotencyKey: String) async throws -> SubmittedHiy {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = RefundRequest(claimId: claimID.hex, idempotencyKey: idempotencyKey)
        return try settledHiy(from: try await post("/v1/claims/refund", body))
    }

    /// `POST /v1/phone/start`: asks for a code by SMS (a mock in this build). The answer is always "sent" for
    /// a well-formed request, so it says nothing about whether the phone matched. Throws only if the request
    /// fails or the relay's answer is not `{ "status": "sent" }`.
    public func phoneStart(claimID: ClaimID, phone: String) async throws {
        try Self.validate(phone: phone)
        let response: PhoneStartResponse = try await post("/v1/phone/start", PhoneStartRequest(claimId: claimID.hex, phone: phone))
        guard response.status == "sent" else { throw RelayError.invalidResponse("phone/start status is not \"sent\"") }
    }

    /// `POST /v1/phone/verify`: a correct code yields the attestation for exactly this `recipient` and `op`.
    public func phoneVerify(claimID: ClaimID, phone: String, code: String, recipient: StellarAddress, op: ClaimOp) async throws -> ClaimAttestation {
        try Self.validate(phone: phone)
        try Self.validate(code: code)
        try Self.requireContract(recipient)
        let body = PhoneVerifyRequest(claimId: claimID.hex, phone: phone, code: code, recipient: recipient.string, op: op)
        let response: PhoneVerifyResponse = try await post("/v1/phone/verify", body)
        guard response.op == op else { throw RelayError.invalidResponse("the attestation is for another op") }
        guard response.attestation == response.attestation.lowercased(), let signature = try? Data(hexString: response.attestation) else {
            throw RelayError.invalidResponse("attestation is not lowercase hex")
        }
        do {
            return try ClaimAttestation(signature: signature, validUntil: response.validUntil, op: response.op)
        } catch {
            throw RelayError.invalidResponse("attestation is not 64 bytes")
        }
    }

    /// `GET /v1/claims?account=C...`: claims where `account` is the sender or the recipient, newest first.
    public func listClaims(account: StellarAddress) async throws -> [ClaimRecord] {
        try Self.requireContract(account)
        let response: ClaimsResponse = try await send(
            request(method: "GET", path: "/v1/claims", body: nil, query: [URLQueryItem(name: "account", value: account.string)]))
        return response.claims
    }

    /// `GET /v1/hiys?account=`: the direct hiys the account sent or received (D-063), newest first.
    public func listDirectHiys(account: StellarAddress) async throws -> [DirectHiyRecord] {
        try Self.requireContract(account)
        let response: DirectHiysResponse = try await send(
            request(method: "GET", path: "/v1/hiys", body: nil, query: [URLQueryItem(name: "account", value: account.string)]))
        return response.hiys
    }

    /// `GET /v1/claims/:claimId`
    public func getClaim(claimID: ClaimID) async throws -> ClaimRecord {
        let claim: ClaimRecord = try await send(request(method: "GET", path: "/v1/claims/\(claimID.hex)", body: nil))
        guard claim.claimID == claimID else { throw RelayError.invalidResponse("claimId does not match the request") }
        return claim
    }

    // MARK: Validation

    private static func prepareBody(intent: EscrowIntent, recipientPhone: String?, reason: String?, idempotencyKey: String) throws -> PrepareClaimRequest {
        do {
            try intent.validate()
        } catch let error as EscrowIntentError {
            throw ClaimRequestError.invalidIntent(error)
        }
        switch intent {
        case .create(let from, let claimID, let recipient, let amount):
            guard let reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ClaimRequestError.reasonMissing }
            guard reason.utf16.count <= maximumReasonLength else { throw ClaimRequestError.reasonTooLong(reason.utf16.count) }
            switch (recipient, recipientPhone) {
            case (nil, nil): throw ClaimRequestError.phoneRequired
            case (.some, .some): throw ClaimRequestError.phoneNotAllowed
            case (nil, .some(let phone)): try validate(phone: phone)
            case (.some, nil): break
            }
            return PrepareClaimRequest(
                kind: "create", account: from.string, claimId: claimID.hex, idempotencyKey: idempotencyKey,
                amount: amount.baseUnitsString, recipient: recipient?.string, phone: recipientPhone, reason: reason)
        case .accept(let account, let claimID):
            try requireNoCreateDetails(recipientPhone: recipientPhone, reason: reason)
            return PrepareClaimRequest(kind: "accept", account: account.string, claimId: claimID.hex, idempotencyKey: idempotencyKey)
        case .decline(let account, let claimID):
            try requireNoCreateDetails(recipientPhone: recipientPhone, reason: reason)
            return PrepareClaimRequest(kind: "decline", account: account.string, claimId: claimID.hex, idempotencyKey: idempotencyKey)
        }
    }

    private static func requireNoCreateDetails(recipientPhone: String?, reason: String?) throws {
        guard recipientPhone == nil else { throw ClaimRequestError.phoneNotAllowed }
        guard reason == nil else { throw ClaimRequestError.reasonNotAllowed }
    }

    /// E.164: `+`, a digit 1 to 9, then 7 to 14 more ASCII digits (8 to 15 digits in all).
    static func validate(phone: String) throws {
        let bytes = Array(phone.utf8)
        let digits = bytes.dropFirst()
        let valid = bytes.first == UInt8(ascii: "+") && (8...15).contains(digits.count)
            && digits.first.map { $0 >= UInt8(ascii: "1") && $0 <= UInt8(ascii: "9") } == true
            && digits.allSatisfy { $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }
        guard valid else { throw ClaimRequestError.invalidPhone }
    }

    static func validate(code: String) throws {
        let bytes = Array(code.utf8)
        guard bytes.count == 6, bytes.allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }) else {
            throw ClaimRequestError.invalidCode
        }
    }

    private static func requireContract(_ address: StellarAddress) throws {
        guard address.kind == .contract else { throw ClaimRequestError.recipientNotContract }
    }

    /// A claim, decline or refund answers `success` or `pending` (docs/relay-v2-claims.md); anything else is
    /// not an answer this client knows how to act on.
    private func settledHiy(from response: SubmitResponse) throws -> SubmittedHiy {
        let submitted = try submittedHiy(from: response)
        guard submitted.status == .success || submitted.status == .pending else {
            throw RelayError.invalidResponse("status \"\(submitted.status.rawValue)\" is not success or pending")
        }
        return submitted
    }
}

// MARK: - JSON bodies

private struct PrepareClaimRequest: Encodable {
    let kind: String
    let account: String
    let claimId: String
    let idempotencyKey: String
    var amount: String?
    var recipient: String?
    var phone: String?
    var reason: String?
}

private struct AttestedAcceptRequest: Encodable {
    let claimId: String
    let recipient: String
    let op: ClaimOp
    let attestation: String
    let validUntil: UInt64
    let idempotencyKey: String
}

private struct RefundRequest: Encodable {
    let claimId: String
    let idempotencyKey: String
}

private struct PhoneStartRequest: Encodable {
    let claimId: String
    let phone: String
}

private struct PhoneVerifyRequest: Encodable {
    let claimId: String
    let phone: String
    let code: String
    let recipient: String
    let op: ClaimOp
}

private struct PhoneStartResponse: Decodable { let status: String }

private struct PhoneVerifyResponse: Decodable {
    let attestation: String
    let validUntil: UInt64
    let op: ClaimOp
}

private struct ClaimsResponse: Decodable { let claims: [ClaimRecord] }
private struct DirectHiysResponse: Decodable { let hiys: [DirectHiyRecord] }

/// One direct hiy as the relay lists it: money that went straight from one account to another, with no escrow.
/// A voice note riding on a hiy: its id and its length.
public struct VoiceInfo: Sendable, Equatable, Decodable {
    public let id: String
    public let durationMs: Int
    public init(id: String, durationMs: Int) {
        self.id = id
        self.durationMs = durationMs
    }
}

public struct DirectHiyRecord: Sendable, Equatable, Decodable {
    public enum State: String, Sendable, Decodable { case pending, success }

    public let preparedID: String
    /// The key the sender's device chose, so the sender's own card and this record are one card.
    public let idempotencyKey: String
    public let from: StellarAddress
    public let to: StellarAddress
    public let amount: USDCAmount
    public let reason: String
    public let state: State
    public let txHash: String?
    /// Unix milliseconds (the relay stamps a direct hiy with its clock in milliseconds, unlike a claim's seconds).
    public let createdAt: UInt64
    public let voice: VoiceInfo?

    private enum CodingKeys: String, CodingKey { case preparedId, idempotencyKey, from, to, amount, reason, state, txHash, createdAt, voice }

    public init(
        preparedID: String, idempotencyKey: String, from: StellarAddress, to: StellarAddress, amount: USDCAmount, reason: String,
        state: State, txHash: String?, createdAt: UInt64, voice: VoiceInfo? = nil
    ) {
        self.voice = voice
        self.preparedID = preparedID
        self.idempotencyKey = idempotencyKey
        self.from = from
        self.to = to
        self.amount = amount
        self.reason = reason
        self.state = state
        self.txHash = txHash
        self.createdAt = createdAt
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        preparedID = try c.decode(String.self, forKey: .preparedId)
        idempotencyKey = try c.decode(String.self, forKey: .idempotencyKey)
        func address(_ key: CodingKeys) throws -> StellarAddress {
            do { return try StellarAddress(try c.decode(String.self, forKey: key)) } catch let error as DecodingError { throw error } catch {
                throw DecodingError.dataCorruptedError(forKey: key, in: c, debugDescription: "not a valid address")
            }
        }
        from = try address(.from)
        to = try address(.to)
        amount = try c.decode(USDCAmount.self, forKey: .amount)
        reason = try c.decode(String.self, forKey: .reason)
        state = try c.decode(State.self, forKey: .state)
        txHash = try c.decodeIfPresent(String.self, forKey: .txHash)
        if let txHash, !RelayClient.isTransactionHash(txHash) {
            throw DecodingError.dataCorruptedError(forKey: .txHash, in: c, debugDescription: "not 64 lowercase hex characters")
        }
        createdAt = try c.decode(UInt64.self, forKey: .createdAt)
        let voice = try c.decodeIfPresent(VoiceInfo.self, forKey: .voice)
        if let voice, !RelayClient.isVoiceID(voice.id) { throw DecodingError.dataCorruptedError(forKey: .voice, in: c, debugDescription: "not a voice note id") }
        self.voice = voice
    }
}
