import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

final class InvocationGuardTests: XCTestCase {
    private var chain: VectorChain!
    private var guardian: InvocationGuard!
    private var intent: TransferIntent!
    private var entry: SorobanAuthorizationEntryXDR { chain.recordedEntry }

    // Real, distinct, valid addresses that are not the ones in the vector.
    private let otherAccount = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
    private let otherContract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4"

    override func setUpWithError() throws {
        chain = try VectorChain()
        guardian = InvocationGuard(network: chain.network)
        intent = try chain.intent()
    }

    /// Asserts the guard rejects `entry` and that the error names `field`.
    private func assertRejected(
        _ entry: SorobanAuthorizationEntryXDR, field: GuardedField, intent: TransferIntent? = nil, _ message: String = "",
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertThrowsError(try guardian.verify(entry, intent: intent ?? self.intent), message, file: file, line: line) { error in
            guard let error = error as? InvocationGuardError else { return XCTFail("wrong error type: \(error)", file: file, line: line) }
            XCTAssertEqual(error.field, field, "\(message) \(error.description)", file: file, line: line)
            XCTAssertFalse(error.detail.isEmpty, file: file, line: line)
        }
    }

    // MARK: Accepts

    func testAcceptsTheRecordedVectorEntry() throws {
        XCTAssertNoThrow(try guardian.verify(entry, intent: intent))
    }

    func testAcceptsTheEntryAfterItIsSigned() throws {
        // The signature and expiration are not part of what the guard checks.
        XCTAssertNoThrow(try guardian.verify(chain.signedEntry, intent: intent))
    }

    func testAcceptsAContractRecipient() throws {
        let toContract = try StellarAddress(otherContract)
        let contractIntent = try TransferIntent(from: intent.from, to: toContract, amount: intent.amount)
        let edited = Entries.editingCall(entry) { $0.args[1] = .address(try! toContract.scAddress()) }
        XCTAssertNoThrow(try guardian.verify(edited, intent: contractIntent))
    }

    func testAcceptsOtherAmounts() throws {
        for baseUnits: Int64 in [1, 10_000_000, Int64.max] {
            let amount = try USDCAmount(baseUnits: baseUnits)
            let amountIntent = try TransferIntent(from: intent.from, to: intent.to, amount: amount)
            let edited = Entries.editingCall(entry) { $0.args[2] = .i128(Int128PartsXDR(hi: 0, lo: UInt64(baseUnits))) }
            XCTAssertNoThrow(try guardian.verify(edited, intent: amountIntent), "\(baseUnits)")
        }
    }

    // MARK: The six required rejections

    func testRejectsWrongContract() throws {
        for wrong in [otherContract, chain.network.webauthnVerifier.string, chain.network.accountFactory.string, intent.from.string] {
            let edited = Entries.editingCall(entry) { $0.contractAddress = try! Entries.address(wrong) }
            assertRejected(edited, field: .contract)
        }
    }

    func testRejectsAnAccountInPlaceOfTheContract() throws {
        // A G address with the right-looking shape: the issuer itself, not its contract.
        let edited = Entries.editingCall(entry) { $0.contractAddress = try! Entries.address(chain.network.usdcIssuer.string) }
        assertRejected(edited, field: .contract)
    }

    func testRejectsWrongFunction() throws {
        for name in ["transfer_from", "approve", "mint", "burn", "Transfer", "transfer ", "transfe", ""] {
            let edited = Entries.editingCall(entry) { $0.functionName = Data(name.utf8) }
            assertRejected(edited, field: .function)
        }
        let nonUTF8 = Entries.editingCall(entry) { $0.functionName = Data([0xff, 0xfe]) }
        assertRejected(nonUTF8, field: .function)
    }

    func testRejectsWrongAmount() throws {
        let mismatches: [(String, SCValXDR)] = [
            ("one more base unit", .i128(Int128PartsXDR(hi: 0, lo: 25_000_001))),
            ("one less base unit", .i128(Int128PartsXDR(hi: 0, lo: 24_999_999))),
            ("zero", .i128(Int128PartsXDR(hi: 0, lo: 0))),
            ("a huge amount", .i128(Int128PartsXDR(hi: 0, lo: UInt64(Int64.max)))),
            ("high word set", .i128(Int128PartsXDR(hi: 1, lo: 25_000_000))),
            ("negative i128", .i128(Int128PartsXDR(hi: -1, lo: UInt64.max - 24_999_999))),
            ("an i64", .i64(25_000_000)),
            ("a u128", .u128(UInt128PartsXDR(hi: 0, lo: 25_000_000))),
            ("a u32", .u32(25_000_000)),
            ("a string", .string(Data("25000000".utf8))),
            ("an address", .address(try Entries.address(otherAccount))),
        ]
        for (label, argument) in mismatches {
            assertRejected(Entries.editingCall(entry) { $0.args[2] = argument }, field: .amount, label)
        }
    }

