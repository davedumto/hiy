import Foundation
import HiyCore
import HiyStellar

/// One escrow call from the wallet's own passkey: prepare, check, sign, submit, wait. Shared by the send, the accept
/// and the decline, so they cannot drift apart.
///
///     RelayerClient.prepare -> AuthEntrySigner (EscrowInvocationGuard, digest, passkey) -> RelayerClient.submit -> status
struct EscrowCaller: Sendable {
    let relay: RelayClient
    let relayer: any RelayerClient
    let signer: AuthEntrySigner
    let pollAttempts: Int
    let pollDelay: Duration

    /// Returns what the relayer answered and whether the transaction is final (`false`: still pending after the wait).
    func run(
        _ intent: EscrowIntent, recipientPhone: String? = nil, reason: String? = nil, idempotencyKey: String
    ) async throws -> (SubmittedHiy, Bool) {
        let prepared = try await relayer.prepare(intent, recipientPhone: recipientPhone, reason: reason, idempotencyKey: idempotencyKey)
        let expiry = try AuthEntrySigner.expirationLedger(latestLedger: prepared.latestLedger)
        let signed = try await signer.sign(authEntryXDR: prepared.authEntryXDR, escrowIntent: intent, signatureExpirationLedger: expiry)
        let submitted = try await relayer.submit(prepared, signed: signed)
        let status = try await RelaySendService.settle(submitted: submitted, preparedID: prepared.preparedID, attempts: pollAttempts, delay: pollDelay) {
            try await relay.claimStatus(preparedID: $0)
        }
        return (submitted, status == .success)
    }
}

/// The hiys of this wallet, read from the relay (which follows the contract) and settled with the wallet's passkey
/// through the relayer (D-038).
public struct RelayHiysRepository: HiysRepository {
    private let relay: RelayClient
    private let relayer: any RelayerClient
    /// Built when a hiy is accepted or declined, because that needs the passkey. Listing never does.
    private let makeSigner: @Sendable () async throws -> AuthEntrySigner
    /// A wallet that has only ever received money may not be on chain yet, and the relay settles only for deployed accounts.
    /// With this set, accepting or declining deploys the account first (idempotent on the relay).
    private let identity: RelaySendService.WalletIdentity?
    private let pollAttempts: Int
    private let pollDelay: Duration

    public init(
        relay: RelayClient, relayer: (any RelayerClient)? = nil, identity: RelaySendService.WalletIdentity? = nil,
        makeSigner: @escaping @Sendable () async throws -> AuthEntrySigner, pollAttempts: Int = 20, pollDelay: Duration = .seconds(3)
    ) {
        self.identity = identity
        self.relay = relay
        self.relayer = relayer ?? HiyRelayerClient(relay: relay, log: SponsorshipLog())
        self.makeSigner = makeSigner
        self.pollAttempts = pollAttempts
        self.pollDelay = pollDelay
    }

    public func hiys(for account: StellarAddress) async throws -> [Hiy] {
        try await relay.listClaims(account: account).compactMap { Hiy($0, as: account) }
    }

    public func directHiys(for account: StellarAddress) async throws -> [DirectHiy] {
        try await relay.listDirectHiys(account: account).compactMap { DirectHiy($0, as: account) }
    }

    public func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure) {
        do {
            if let identity {
                _ = try await relay.deployAccount(
                    credentialID: identity.credentialID, publicKey65: identity.publicKey65, idempotencyKey: "deploy-\(identity.credentialID.hexString)")
            }
            let intent: EscrowIntent = op == .accept ? .accept(account: account, claimID: claimID) : .decline(account: account, claimID: claimID)
            let caller = EscrowCaller(relay: relay, relayer: relayer, signer: try await makeSigner(), pollAttempts: pollAttempts, pollDelay: pollDelay)
            // The same key for the same claim and op: a retry after an unknown outcome cannot settle twice. A prepared call the
            // relay closed (three rejected submits, D-028) cannot be reused, so only that case moves on to a new key.
            let base = "settle-\(op == .accept ? "accept" : "decline")-\(claimID.hex)"
            for attempt in 1...3 {
                do {
                    _ = try await caller.run(intent, idempotencyKey: attempt == 1 ? base : "\(base)-\(attempt)")
                    return
                } catch let failure as SendFailure where failure.needsNewIdempotencyKey && attempt < 3 {
                    continue
                } catch RelayError.server(_, "conflict", _, _) where attempt < 3 {
                    // Either the prepared call was closed, or the claim is already settled: look before trying again.
                    if let claim = try? await relay.getClaim(claimID: claimID), claim.state != .open { throw RelayError.server(status: 409, code: "conflict", message: "", cause: nil) }
                    continue
                }
            }
        } catch let failure as SendFailure {
            throw failure
        } catch {
            throw Self.failure(for: error, op: op)
        }
    }

    public func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure) {
        do {
            let attestation = try await relay.phoneVerify(claimID: claimID, phone: phone, code: code, recipient: account, op: op == .accept ? .accept : .decline)
            let submitted = try await relayer.submitAttested(
                claimID: claimID, recipient: account, attestation: attestation, idempotencyKey: "attested-\(attestation.op.rawValue)-\(claimID.hex)")
            if submitted.status == .failed || submitted.status == .rejected {
                throw SendFailure(reason: .failedOnChain, message: Copy.text("error.send.failed"))
            }
        } catch let failure as SendFailure {
            throw failure
        } catch RelayError.server(_, "policy_denied", _, _) {
            throw SendFailure(reason: .other, message: Copy.text("error.settle.code"))
        } catch RelayError.server(_, "rate_limited", _, _) {
            throw SendFailure(reason: .other, message: Copy.text("error.settle.tooMany"))
        } catch {
            throw Self.failure(for: error, op: op)
        }
    }

    /// The messages say what happened to the money, in the words of the screen.
    static func failure(for error: any Error, op: SettleOp) -> SendFailure {
        if case RelayError.server(_, let code, _, _) = error {
            switch code {
            case "expired": return SendFailure(reason: .other, message: Copy.text("error.settle.expired"))
            case "conflict": return SendFailure(reason: .other, message: Copy.text("error.settle.done"))
            case "not_found": return SendFailure(reason: .other, message: Copy.text("error.settle.notFound"))
            default: break
            }
        }
        let base = RelaySendService.failure(for: error)
        let verb = Copy.text(op == .accept ? "common.accept" : "common.decline").lowercased()
        switch base.reason {
        case .offline: return SendFailure(reason: .offline, message: Copy.text("error.offline.settle", ["verb": verb]))
        case .signingFailed: return SendFailure(reason: .signingFailed, message: base.message)
        default: return SendFailure(reason: base.reason, message: Copy.text("error.settle.failed", ["verb": verb]))
        }
    }
}
