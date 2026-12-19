import Foundation
import HiyCore
import HiyPasskey
import HiyStellar

/// Why a send did not complete, in words a person can act on. `retryable` says whether sending the same
/// hiy again (with the same idempotency key) is safe and sensible.
public struct SendFailure: Error, Equatable, Sendable {
    public enum Reason: Equatable, Sendable {
        case offline
        case insufficientFunds
        case closedByRelay
        case signingFailed
        case failedOnChain
        case other
    }

    public let reason: Reason
    public let message: String
    /// A closed transfer must be prepared again with a new key (D-028). Everything else reuses the key, so a
    /// retry after an unknown outcome can never pay twice.
    public var needsNewIdempotencyKey: Bool { reason == .closedByRelay }

    /// True when the money is certain to be where it was: nothing reached the network, or the network refused it.
    /// An offline or unknown failure may have happened after the send went out, so the screen makes no promise then.
    public var moneyDidNotMove: Bool {
        switch reason {
        case .insufficientFunds, .signingFailed, .closedByRelay, .failedOnChain: return true
        case .offline, .other: return false
        }
    }
}

public struct SendReceipt: Equatable, Sendable {
    public let txHash: String
    public let confirmed: Bool
    /// For a hiy locked in the escrow: when it is refunded if nobody accepts it. `nil` for a plain transfer.
    public let expiresAt: Date?

    public init(txHash: String, confirmed: Bool, expiresAt: Date? = nil) {
        self.txHash = txHash
        self.confirmed = confirmed
        self.expiresAt = expiresAt
    }
}

public protocol SendService: Sendable {
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt
}

/// The real send: deploy if needed, prepare, sign locally, submit, and wait for the result.
///
///     deploy (idempotent) -> prepare -> AuthEntrySigner (guard, digest, passkey) -> submit -> status
///
/// The relay builds and pays for the transaction; the app signs only the authorization entry (D-021).
/// A hiy to a Hiy account (or a pasted address) is one direct transfer; only a phone number not on Hiy is locked in
/// the escrow (D-041, D-063). Escrow calls go through `RelayerClient`, which logs what was sponsored (D-038).
public struct RelaySendService: SendService {
    private let relay: RelayClient
    private let relayer: any RelayerClient
    private let signer: AuthEntrySigner
    private let account: WalletIdentity
    private let pollAttempts: Int
    private let pollDelay: Duration

    public struct WalletIdentity: Sendable {
        public let credentialID: Data
        public let publicKey65: Data
        public init(credentialID: Data, publicKey65: Data) {
            self.credentialID = credentialID
            self.publicKey65 = publicKey65
        }
    }

    public init(
        relay: RelayClient, signer: AuthEntrySigner, account: WalletIdentity,
        relayer: (any RelayerClient)? = nil, pollAttempts: Int = 20, pollDelay: Duration = .seconds(3)
    ) {
        self.relay = relay
        self.relayer = relayer ?? HiyRelayerClient(relay: relay, log: SponsorshipLog())
        self.signer = signer
        self.account = account
        self.pollAttempts = pollAttempts
        self.pollDelay = pollDelay
    }

