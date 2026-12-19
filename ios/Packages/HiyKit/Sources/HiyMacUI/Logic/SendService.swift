import Foundation
import HiyCore
import HiyPasskey
import HiyStellar

/// Why a send did not complete, in words a person can act on. `retryable` says whether sending the same
/// payment again (with the same idempotency key) is safe and sensible.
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
}

public struct SendReceipt: Equatable, Sendable {
    public let txHash: String
    public let confirmed: Bool
}

public protocol SendService: Sendable {
    func send(intent: TransferIntent, idempotencyKey: String) async throws(SendFailure) -> SendReceipt
}

/// The real send: deploy if needed, prepare, sign locally, submit, and wait for the result.
///
///     deploy (idempotent) -> prepare -> AuthEntrySigner (guard, digest, passkey) -> submit -> status
///
/// The relay builds and pays for the transaction; the app signs only the authorization entry (D-021).
public struct RelaySendService: SendService {
    private let relay: RelayClient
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
        pollAttempts: Int = 20, pollDelay: Duration = .seconds(3)
    ) {
        self.relay = relay
        self.signer = signer
        self.account = account
        self.pollAttempts = pollAttempts
        self.pollDelay = pollDelay
    }

    public func send(intent: TransferIntent, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        do {
            // Idempotent on the relay: an account already on chain answers with its address and no new transaction.
            _ = try await relay.deployAccount(
                credentialID: account.credentialID, publicKey65: account.publicKey65, idempotencyKey: "deploy-\(account.credentialID.hexString)")
            let prepared = try await relay.prepareTransfer(intent: intent, idempotencyKey: idempotencyKey)
            let expiry = try AuthEntrySigner.expirationLedger(latestLedger: prepared.latestLedger)
            let signed = try await signer.sign(authEntryXDR: prepared.authEntryXDR, intent: intent, signatureExpirationLedger: expiry)
            let submitted = try await relay.submitTransfer(preparedID: prepared.preparedID, signed: signed)
            return try await settle(submitted: submitted, preparedID: prepared.preparedID)
        } catch let failure as SendFailure {
            throw failure
        } catch {
            throw Self.failure(for: error)
        }
    }

    private func settle(submitted: SubmittedTransfer, preparedID: String) async throws -> SendReceipt {
        var status = submitted.status
        var attempts = 0
        while status == .pending, attempts < pollAttempts {
            attempts += 1
            try? await Task.sleep(for: pollDelay)
            let current = try await relay.transferStatus(preparedID: preparedID)
            status = current.status
            if status == .failed || status == .rejected {
                throw SendFailure(reason: status == .rejected ? .closedByRelay : .failedOnChain, message: current.failure?.message ?? "The payment did not go through.")
            }
        }
        switch status {
        case .success: return SendReceipt(txHash: submitted.txHash, confirmed: true)
        case .pending: return SendReceipt(txHash: submitted.txHash, confirmed: false)
        case .failed: throw SendFailure(reason: .failedOnChain, message: "The payment did not go through.")
        case .rejected: throw SendFailure(reason: .closedByRelay, message: "This payment was closed. Try sending again.")
        case .prepared: throw SendFailure(reason: .other, message: "The payment was prepared but not sent. Try again.")
        }
    }

    /// Maps every error the pipeline can throw to a message. The wording never includes keys, XDR or addresses.
    static func failure(for error: any Error) -> SendFailure {
        switch error {
        case let relay as RelayError:
            switch relay {
            case .transport:
                return SendFailure(reason: .offline, message: "You're offline. Hiy will send when you're back.")
            case .server(_, let code, _, let cause):
                if code == "network_error" { return SendFailure(reason: .offline, message: "Hiy couldn't reach the network. Try again.") }
                if code == "conflict" { return SendFailure(reason: .closedByRelay, message: "This payment was closed. Try sending again.") }
                if let cause, cause.localizedCaseInsensitiveContains("balance") || cause.localizedCaseInsensitiveContains("underfunded") {
                    return SendFailure(reason: .insufficientFunds, message: "Not enough money in your wallet.")
                }
                if code == "simulation_failed" { return SendFailure(reason: .insufficientFunds, message: "Not enough money in your wallet, or the person can't receive it yet.") }
                return SendFailure(reason: .other, message: "The payment didn't go through. Try again.")
            case .networkMismatch, .invalidResponse, .unexpectedStatus, .invalidIdempotencyKey, .invalidPreparedID:
                return SendFailure(reason: .other, message: "The payment didn't go through. Try again.")
            }
        case is AuthEntrySignerError, is InvocationGuardError:
            return SendFailure(reason: .signingFailed, message: "Hiy stopped this payment because it didn't match what you approved. Nothing was sent.")
        default:
            return SendFailure(reason: .signingFailed, message: "Hiy couldn't confirm it was you. Nothing was sent.")
        }
    }
}
