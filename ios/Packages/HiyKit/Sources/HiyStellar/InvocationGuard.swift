import Foundation
import HiyCore
import stellarsdk

/// The part of an authorization entry that did not match what the user approved.
public enum GuardedField: String, Sendable, Equatable {
    case credentials
    case credentialsAddress
    case rootFunction
    case contract
    case function
    case argumentCount
    case from
    case to
    case amount
    case subInvocations
    // Added for the escrow guard (`EscrowInvocationGuard`).
    case escrowContract
    case claimID
    case recipient
    case attestation
    case validUntil
}

/// A typed refusal that names the offending field. Messages contain only public data.
public struct InvocationGuardError: Error, Equatable, Sendable, CustomStringConvertible {
    public let field: GuardedField
    public let detail: String

    public var description: String { "InvocationGuard rejected \(field.rawValue): \(detail)" }
}

/// No blind signing (D-022). The relay builds the transaction, so the client must not trust the
/// authorization entry it returns: before a passkey signs anything, the entry has to say exactly
/// "this account pays this recipient this amount of the canonical USDC, and nothing else".
///
///     credentials      v2 address credentials, for the user's own account
///     root invocation  canonical USDC SAC . transfer(from, to, amount)
///     arguments        from = the user's account, to = intent.to, amount = intent.amount as i128
///     sub-invocations  none
///
/// Anything else throws. The guard checks the entry itself, not the transaction around it: the entry
/// is the only thing the signature authorizes.
public struct InvocationGuard: Sendable {
    public static let transferFunction = "transfer"

    public let usdcContract: StellarAddress

    public init(usdcContract: StellarAddress) { self.usdcContract = usdcContract }

    public init(network: NetworkConfig) { self.init(usdcContract: network.usdcContract) }

    public func verify(_ entry: SorobanAuthorizationEntryXDR, intent: TransferIntent) throws {
        try GuardChecks.requireV2Credentials(entry, account: intent.from)
        let call = try GuardChecks.requireContractCall(
            entry.rootInvocation.function, otherwise: .rootFunction, "the root invocation is not a contract function call")
        try GuardChecks.requireTransfer(call, usdcContract: usdcContract, from: intent.from, to: intent.to, amount: intent.amount)
        guard entry.rootInvocation.subInvocations.isEmpty else {
            throw GuardChecks.reject(.subInvocations, "expected none, found \(entry.rootInvocation.subInvocations.count)")
        }
    }
}