    public func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        do {
            // Idempotent on the relay: an account already on chain answers with its address and no new transaction.
            _ = try await relay.deployAccount(
                credentialID: account.credentialID, publicKey65: account.publicKey65, idempotencyKey: "deploy-\(account.credentialID.hexString)")
            switch hiy.route {
            case .address(let to), .hiyAccount(let to): return try await sendPlainHiy(hiy, to: to, idempotencyKey: idempotencyKey)
            case .phone(let phone): return try await sendClaim(hiy, recipient: nil, phone: phone, idempotencyKey: idempotencyKey)
            }
        } catch let failure as SendFailure {
            throw failure
        } catch {
            throw Self.failure(for: error)
        }
    }

    private func sendPlainHiy(_ hiy: OutgoingHiy, to: StellarAddress, idempotencyKey: String) async throws -> SendReceipt {
        let intent = try TransferIntent(from: hiy.from, to: to, amount: hiy.amount)
        let prepared = try await relay.prepareHiy(intent: intent, reason: hiy.reason, askID: hiy.askID, voiceID: hiy.voiceID, billID: hiy.billID, idempotencyKey: idempotencyKey)
        let expiry = try AuthEntrySigner.expirationLedger(latestLedger: prepared.latestLedger)
        let signed = try await signer.sign(authEntryXDR: prepared.authEntryXDR, intent: intent, signatureExpirationLedger: expiry)
        let submitted = try await relay.submitHiy(preparedID: prepared.preparedID, signed: signed)
        let status = try await Self.settle(submitted: submitted, preparedID: prepared.preparedID, attempts: pollAttempts, delay: pollDelay) {
            try await relay.hiyStatus(preparedID: $0)
        }
        return SendReceipt(txHash: submitted.txHash, confirmed: status == .success)
    }

    private func sendClaim(_ hiy: OutgoingHiy, recipient: StellarAddress?, phone: String?, idempotencyKey: String) async throws -> SendReceipt {
        let intent = EscrowIntent.create(from: hiy.from, claimID: hiy.claimID, recipient: recipient, amount: hiy.amount)
        let caller = EscrowCaller(relay: relay, relayer: relayer, signer: signer, pollAttempts: pollAttempts, pollDelay: pollDelay)
        let submitted: SubmittedHiy
        let confirmed: Bool
        do {
            (submitted, confirmed) = try await caller.run(intent, recipientPhone: phone, reason: hiy.reason, idempotencyKey: idempotencyKey)
        } catch RelayError.server(_, "conflict", _, _) {
            // "A claim with this id already exists": an earlier attempt of this same hiy landed and its answer was lost.
            // The contract holds the money, so this is a success, not a second hiy.
            guard let existing = try? await relay.getClaim(claimID: hiy.claimID), existing.sender == hiy.from,
                  existing.amount == hiy.amount else { throw RelayError.server(status: 409, code: "conflict", message: "", cause: nil) }
            return SendReceipt(txHash: existing.createTxHash ?? "", confirmed: true, expiresAt: Date(timeIntervalSince1970: TimeInterval(existing.expiresAt)))
        }
        // The relay stored the contract's own expiry; fall back to 24 hours from now if it cannot be read right now.
        let expiry = (try? await relay.getClaim(claimID: hiy.claimID)).map { Date(timeIntervalSince1970: TimeInterval($0.expiresAt)) }
        return SendReceipt(txHash: submitted.txHash, confirmed: confirmed, expiresAt: expiry ?? Date().addingTimeInterval(24 * 3600))
    }

    /// Polls a submitted transaction until it is final or the attempts run out. Throws a `SendFailure` for a failed or closed one.
    static func settle(
        submitted: SubmittedHiy, preparedID: String, attempts: Int, delay: Duration,
        status poll: (String) async throws -> HiyStatus
    ) async throws -> HiyState {
        var status = submitted.status
        var tries = 0
        while status == .pending, tries < attempts {
            tries += 1
            try? await Task.sleep(for: delay)
            let current = try await poll(preparedID)
            status = current.status
            if status == .failed || status == .rejected {
                throw SendFailure(reason: status == .rejected ? .closedByRelay : .failedOnChain, message: Copy.text("error.send.failed"))
            }
        }
        switch status {
        case .success, .pending: return status
        case .failed: throw SendFailure(reason: .failedOnChain, message: Copy.text("error.send.failed"))
        case .rejected: throw SendFailure(reason: .closedByRelay, message: Copy.text("error.send.closed"))
        case .prepared: throw SendFailure(reason: .other, message: Copy.text("error.send.notSent"))
        }
    }

    /// Maps every error the pipeline can throw to a message. The wording never includes keys, XDR or addresses.
    static func failure(for error: any Error) -> SendFailure {
        switch error {
        case let relay as RelayError:
            switch relay {
            case .transport:
                return SendFailure(reason: .offline, message: Copy.text("error.offline"))
            case .server(_, let code, _, let cause):
                if code == "unavailable" { return SendFailure(reason: .other, message: Copy.text("error.send.kindUnavailable")) }
                if code == "expired" { return SendFailure(reason: .other, message: Copy.text("error.send.expired")) }
                if code == "network_error" { return SendFailure(reason: .offline, message: Copy.text("error.send.network")) }
                if code == "conflict" { return SendFailure(reason: .closedByRelay, message: Copy.text("error.send.closed")) }
                if let cause, cause.localizedCaseInsensitiveContains("balance") || cause.localizedCaseInsensitiveContains("underfunded") {
                    return SendFailure(reason: .insufficientFunds, message: Copy.text("error.send.insufficient"))
                }
                if code == "simulation_failed" { return SendFailure(reason: .insufficientFunds, message: Copy.text("error.send.insufficientOrNoAccount")) }
                return SendFailure(reason: .other, message: Copy.text("error.send.retry"))
            case .networkMismatch, .invalidResponse, .unexpectedStatus, .invalidIdempotencyKey, .invalidPreparedID:
                return SendFailure(reason: .other, message: Copy.text("error.send.retry"))
            }
        case is AuthEntrySignerError, is InvocationGuardError, is EscrowIntentError:
            return SendFailure(reason: .signingFailed, message: Copy.text("error.send.mismatch"))
        default:
            return SendFailure(reason: .signingFailed, message: Copy.text("error.send.notYou"))
        }
    }
}
