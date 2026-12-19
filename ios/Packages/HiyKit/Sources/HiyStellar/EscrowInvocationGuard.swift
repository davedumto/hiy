import Foundation
import HiyCore
import stellarsdk

/// No blind signing for the escrow (D-022, D-041). Before a passkey signs an escrow authorization
/// entry, the entry has to say exactly what the user approved, and nothing else.
///
///     credentials      v2 address credentials, for the intent's own account
///
///     create           escrow.create_claim(from, claimId, recipient | void, amount i128)
///                        exactly one sub-invocation: USDC.transfer(from, escrow, amount), with no
///                        sub-invocations of its own
///     accept / decline  escrow.accept | escrow.decline(claimId, account, void, 0 u64)
///                        no sub-invocations. The attestation is void and `valid_until` is 0: a
///                        claim with a known recipient needs the recipient's own authorization, and
///                        the attested variant is submitted by the relay without a user signature.
///
/// Anything else throws an `InvocationGuardError` naming the field. The guard checks the entry
/// itself, not the transaction around it: the entry is the only thing the signature authorizes.
public struct EscrowInvocationGuard: Sendable {
    public static let createFunction = "create_claim"
    public static let acceptFunction = "accept"
    public static let declineFunction = "decline"

    public let escrowContract: StellarAddress
    public let usdcContract: StellarAddress

    public init(escrowContract: StellarAddress, usdcContract: StellarAddress) {
        self.escrowContract = escrowContract
        self.usdcContract = usdcContract
    }

    /// Throws `InvocationGuardError` (field `escrowContract`) when the network has no escrow
    /// configured: with nothing to compare against, nothing may be signed.
    public init(network: NetworkConfig) throws {
        guard let escrow = network.escrowContract else {
            throw GuardChecks.reject(.escrowContract, "no escrow contract is configured for \(network.name)")
        }
        self.init(escrowContract: escrow, usdcContract: network.usdcContract)
    }

    /// Throws `EscrowIntentError` for an intent that is not itself valid, `InvocationGuardError` for
    /// an entry that differs from it.
    public func verify(_ entry: SorobanAuthorizationEntryXDR, intent: EscrowIntent) throws {
        try intent.validate()
        try GuardChecks.requireV2Credentials(entry, account: intent.account)
        let call = try GuardChecks.requireContractCall(
            entry.rootInvocation.function, otherwise: .rootFunction, "the root invocation is not a contract function call")
        try GuardChecks.require(.escrowContract, call.contractAddress, equals: escrowContract, label: "the escrow contract")

        switch intent {
        case .create(let from, let claimID, let recipient, let amount):
            try GuardChecks.requireFunctionName(call, Self.createFunction)
            try GuardChecks.requireArgumentCount(call, 4, of: Self.createFunction)
            try GuardChecks.requireAddressArgument(.from, call.args[0], equals: from)
            try requireClaimID(call.args[1], equals: claimID)
            try requireRecipient(call.args[2], equals: recipient)
            try GuardChecks.requireAmountArgument(call.args[3], equals: amount)
            try requireFundingTransfer(entry.rootInvocation.subInvocations, from: from, amount: amount)
        case .accept(let account, let claimID):
            try requireSettlement(call, name: Self.acceptFunction, account: account, claimID: claimID, entry: entry)
        case .decline(let account, let claimID):
            try requireSettlement(call, name: Self.declineFunction, account: account, claimID: claimID, entry: entry)
        }
    }

    // MARK: Create

    /// The one sub-invocation of `create_claim`: the account moves exactly `amount` into the escrow.
    private func requireFundingTransfer(_ subInvocations: [SorobanAuthorizedInvocationXDR], from: StellarAddress, amount: USDCAmount) throws {
        guard subInvocations.count == 1, let funding = subInvocations.first else {
            throw GuardChecks.reject(.subInvocations, "expected exactly 1 (the USDC transfer into the escrow), found \(subInvocations.count)")
        }
        guard case .contractFn(let transfer) = funding.function else {
            throw GuardChecks.reject(.subInvocations, "the sub-invocation is not a contract function call")
        }
        try GuardChecks.requireTransfer(transfer, usdcContract: usdcContract, from: from, to: escrowContract, amount: amount)
        guard funding.subInvocations.isEmpty else {
            throw GuardChecks.reject(.subInvocations, "the USDC transfer has \(funding.subInvocations.count) nested sub-invocations, expected none")
        }
    }

    // MARK: Claim and decline

    private func requireSettlement(
        _ call: InvokeContractArgsXDR, name: String, account: StellarAddress, claimID: ClaimID, entry: SorobanAuthorizationEntryXDR
    ) throws {
        try GuardChecks.requireFunctionName(call, name)
        try GuardChecks.requireArgumentCount(call, 4, of: name)
        try requireClaimID(call.args[0], equals: claimID)
        try GuardChecks.requireAddressArgument(.recipient, call.args[1], equals: account)
        guard case .void = call.args[2] else {
            throw GuardChecks.reject(.attestation, "expected void (no attestation in a user-signed call), found \(GuardChecks.typeName(of: call.args[2]))")
        }
        guard case .u64(let validUntil) = call.args[3] else {
            throw GuardChecks.reject(.validUntil, "expected a u64 argument, found \(GuardChecks.typeName(of: call.args[3]))")
        }
        guard validUntil == 0 else {
            throw GuardChecks.reject(.validUntil, "expected 0, found \(validUntil)")
        }
        guard entry.rootInvocation.subInvocations.isEmpty else {
            throw GuardChecks.reject(.subInvocations, "expected none, found \(entry.rootInvocation.subInvocations.count)")
        }
    }

    // MARK: Arguments

    /// `BytesN<32>` is an ScVal bytes of exactly the claim id.
    private func requireClaimID(_ argument: SCValXDR, equals expected: ClaimID) throws {
        guard case .bytes(let bytes) = argument else {
            throw GuardChecks.reject(.claimID, "expected a bytes argument, found \(GuardChecks.typeName(of: argument))")
        }
        guard bytes == expected.data else {
            throw GuardChecks.reject(.claimID, "expected claim id \(expected.hex), found \(bytes.hexString)")
        }
    }

    /// `Option<Address>`: none is void and some is the address itself. A mismatch in either direction
    /// (a recipient where the user chose none, or none where the user chose one) is refused: it would
    /// change who can claim the money.
    private func requireRecipient(_ argument: SCValXDR, equals expected: StellarAddress?) throws {
        switch (argument, expected) {
        case (.void, nil):
            return
        case (.void, .some(let expected)):
            throw GuardChecks.reject(.recipient, "expected recipient \(expected), found none")
        case (.address, nil):
            throw GuardChecks.reject(.recipient, "expected no recipient (claimed by phone), found an address")
        case (.address, .some(let expected)):
            try GuardChecks.requireAddressArgument(.recipient, argument, equals: expected)
        default:
            throw GuardChecks.reject(.recipient, "expected an address or void, found \(GuardChecks.typeName(of: argument))")
        }
    }
}
