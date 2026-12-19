import Foundation
import HiyCore

// The sponsor interface (D-038, D-042): the operations that cost the relayer fees. The app talks to
// `RelayerClient`; which service sits behind it (the Hiy relay today, a managed OpenZeppelin Relayer or a
// self-hosted one later) is a construction-time choice that changes no screen.

// MARK: - Errors

public enum RelayerError: Error, Equatable, Sendable, CustomStringConvertible, LocalizedError {
    /// The sponsor service cannot be used yet. Fails closed: nothing was sent anywhere.
    case notConfigured(String)

    public var description: String {
        switch self {
        case .notConfigured(let reason): "relayer not configured: \(reason)"
        }
    }

    public var errorDescription: String? { description }
}

// MARK: - Sponsorship log

/// The kinds of escrow transaction the app gets sponsored (the relay also logs `transfer` and `deploy`).
public enum SponsoredKind: String, Sendable, Equatable, Codable {
    case create
    case accept
    case decline
    case refund
}

/// One transaction somebody else paid the fees for. Public data only, by construction: the fields are
/// typed (an address, a claim id, a validated transaction hash, a date), so a key, a code, a phone number
/// or a reason has nowhere to go.
public struct SponsoredTransaction: Sendable, Equatable, Codable {
    public let kind: SponsoredKind
    /// The account that signed or received. `nil` for a refund: anyone may ask for it and the app
    /// does not know who did.
    public let account: StellarAddress?
    public let claimID: ClaimID?
    /// 64 lowercase hex characters.
    public let txHash: String
    public let date: Date
}

/// What the app was sponsored for, newest last, oldest dropped past `capacity`.
public actor SponsorshipLog {
    public static let defaultCapacity = 1000

    private let capacity: Int
    private let now: @Sendable () -> Date
    private var stored: [SponsoredTransaction] = []

    public init(capacity: Int = SponsorshipLog.defaultCapacity, now: @escaping @Sendable () -> Date = { Date() }) {
        self.capacity = max(1, capacity)
        self.now = now
    }

    public var entries: [SponsoredTransaction] { stored }

    /// Appends an entry. Returns `false` and records nothing when `txHash` is not 64 lowercase hex
    /// characters, so the log can only ever hold transaction hashes in that field.
    @discardableResult
    public func record(kind: SponsoredKind, account: StellarAddress?, claimID: ClaimID?, txHash: String) -> Bool {
        guard RelayClient.isTransactionHash(txHash) else { return false }
        stored.append(SponsoredTransaction(kind: kind, account: account, claimID: claimID, txHash: txHash, date: now()))
        if stored.count > capacity { stored.removeFirst(stored.count - capacity) }
        return true
    }
}

// MARK: - Interface

/// A prepared authorization entry together with what the user approved, so submitting it can be logged
/// and checked against the same intent.
public struct PreparedInvocation: Sendable, Equatable {
    public let prepared: PreparedClaim
    public let intent: EscrowIntent

    public init(prepared: PreparedClaim, intent: EscrowIntent) {
        self.prepared = prepared
        self.intent = intent
    }

    public var preparedID: String { prepared.preparedID }
    /// base64 XDR of the unsigned entry. Run `EscrowInvocationGuard` (through `AuthEntrySigner`) before signing.
    public var authEntryXDR: String { prepared.authEntryXDR }
    public var latestLedger: UInt32 { prepared.latestLedger }
}

public typealias SubmitResult = SubmittedHiy

/// Who pays the fees. Every method here is a call the relayer sponsors; none of them holds a user key.
public protocol RelayerClient: Sendable {
    /// Builds the authorization entry the user will sign for `create`, `accept` or `decline`.
    func prepare(_ intent: EscrowIntent, recipientPhone: String?, reason: String?, idempotencyKey: String) async throws -> PreparedInvocation

    /// Submits the entry the user signed. Logged as sponsored when the transaction succeeded or is pending.
    func submit(_ prepared: PreparedInvocation, signed: SignedAuthEntry) async throws -> SubmitResult

    /// Submits a claim or decline backed by the relay's phone attestation (no user signature).
    func submitAttested(claimID: ClaimID, recipient: StellarAddress, attestation: ClaimAttestation, idempotencyKey: String) async throws -> SubmitResult

    /// Submits `refund` for a claim. The contract pays only the stored sender, and only after expiry.
    func refund(claimID: ClaimID, idempotencyKey: String) async throws -> SubmitResult

