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
        guard case .addressV2(let credentials) = entry.credentials else {
            let found = CredentialsKind(entry.credentials).rawValue
            throw reject(.credentials, "expected addressV2 credentials, found \(found)")
        }
        try require(.credentialsAddress, credentials.address, equals: intent.from, label: "the user's account")

        guard case .contractFn(let call) = entry.rootInvocation.function else {
            throw reject(.rootFunction, "the root invocation is not a contract function call")
        }
        try require(.contract, call.contractAddress, equals: usdcContract, label: "the canonical USDC contract")
        guard call.functionName == Data(Self.transferFunction.utf8) else {
            let found = call.functionNameString.map { "\"\($0)\"" } ?? "non-UTF-8 bytes"
            throw reject(.function, "expected \"\(Self.transferFunction)\", found \(found)")
        }
        guard call.args.count == 3 else {
            throw reject(.argumentCount, "transfer takes 3 arguments, found \(call.args.count)")
        }
        try requireAddressArgument(.from, call.args[0], equals: intent.from)
        try requireAddressArgument(.to, call.args[1], equals: intent.to)
        try requireAmountArgument(call.args[2], equals: intent.amount)

        guard entry.rootInvocation.subInvocations.isEmpty else {
            throw reject(.subInvocations, "expected none, found \(entry.rootInvocation.subInvocations.count)")
        }
    }

    // MARK: Checks

    private func require(_ field: GuardedField, _ actual: SCAddressXDR, equals expected: StellarAddress, label: String) throws {
        guard try Self.same(actual, expected) else {
            throw reject(field, "expected \(label) \(expected), found \(Self.describe(actual))")
        }
    }

    private func requireAddressArgument(_ field: GuardedField, _ argument: SCValXDR, equals expected: StellarAddress) throws {
        guard case .address(let actual) = argument else {
            throw reject(field, "expected an address argument, found \(Self.typeName(of: argument))")
        }
        try require(field, actual, equals: expected, label: "address")
    }

    /// Amount must be an i128 holding exactly the intended base units: `hi` 0 and `lo` the amount.
    /// Another representation of the same number is not possible for a non-negative Int64, so any
    /// other shape (negative, wider, another integer type) is a mismatch.
    private func requireAmountArgument(_ argument: SCValXDR, equals expected: USDCAmount) throws {
        guard case .i128(let parts) = argument else {
            throw reject(.amount, "expected an i128 argument, found \(Self.typeName(of: argument))")
        }
        guard parts.hi == 0, parts.lo == UInt64(expected.baseUnits) else {
            throw reject(.amount, "expected \(expected.baseUnits) base units, found i128 hi=\(parts.hi) lo=\(parts.lo)")
        }
    }

    // MARK: Helpers

    private func reject(_ field: GuardedField, _ detail: String) -> InvocationGuardError {
        InvocationGuardError(field: field, detail: detail)
    }

    /// Compared as XDR bytes, so the two addresses must agree on type and payload.
    private static func same(_ actual: SCAddressXDR, _ expected: StellarAddress) throws -> Bool {
        try xdrBytes(actual) == xdrBytes(expected.scAddress())
    }

    private static func describe(_ address: SCAddressXDR) -> String {
        (try? StellarAddress(scAddress: address).string) ?? "an unsupported address type"
    }

    private static func typeName(of value: SCValXDR) -> String {
        String(describing: value).prefix { $0 != "(" }.description
    }
}
