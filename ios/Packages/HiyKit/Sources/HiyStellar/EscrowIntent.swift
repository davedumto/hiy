import Foundation
import HiyCore

public enum EscrowIntentError: Error, Equatable, Sendable {
    /// `from` / `account` must be the user's smart account (`C...`).
    case accountNotContract
    case amountNotPositive
}

/// What the user asked for and approved on screen, for the escrow: lock a payment, accept one, or
/// decline one. `EscrowInvocationGuard` checks every authorization entry against it before the
/// passkey signs (D-022), the way `InvocationGuard` does for a plain `TransferIntent`.
///
/// The cases are plain data; `validate()` is what makes an intent safe to sign, and both the guard
/// and `AuthEntrySigner` call it first.
public enum EscrowIntent: Sendable, Equatable {
    /// `from` locks `amount` for 24 hours. `recipient` is `nil` for someone not yet on Hiy: they claim
    /// with a phone attestation instead of a signature.
    case create(from: StellarAddress, claimID: ClaimID, recipient: StellarAddress?, amount: USDCAmount)
    /// The recipient `account` accepts the claim.
    case accept(account: StellarAddress, claimID: ClaimID)
    /// The recipient `account` declines the claim; the funds go back to the sender.
    case decline(account: StellarAddress, claimID: ClaimID)

    /// The smart account that signs: the sender for `create`, the recipient for `accept` and `decline`.
    public var account: StellarAddress {
        switch self {
        case .create(let from, _, _, _): from
        case .accept(let account, _), .decline(let account, _): account
        }
    }

    public var claimID: ClaimID {
        switch self {
        case .create(_, let claimID, _, _), .accept(_, let claimID), .decline(_, let claimID): claimID
        }
    }

    /// Throws `EscrowIntentError` unless the account is a contract address and a created amount is positive.
    public func validate() throws {
        guard account.kind == .contract else { throw EscrowIntentError.accountNotContract }
        if case .create(_, _, _, let amount) = self, amount.baseUnits <= 0 { throw EscrowIntentError.amountNotPositive }
    }
}