    /// Every transaction this client got sponsored, oldest first.
    func sponsoredLog() async -> [SponsoredTransaction]
}

// MARK: - The Hiy relay

/// `RelayerClient` over the Hiy relay (docs/relay-v2-claims.md). It is the implementation that can be
/// tested end to end today (D-042).
public struct HiyRelayerClient: RelayerClient {
    public let relay: RelayClient
    public let log: SponsorshipLog

    public init(relay: RelayClient, log: SponsorshipLog) {
        self.relay = relay
        self.log = log
    }

    public func prepare(_ intent: EscrowIntent, recipientPhone: String?, reason: String?, idempotencyKey: String) async throws -> PreparedInvocation {
        let prepared = try await relay.prepareClaim(intent: intent, recipientPhone: recipientPhone, reason: reason, idempotencyKey: idempotencyKey)
        return PreparedInvocation(prepared: prepared, intent: intent)
    }

    public func submit(_ prepared: PreparedInvocation, signed: SignedAuthEntry) async throws -> SubmitResult {
        let result = try await relay.submitClaim(preparedID: prepared.preparedID, signed: signed)
        await record(result, kind: Self.kind(of: prepared.intent), account: prepared.intent.account, claimID: prepared.intent.claimID)
        return result
    }

    public func submitAttested(claimID: ClaimID, recipient: StellarAddress, attestation: ClaimAttestation, idempotencyKey: String) async throws -> SubmitResult {
        let result = try await relay.attestedAccept(claimID: claimID, recipient: recipient, attestation: attestation, idempotencyKey: idempotencyKey)
        await record(result, kind: attestation.op == .accept ? .accept : .decline, account: recipient, claimID: claimID)
        return result
    }

    public func refund(claimID: ClaimID, idempotencyKey: String) async throws -> SubmitResult {
        let result = try await relay.refundClaim(claimID: claimID, idempotencyKey: idempotencyKey)
        await record(result, kind: .refund, account: nil, claimID: claimID)
        return result
    }

    public func sponsoredLog() async -> [SponsoredTransaction] { await log.entries }

    private static func kind(of intent: EscrowIntent) -> SponsoredKind {
        switch intent {
        case .create: .create
        case .accept: .accept
        case .decline: .decline
        }
    }

    /// Only a transaction that succeeded or is on its way was paid for. A failure throws before this.
    private func record(_ result: SubmitResult, kind: SponsoredKind, account: StellarAddress?, claimID: ClaimID?) async {
        guard result.status == .success || result.status == .pending else { return }
        await log.record(kind: kind, account: account, claimID: claimID, txHash: result.txHash)
    }
}

// MARK: - The managed relayer (placeholder)

/// PLACEHOLDER for OpenZeppelin's managed Relayer (D-038). It does nothing and sends nothing: every
/// operation throws `RelayerError.notConfigured`. Two things are missing (D-042): an API key (creating
/// one is an account action that needs the CTO's go-ahead), and confirmed request paths plus how the
/// service treats a passkey smart account's authorization entry. A guessed client would claim more than
/// was verified.
///
/// `apiKey` is where the key will come from (local config, never source). It is not called today, so
/// the key is never read, copied or logged.
public struct ManagedRelayerClient: RelayerClient {
    public static let notConfiguredMessage =
        "the managed relayer needs an API key and confirmed request paths first (D-042); use HiyRelayerClient"

    public let baseURL: URL
    private let apiKey: @Sendable () -> String?
    private let log: SponsorshipLog

    public init(baseURL: URL, apiKey: @escaping @Sendable () -> String?, log: SponsorshipLog = SponsorshipLog()) {
        self.baseURL = baseURL
        self.apiKey = apiKey
        self.log = log
    }

    private var notConfigured: RelayerError { .notConfigured(Self.notConfiguredMessage) }

    public func prepare(_ intent: EscrowIntent, recipientPhone: String?, reason: String?, idempotencyKey: String) async throws -> PreparedInvocation {
        throw notConfigured
    }

    public func submit(_ prepared: PreparedInvocation, signed: SignedAuthEntry) async throws -> SubmitResult {
        throw notConfigured
    }

    public func submitAttested(claimID: ClaimID, recipient: StellarAddress, attestation: ClaimAttestation, idempotencyKey: String) async throws -> SubmitResult {
        throw notConfigured
    }

    public func refund(claimID: ClaimID, idempotencyKey: String) async throws -> SubmitResult {
        throw notConfigured
    }

    public func sponsoredLog() async -> [SponsoredTransaction] { await log.entries }
}
