import Foundation
import HiyCore

public enum TransferIntentError: Error, Equatable, Sendable {
    case fromNotContract
    case amountNotPositive
}

/// What the user asked for and approved on screen: pay `amount` USDC from their own account `from`
/// to `to`. Everything the app is about to sign is checked against this by `InvocationGuard`.
public struct TransferIntent: Sendable, Equatable {
    /// The user's own smart account (`C...`).
    public let from: StellarAddress
    /// The recipient: a `G...` account or a `C...` contract.
    public let to: StellarAddress
    public let amount: USDCAmount

    public init(from: StellarAddress, to: StellarAddress, amount: USDCAmount) throws {
        guard from.kind == .contract else { throw TransferIntentError.fromNotContract }
        guard amount.baseUnits > 0 else { throw TransferIntentError.amountNotPositive }
        self.from = from
        self.to = to
        self.amount = amount
    }
}
