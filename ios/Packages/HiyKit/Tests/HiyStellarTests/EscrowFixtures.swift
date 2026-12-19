import Foundation
import HiyCore
import stellarsdk
@testable import HiyStellar

/// The values behind `docs/vectors/relay-v2/*.json`: fake but valid addresses, ids and hashes that the
/// TypeScript relay tests read from the same files.
enum Sample {
    static let sender = "CC5RGSN3ZEOGTXAPUIS45NXQ6O3XNMF6YPVPZ4VR7526KOZ4VH7RXOXJ"
    static let recipient = "CCBOBNWU3GUWNTBTXLU4EASK4DBBA4PNFIJLUBKVVFP2NZJZL3SEHZW6"
    static let escrow = "CCM3EVGB5DITF7JNCCWOPG3IWUDAI3EMQAFHGCKQVWPVTVPYS74AITZE"
    static let otherAccount = "GAGH76ET5PAOX7S4TPUFEIVHGWCEXFWEVXEEKHO7VRQPWVBKD2FIDFLE"
    static let otherContract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4"
    static let claim1 = "2efc47f9c920a82bb3b9c3e2d8594aa35ebd6bcf9316a30b623e9ae8648b8ab5"
    static let claim2 = "cdd8f6f0d801f189e00041f614eae08768a095d4053a3325c797483672194716"
    static let claim3 = "793d3dbd2fa448ba3195e59d822c0602246014822d9f55d1249faa6ca4779d53"
    static let tx1 = "d66df5963fe3008e3940d89b8e6f0dd3ef55faa8b68cdfbf49c8d6f6b6afad12"
    static let tx2 = "cdc2e01cc6580ab60e130053c28ec3e8d35e1b201ac01cac5b80f9b32e138d06"
    static let tx3 = "bcefebdeb763b1ecff0bd00e1613e4204e11f9789269818f3cf353135fc41ca3"
    static let tx4 = "e40c136e211a1d06db167b76c775128ee7c6b5753687f0f6b9b6c777fa6d69ab"
    static let attestationHex =
        "799a0397da58979b4b508c9e93a566ddf1a7b409b68ee2fca76fe0bac738f8b083668572b0ca4d9153da84d9b88c04e7d2be4ddde415aa2c22a485a4821257ba"
    static let phone = "+2348012345678"
    static let nonce: Int64 = 4_785_001_273_412_208_913
    static let amount: Int64 = 25_000_000
}

/// A configured network, valid intents and well-formed entries for the escrow guard tests.
struct EscrowWorld {
    let network: NetworkConfig
    let sender: StellarAddress
    let recipient: StellarAddress
    let escrow: StellarAddress
    let usdc: StellarAddress
    let claimID: ClaimID
    let amount: USDCAmount

    init(escrowConfigured: Bool = true) throws {
        let bundled = try NetworkConfig.bundledTestnet()
        escrow = try StellarAddress(Sample.escrow)
        network = try NetworkConfig(
            name: bundled.name, passphrase: bundled.passphrase, usdcIssuer: bundled.usdcIssuer, usdcContract: bundled.usdcContract,
            webauthnVerifier: bundled.webauthnVerifier, accountFactory: bundled.accountFactory, accountWasmHash: bundled.accountWasmHash,
            escrowContract: escrowConfigured ? escrow : nil)
        usdc = bundled.usdcContract
        sender = try StellarAddress(Sample.sender)
        recipient = try StellarAddress(Sample.recipient)
        claimID = try ClaimID(hex: Sample.claim1)
        amount = try USDCAmount(baseUnits: Sample.amount)
    }

    func guardian() throws -> EscrowInvocationGuard { try EscrowInvocationGuard(network: network) }

    // MARK: Intents

    /// A created claim for a recipient already on Hiy.
    func createKnown() -> EscrowIntent { .create(from: sender, claimID: claimID, recipient: recipient, amount: amount) }
    /// A created claim for someone not yet on Hiy.
    func createPhone() -> EscrowIntent { .create(from: sender, claimID: claimID, recipient: nil, amount: amount) }
    func accept() -> EscrowIntent { .accept(account: recipient, claimID: claimID) }
    func decline() -> EscrowIntent { .decline(account: recipient, claimID: claimID) }

    // MARK: Entries

    func credentials(_ account: StellarAddress) throws -> SorobanCredentialsXDR {
        .addressV2(SorobanAddressCredentialsXDR(address: try account.scAddress(), nonce: Sample.nonce, signatureExpirationLedger: 0, signature: .void))
    }

    func call(_ contract: StellarAddress, _ function: String, _ args: [SCValXDR]) throws -> SorobanAuthorizedFunctionXDR {
        .contractFn(InvokeContractArgsXDR(contractAddress: try contract.scAddress(), functionName: function, args: args))
    }

    func address(_ value: StellarAddress) throws -> SCValXDR { .address(try value.scAddress()) }

    func i128(_ amount: USDCAmount) -> SCValXDR { .i128(Int128PartsXDR(hi: 0, lo: UInt64(amount.baseUnits))) }

    /// `USDC.transfer(from, escrow, amount)`.
    func fundingTransfer(from: StellarAddress? = nil) throws -> SorobanAuthorizedInvocationXDR {
        SorobanAuthorizedInvocationXDR(
            function: try call(usdc, "transfer", [try address(from ?? sender), try address(escrow), i128(amount)]), subInvocations: [])
    }

    /// The unsigned entry the relay would return for a `create` intent.
    func createEntry(recipient: StellarAddress?) throws -> SorobanAuthorizationEntryXDR {
        let root = SorobanAuthorizedInvocationXDR(
            function: try call(escrow, "create_claim", [
                try address(sender), .bytes(claimID.data), try recipient.map(address) ?? .void, i128(amount),
            ]),
            subInvocations: [try fundingTransfer()])
        return SorobanAuthorizationEntryXDR(credentials: try credentials(sender), rootInvocation: root)
    }

    /// The unsigned entry for `accept` or `decline` by the recipient.
    func settleEntry(_ function: String) throws -> SorobanAuthorizationEntryXDR {
        let root = SorobanAuthorizedInvocationXDR(
            function: try call(escrow, function, [.bytes(claimID.data), try address(recipient), .void, .u64(0)]), subInvocations: [])
        return SorobanAuthorizationEntryXDR(credentials: try credentials(recipient), rootInvocation: root)
    }
}

extension SorobanAuthorizationEntryXDR {
    var base64XDR: String { (try? xdrBytes(self).base64EncodedString()) ?? "" }

    /// A copy with the root contract call edited.
    func editingRoot(_ edit: (inout InvokeContractArgsXDR) -> Void) -> SorobanAuthorizationEntryXDR {
        Entries.editingCall(self, edit)
    }

    /// A copy with the first sub-invocation's contract call edited.
    func editingSub(_ edit: (inout InvokeContractArgsXDR) -> Void) -> SorobanAuthorizationEntryXDR {
        var entry = self
        guard case .contractFn(var call) = entry.rootInvocation.subInvocations[0].function else { preconditionFailure("not a contract call") }
        edit(&call)
        entry.rootInvocation.subInvocations[0].function = .contractFn(call)
        return entry
    }
}
