import Foundation
import HiyCore
import stellarsdk

/// The checks `InvocationGuard` and `EscrowInvocationGuard` share, so the two guards cannot drift
/// apart on what "this address / this amount / this transfer" means (D-022).
enum GuardChecks {
    static func reject(_ field: GuardedField, _ detail: String) -> InvocationGuardError {
        InvocationGuardError(field: field, detail: detail)
    }

    /// Credentials must be `addressV2` for exactly `account`.
    static func requireV2Credentials(_ entry: SorobanAuthorizationEntryXDR, account: StellarAddress) throws {
        guard case .addressV2(let credentials) = entry.credentials else {
            let found = CredentialsKind(entry.credentials).rawValue
            throw reject(.credentials, "expected addressV2 credentials, found \(found)")
        }
        try require(.credentialsAddress, credentials.address, equals: account, label: "the user's account")
    }

    /// The invocation's function must be a contract call.
    static func requireContractCall(_ function: SorobanAuthorizedFunctionXDR, otherwise field: GuardedField, _ detail: String) throws -> InvokeContractArgsXDR {
        guard case .contractFn(let call) = function else { throw reject(field, detail) }
        return call
    }

    static func requireFunctionName(_ call: InvokeContractArgsXDR, _ expected: String) throws {
        guard call.functionName == Data(expected.utf8) else {
            let found = call.functionNameString.map { "\"\($0)\"" } ?? "non-UTF-8 bytes"
            throw reject(.function, "expected \"\(expected)\", found \(found)")
        }
    }

    static func requireArgumentCount(_ call: InvokeContractArgsXDR, _ expected: Int, of function: String) throws {
        guard call.args.count == expected else {
            throw reject(.argumentCount, "\(function) takes \(expected) arguments, found \(call.args.count)")
        }
    }

    /// `usdc.transfer(from, to, amount)` and nothing else: the contract, the name, three arguments.
    static func requireTransfer(
        _ call: InvokeContractArgsXDR, usdcContract: StellarAddress, from: StellarAddress, to: StellarAddress, amount: USDCAmount
    ) throws {
        try require(.contract, call.contractAddress, equals: usdcContract, label: "the canonical USDC contract")
        try requireFunctionName(call, InvocationGuard.transferFunction)
        try requireArgumentCount(call, 3, of: "transfer")
        try requireAddressArgument(.from, call.args[0], equals: from)
        try requireAddressArgument(.to, call.args[1], equals: to)
        try requireAmountArgument(call.args[2], equals: amount)
    }

    static func require(_ field: GuardedField, _ actual: SCAddressXDR, equals expected: StellarAddress, label: String) throws {
        guard try same(actual, expected) else {
            throw reject(field, "expected \(label) \(expected), found \(describe(actual))")
        }
    }

    static func requireAddressArgument(_ field: GuardedField, _ argument: SCValXDR, equals expected: StellarAddress) throws {
        guard case .address(let actual) = argument else {
            throw reject(field, "expected an address argument, found \(typeName(of: argument))")
        }
        try require(field, actual, equals: expected, label: "address")
    }

    /// Amount must be an i128 holding exactly the intended base units: `hi` 0 and `lo` the amount.
    /// Another representation of the same number is not possible for a non-negative Int64, so any
    /// other shape (negative, wider, another integer type) is a mismatch.
    static func requireAmountArgument(_ argument: SCValXDR, equals expected: USDCAmount) throws {
        guard case .i128(let parts) = argument else {
            throw reject(.amount, "expected an i128 argument, found \(typeName(of: argument))")
        }
        guard parts.hi == 0, parts.lo == UInt64(expected.baseUnits) else {
            throw reject(.amount, "expected \(expected.baseUnits) base units, found i128 hi=\(parts.hi) lo=\(parts.lo)")
        }
    }

    /// Compared as XDR bytes, so the two addresses must agree on type and payload.
    static func same(_ actual: SCAddressXDR, _ expected: StellarAddress) throws -> Bool {
        try xdrBytes(actual) == xdrBytes(expected.scAddress())
    }

    static func describe(_ address: SCAddressXDR) -> String {
        (try? StellarAddress(scAddress: address).string) ?? "an unsupported address type"
    }

    static func typeName(of value: SCValXDR) -> String {
        String(describing: value).prefix { $0 != "(" }.description
    }
}