    func testRejectsWrongRecipient() throws {
        for wrong in [otherAccount, otherContract, intent.from.string] {
            let edited = Entries.editingCall(entry) { $0.args[1] = .address(try! Entries.address(wrong)) }
            assertRejected(edited, field: .to)
        }
        assertRejected(Entries.editingCall(entry) { $0.args[1] = .string(Data(intent.to.string.utf8)) }, field: .to)
    }

    func testRejectsWrongRecipientInTheIntent() throws {
        // The relay's entry is untouched but the user meant to pay somebody else.
        let other = try TransferIntent(from: intent.from, to: StellarAddress(otherAccount), amount: intent.amount)
        assertRejected(entry, field: .to, intent: other)
    }

    func testRejectsWrongAmountInTheIntent() throws {
        let other = try TransferIntent(from: intent.from, to: intent.to, amount: USDCAmount(baseUnits: 25_000_001))
        assertRejected(entry, field: .amount, intent: other)
    }

    func testRejectsWrongFromArgument() throws {
        for wrong in [otherContract, otherAccount, chain.network.usdcContract.string] {
            let edited = Entries.editingCall(entry) { $0.args[0] = .address(try! Entries.address(wrong)) }
            assertRejected(edited, field: .from)
        }
        assertRejected(Entries.editingCall(entry) { $0.args[0] = .symbol("me") }, field: .from)
    }

    func testRejectsWrongCredentialsAddress() throws {
        for wrong in [otherContract, otherAccount] {
            let edited = Entries.editingCredentials(entry) { $0.address = try! Entries.address(wrong) }
            assertRejected(edited, field: .credentialsAddress)
        }
    }

    func testRejectsWrongFromInTheIntent() throws {
        let other = try TransferIntent(from: StellarAddress(otherContract), to: intent.to, amount: intent.amount)
        assertRejected(entry, field: .credentialsAddress, intent: other)
    }

    func testRejectsASubInvocation() throws {
        var withSub = entry
        withSub.rootInvocation.subInvocations = [SorobanAuthorizedInvocationXDR(function: entry.rootInvocation.function, subInvocations: [])]
        assertRejected(withSub, field: .subInvocations)
    }

    func testRejectsEverySubInvocationShape() throws {
        let leaf = SorobanAuthorizedInvocationXDR(function: entry.rootInvocation.function, subInvocations: [])
        let nested = SorobanAuthorizedInvocationXDR(function: entry.rootInvocation.function, subInvocations: [leaf])
        let transferAway = Entries.editingCall(entry) { $0.functionName = Data("approve".utf8) }.rootInvocation
        for subs in [[leaf], [leaf, leaf], [nested], [transferAway]] {
            var edited = entry
            edited.rootInvocation.subInvocations = subs
            assertRejected(edited, field: .subInvocations)
        }
    }

    // MARK: Other malformed entries

    func testRejectsWrongArgumentCount() throws {
        assertRejected(Entries.editingCall(entry) { $0.args = Array($0.args.prefix(2)) }, field: .argumentCount)
        assertRejected(Entries.editingCall(entry) { $0.args.append(.u32(1)) }, field: .argumentCount)
        assertRejected(Entries.editingCall(entry) { $0.args = [] }, field: .argumentCount)
    }

    func testRejectsLegacyV1Credentials() throws {
        var v1 = entry
        v1.credentials = .address(chain.credentials)
        assertRejected(v1, field: .credentials)
        XCTAssertThrowsError(try guardian.verify(v1, intent: intent)) {
            XCTAssertTrue(($0 as? InvocationGuardError)?.detail.contains("addressV1") == true)
        }
    }

    func testRejectsSourceAccountCredentials() throws {
        var sourceAccount = entry
        sourceAccount.credentials = .sourceAccount
        assertRejected(sourceAccount, field: .credentials)
    }

    func testRejectsAnInvocationThatIsNotAContractCall() throws {
        let preimage = ContractIDPreimageXDR.fromAddress(
            ContractIDPreimageFromAddressXDR(address: try Entries.address(otherContract), salt: WrappedData32(Data(count: 32))))
        let create = CreateContractArgsXDR(contractIDPreimage: preimage, executable: .wasm(WrappedData32(Data(count: 32))))
        var edited = entry
        edited.rootInvocation.function = .createContractHostFn(create)
        assertRejected(edited, field: .rootFunction)
    }

    // MARK: The error

    func testErrorsNameTheFieldAndWhatWasFound() throws {
        let edited = Entries.editingCall(entry) { $0.args[2] = .i128(Int128PartsXDR(hi: 0, lo: 99)) }
        XCTAssertThrowsError(try guardian.verify(edited, intent: intent)) { error in
            let text = String(describing: error)
            XCTAssertTrue(text.contains("amount"), text)
            XCTAssertTrue(text.contains("25000000"), text)
            XCTAssertTrue(text.contains("99"), text)
        }
    }

    func testGuardChecksTheCanonicalContractItWasBuiltWith() throws {
        // A guard built for another USDC contract refuses the vector's entry: the contract is data, not a constant.
        let other = InvocationGuard(usdcContract: try StellarAddress(otherContract))
        XCTAssertThrowsError(try other.verify(entry, intent: intent)) { XCTAssertEqual(($0 as? InvocationGuardError)?.field, .contract) }
    }
}
