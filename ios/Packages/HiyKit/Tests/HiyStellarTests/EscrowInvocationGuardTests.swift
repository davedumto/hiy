import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

/// A mutation suite: start from a correct entry, change one thing, and the guard must refuse it and name
/// the field. The correct entries are built the way `docs/relay-v2-claims.md` describes them.
final class EscrowInvocationGuardTests: XCTestCase {
    private var world: EscrowWorld!
    private var guardian: EscrowInvocationGuard!
    private var createPhoneEntry: SorobanAuthorizationEntryXDR!
    private var createKnownEntry: SorobanAuthorizationEntryXDR!
    private var claimEntry: SorobanAuthorizationEntryXDR!
    private var declineEntry: SorobanAuthorizationEntryXDR!

    override func setUpWithError() throws {
        world = try EscrowWorld()
        guardian = try world.guardian()
        createPhoneEntry = try world.createEntry(recipient: nil)
        createKnownEntry = try world.createEntry(recipient: world.recipient)
        claimEntry = try world.settleEntry("accept")
        declineEntry = try world.settleEntry("decline")
    }

    // MARK: Helpers

    private func rejects(
        _ entry: SorobanAuthorizationEntryXDR, _ intent: EscrowIntent, _ field: GuardedField, _ label: String = "",
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertThrowsError(try guardian.verify(entry, intent: intent), label, file: file, line: line) { error in
            guard let error = error as? InvocationGuardError else { return XCTFail("\(label): wrong error type \(error)", file: file, line: line) }
            XCTAssertEqual(error.field, field, "\(label): \(error.description)", file: file, line: line)
            XCTAssertFalse(error.detail.isEmpty, label, file: file, line: line)
        }
    }

    private func accepts(_ entry: SorobanAuthorizationEntryXDR, _ intent: EscrowIntent, _ label: String = "", file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNoThrow(try guardian.verify(entry, intent: intent), label, file: file, line: line)
    }

    private func address(_ text: String) throws -> SCValXDR { .address(try StellarAddress(text).scAddress()) }

    private var wrongAddresses: [String] { [Sample.otherContract, Sample.otherAccount] }

    private func amountVariants(of base: Int64) -> [(String, SCValXDR)] {
        let lo = UInt64(base)
        return [
            ("one more", .i128(Int128PartsXDR(hi: 0, lo: lo + 1))),
            ("one less", .i128(Int128PartsXDR(hi: 0, lo: lo - 1))),
            ("zero", .i128(Int128PartsXDR(hi: 0, lo: 0))),
            ("a huge amount", .i128(Int128PartsXDR(hi: 0, lo: UInt64(Int64.max)))),
            ("high word set", .i128(Int128PartsXDR(hi: 1, lo: lo))),
            ("negative i128", .i128(Int128PartsXDR(hi: -1, lo: UInt64.max - lo + 1))),
            ("an i64", .i64(Int64(lo))),
            ("a u128", .u128(UInt128PartsXDR(hi: 0, lo: lo))),
            ("a u32", .u32(UInt32(lo))),
            ("a string", .string(Data(String(lo).utf8))),
            ("void", .void),
        ]
    }

    // MARK: Accepts

    func testAcceptsACreateForSomeoneNotYetOnHiy() {
        accepts(createPhoneEntry, world.createPhone())
    }

    func testAcceptsACreateForAKnownRecipient() {
        accepts(createKnownEntry, world.createKnown())
    }

    func testAcceptsClaimAndDecline() {
        accepts(claimEntry, world.accept())
        accepts(declineEntry, world.decline())
    }

    func testAcceptsACreateForAnAccountRecipientAndAContractRecipient() throws {
        for text in [Sample.otherAccount, Sample.otherContract] {
            let recipient = try StellarAddress(text)
            let entry = try world.createEntry(recipient: recipient)
            accepts(entry, .create(from: world.sender, claimID: world.claimID, recipient: recipient, amount: world.amount), text)
        }
    }

    func testAcceptsAnEntryAfterItIsSigned() throws {
        // The signature and expiration ledger are not part of what the guard checks.
        for (entry, intent) in [(createPhoneEntry!, world.createPhone()), (claimEntry!, world.accept())] {
            var signed = entry
            signed = try AuthEntrySigner.place(.bytes(Data(repeating: 1, count: 64)), expirationLedger: 99, in: signed)
            accepts(signed, intent)
        }
    }

    func testAcceptsOtherAmounts() throws {
        for baseUnits: Int64 in [1, 10_000_000, Int64.max] {
            let amount = try USDCAmount(baseUnits: baseUnits)
            let entry = try world.createEntry(recipient: nil)
                .editingRoot { $0.args[3] = .i128(Int128PartsXDR(hi: 0, lo: UInt64(baseUnits))) }
                .editingSub { $0.args[2] = .i128(Int128PartsXDR(hi: 0, lo: UInt64(baseUnits))) }
            accepts(entry, .create(from: world.sender, claimID: world.claimID, recipient: nil, amount: amount), "\(baseUnits)")
        }
    }

    func testAcceptsOtherClaimIDs() throws {
        let other = try ClaimID(hex: Sample.claim2)
        let entry = createPhoneEntry.editingRoot { $0.args[1] = .bytes(other.data) }
        accepts(entry, .create(from: world.sender, claimID: other, recipient: nil, amount: world.amount))
    }

    // MARK: Configuration

    func testRefusesToBeBuiltWithoutAnEscrowInTheNetworkConfig() throws {
        let bare = try EscrowWorld(escrowConfigured: false)
        XCTAssertNil(bare.network.escrowContract)
        XCTAssertThrowsError(try EscrowInvocationGuard(network: bare.network)) { error in
            XCTAssertEqual((error as? InvocationGuardError)?.field, .escrowContract)
            XCTAssertTrue(String(describing: error).contains("no escrow contract is configured"))
        }
    }

    func testAGuardForAnotherEscrowRefusesTheEntry() throws {
        let other = EscrowInvocationGuard(escrowContract: try StellarAddress(Sample.otherContract), usdcContract: world.usdc)
        for (entry, intent) in [(createPhoneEntry!, world.createPhone()), (claimEntry!, world.accept()), (declineEntry!, world.decline())] {
            XCTAssertThrowsError(try other.verify(entry, intent: intent)) { XCTAssertEqual(($0 as? InvocationGuardError)?.field, .escrowContract) }
        }
    }

    func testAGuardForAnotherUSDCContractRefusesTheFundingTransfer() throws {
        let other = EscrowInvocationGuard(escrowContract: world.escrow, usdcContract: try StellarAddress(Sample.otherContract))
        XCTAssertThrowsError(try other.verify(createPhoneEntry, intent: world.createPhone())) {
            XCTAssertEqual(($0 as? InvocationGuardError)?.field, .contract)
        }
    }

    // MARK: Invalid intents never reach the entry

    func testRejectsAnInvalidIntent() throws {
        let account = try StellarAddress(Sample.otherAccount)
        XCTAssertThrowsError(try guardian.verify(createPhoneEntry, intent: .create(from: account, claimID: world.claimID, recipient: nil, amount: world.amount))) {
            XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract)
        }
        XCTAssertThrowsError(try guardian.verify(createPhoneEntry, intent: .create(from: world.sender, claimID: world.claimID, recipient: nil, amount: .zero))) {
            XCTAssertEqual($0 as? EscrowIntentError, .amountNotPositive)
        }
        XCTAssertThrowsError(try guardian.verify(claimEntry, intent: .accept(account: account, claimID: world.claimID))) {
            XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract)
        }
        XCTAssertThrowsError(try guardian.verify(declineEntry, intent: .decline(account: account, claimID: world.claimID))) {
            XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract)
        }
    }

    // MARK: Credentials (every intent)

    func testRejectsLegacyAndSourceAccountCredentials() throws {
        for (entry, intent) in cases() {
            var v1 = entry
            v1.credentials = .address(SorobanAddressCredentialsXDR(address: try world.sender.scAddress(), nonce: 1, signatureExpirationLedger: 0, signature: .void))
            rejects(v1, intent, .credentials, "addressV1")
            var source = entry
            source.credentials = .sourceAccount
            rejects(source, intent, .credentials, "sourceAccount")
        }
    }

    func testRejectsCredentialsForAnotherAccount() throws {
        for (entry, intent) in cases() {
            for wrong in wrongAddresses + [Sample.escrow, Sample.recipient, Sample.sender] {
                let wrongAddress = try StellarAddress(wrong)
                if wrongAddress == intent.account { continue }
                let edited = Entries.editingCredentials(entry) { $0.address = try! wrongAddress.scAddress() }
                rejects(edited, intent, .credentialsAddress, wrong)
            }
        }
    }

    func testRejectsAnIntentForAnotherAccount() throws {
        rejects(createPhoneEntry, .create(from: world.recipient, claimID: world.claimID, recipient: nil, amount: world.amount), .credentialsAddress)
        rejects(claimEntry, .accept(account: world.sender, claimID: world.claimID), .credentialsAddress)
        rejects(declineEntry, .decline(account: world.sender, claimID: world.claimID), .credentialsAddress)
    }

    // MARK: Root invocation (every intent)

    func testRejectsARootThatIsNotAContractCall() throws {
        let preimage = ContractIDPreimageXDR.fromAddress(
            ContractIDPreimageFromAddressXDR(address: try world.escrow.scAddress(), salt: WrappedData32(Data(count: 32))))
        let create = CreateContractArgsXDR(contractIDPreimage: preimage, executable: .wasm(WrappedData32(Data(count: 32))))
        for (entry, intent) in cases() {
            var edited = entry
            edited.rootInvocation.function = .createContractHostFn(create)
            rejects(edited, intent, .rootFunction)
        }
    }

    func testRejectsAWrongRootContract() throws {
        let wrong = [Sample.otherContract, world.usdc.string, world.network.accountFactory.string, world.network.webauthnVerifier.string,
                     Sample.sender, Sample.recipient, Sample.otherAccount, world.network.usdcIssuer.string]
        for (entry, intent) in cases() {
            for text in wrong {
                let edited = entry.editingRoot { $0.contractAddress = try! StellarAddress(text).scAddress() }
                rejects(edited, intent, .escrowContract, text)
            }
        }
    }

    func testRejectsAWrongRootFunction() throws {
        for (entry, intent) in cases() {
            let own = intent.functionName
            for name in ["create_claim", "accept", "decline", "refund", "get_claim", "transfer", "Claim", "claim ", " claim", "create_claim ", "claim\0", ""] where name != own {
                rejects(entry.editingRoot { $0.functionName = Data(name.utf8) }, intent, .function, name)
            }
            rejects(entry.editingRoot { $0.functionName = Data([0xff, 0xfe]) }, intent, .function, "non-UTF-8")
        }
    }

    func testRejectsAnEntryForAnotherOperationOfTheSameClaim() throws {
        rejects(claimEntry, world.decline(), .function)
        rejects(declineEntry, world.accept(), .function)
        rejects(createPhoneEntry, world.accept(), .credentialsAddress, "a create entry is signed by the sender, a claim by the recipient")
        rejects(claimEntry, world.createPhone(), .credentialsAddress)
    }

    func testRejectsAWrongArgumentCount() throws {
        for (entry, intent) in cases() {
            rejects(entry.editingRoot { $0.args = Array($0.args.prefix(3)) }, intent, .argumentCount, "3")
            rejects(entry.editingRoot { $0.args.append(.void) }, intent, .argumentCount, "5")
            rejects(entry.editingRoot { $0.args = [] }, intent, .argumentCount, "0")
            rejects(entry.editingRoot { $0.args = Array($0.args.dropFirst()) }, intent, .argumentCount, "dropped the first")
        }
    }

    // MARK: Claim id (every intent)

    func testRejectsAWrongClaimID() throws {
        for (entry, intent) in cases() {
            let slot = intent.claimIDSlot
            let wrongIDs: [(String, SCValXDR)] = [
                ("another id", .bytes(try ClaimID(hex: Sample.claim2).data)),
                ("one bit flipped", .bytes(Data(world.claimID.data.enumerated().map { $0.offset == 31 ? $0.element ^ 1 : $0.element }))),
                ("all zero", .bytes(Data(count: 32))),
                ("31 bytes", .bytes(world.claimID.data.dropLast())),
                ("33 bytes", .bytes(world.claimID.data + [0])),
                ("empty bytes", .bytes(Data())),
                ("a string", .string(Data(world.claimID.hex.utf8))),
                ("a symbol", .symbol("accept")),
                ("a u32", .u32(1)),
                ("void", .void),
                ("an address", try address(Sample.sender)),
            ]
            for (label, value) in wrongIDs {
                rejects(entry.editingRoot { $0.args[slot] = value }, intent, .claimID, label)
            }
        }
    }

    func testRejectsAnIntentForAnotherClaim() throws {
        let other = try ClaimID(hex: Sample.claim3)
        rejects(createPhoneEntry, .create(from: world.sender, claimID: other, recipient: nil, amount: world.amount), .claimID)
        rejects(claimEntry, .accept(account: world.recipient, claimID: other), .claimID)
        rejects(declineEntry, .decline(account: world.recipient, claimID: other), .claimID)
    }

    // MARK: create_claim arguments

    func testRejectsAWrongSenderArgument() throws {
        for (entry, intent) in [(createPhoneEntry!, world.createPhone()), (createKnownEntry!, world.createKnown())] {
            for wrong in wrongAddresses + [Sample.recipient, Sample.escrow, world.usdc.string] {
                rejects(entry.editingRoot { $0.args[0] = try! self.address(wrong) }, intent, .from, wrong)
            }
            rejects(entry.editingRoot { $0.args[0] = .symbol("me") }, intent, .from, "a symbol")
            rejects(entry.editingRoot { $0.args[0] = .void }, intent, .from, "void")
            rejects(entry.editingRoot { $0.args[0] = .bytes(self.world.sender.payload) }, intent, .from, "raw bytes")
        }
    }

    func testRejectsAWrongAmountInTheRootCall() throws {
        for (label, value) in amountVariants(of: Sample.amount) {
            rejects(createPhoneEntry.editingRoot { $0.args[3] = value }, world.createPhone(), .amount, label)
            rejects(createKnownEntry.editingRoot { $0.args[3] = value }, world.createKnown(), .amount, label)
        }
    }

    func testRejectsAnIntentForAnotherAmount() throws {
        for baseUnits: Int64 in [1, 24_999_999, 25_000_001, Int64.max] {
            let other = try USDCAmount(baseUnits: baseUnits)
            rejects(createPhoneEntry, .create(from: world.sender, claimID: world.claimID, recipient: nil, amount: other), .amount, "\(baseUnits)")
        }
    }

    // MARK: Recipient (create)

    func testRejectsAWrongRecipientAddress() throws {
        for wrong in wrongAddresses + [Sample.sender, Sample.escrow, world.usdc.string] {
            rejects(createKnownEntry.editingRoot { $0.args[2] = try! self.address(wrong) }, world.createKnown(), .recipient, wrong)
        }
    }

    func testRejectsARecipientWhereTheUserChoseNone() throws {
        // The relay turned "claimed by phone" into "claimed by this address".
        for text in [Sample.recipient, Sample.otherAccount, Sample.sender] {
            rejects(createPhoneEntry.editingRoot { $0.args[2] = try! self.address(text) }, world.createPhone(), .recipient, text)
        }
    }

    func testRejectsNoRecipientWhereTheUserChoseOne() throws {
        rejects(createKnownEntry.editingRoot { $0.args[2] = .void }, world.createKnown(), .recipient)
    }

    func testRejectsAMalformedRecipientArgument() throws {
        let junk: [(String, SCValXDR)] = [
            ("a string", .string(Data(Sample.recipient.utf8))), ("a symbol", .symbol("none")), ("a u32", .u32(0)), ("bool false", .bool(false)),
            ("empty vec", .vec([])), ("bytes", .bytes(world.recipient.payload)), ("a map", .map([])),
        ]
        for (label, value) in junk {
            rejects(createKnownEntry.editingRoot { $0.args[2] = value }, world.createKnown(), .recipient, label)
            rejects(createPhoneEntry.editingRoot { $0.args[2] = value }, world.createPhone(), .recipient, label)
        }
    }

    func testRejectsAnIntentWithTheOtherRecipientMode() throws {
        // The entry is the one the relay returned; the user chose differently.
        rejects(createPhoneEntry, world.createKnown(), .recipient, "the user chose a recipient, the entry has none")
        rejects(createKnownEntry, world.createPhone(), .recipient, "the user chose none, the entry has a recipient")
        let other = EscrowIntent.create(from: world.sender, claimID: world.claimID, recipient: try StellarAddress(Sample.otherAccount), amount: world.amount)
        rejects(createKnownEntry, other, .recipient, "the user chose somebody else")
    }

    // MARK: create_claim sub-invocations

    private func withSubs(_ subs: [SorobanAuthorizedInvocationXDR]) -> SorobanAuthorizationEntryXDR {
        var entry = createPhoneEntry!
        entry.rootInvocation.subInvocations = subs
        return entry
    }

    func testRejectsACreateWithoutTheFundingTransfer() throws {
        rejects(withSubs([]), world.createPhone(), .subInvocations)
    }

    func testRejectsExtraSubInvocations() throws {
        let transfer = try world.fundingTransfer()
        let approve = SorobanAuthorizedInvocationXDR(
            function: try world.call(world.usdc, "approve", [try world.address(world.sender), try world.address(world.escrow), world.i128(world.amount)]),
            subInvocations: [])
        let drain = SorobanAuthorizedInvocationXDR(
            function: try world.call(world.usdc, "transfer", [try world.address(world.sender), try address(Sample.otherAccount), world.i128(world.amount)]),
            subInvocations: [])
        let cases: [(String, [SorobanAuthorizedInvocationXDR])] = [
            ("the transfer twice", [transfer, transfer]),
            ("the transfer and an approve", [transfer, approve]),
            ("an approve and the transfer", [approve, transfer]),
            ("the transfer and a drain", [transfer, drain]),
            ("three", [transfer, transfer, transfer]),
        ]
        for (label, subs) in cases {
            rejects(withSubs(subs), world.createPhone(), .subInvocations, label)
        }
    }

    func testRejectsANestedSubInvocationUnderTheTransfer() throws {
        var nested = try world.fundingTransfer()
        nested.subInvocations = [try world.fundingTransfer()]
        rejects(withSubs([nested]), world.createPhone(), .subInvocations)
        var deep = try world.fundingTransfer()
        deep.subInvocations = [nested]
        rejects(withSubs([deep]), world.createPhone(), .subInvocations)
    }

    func testRejectsASubInvocationThatIsNotAContractCall() throws {
        let preimage = ContractIDPreimageXDR.fromAddress(
            ContractIDPreimageFromAddressXDR(address: try world.escrow.scAddress(), salt: WrappedData32(Data(count: 32))))
        let create = CreateContractArgsXDR(contractIDPreimage: preimage, executable: .wasm(WrappedData32(Data(count: 32))))
        rejects(withSubs([SorobanAuthorizedInvocationXDR(function: .createContractHostFn(create), subInvocations: [])]), world.createPhone(), .subInvocations)
    }

    func testRejectsAFundingTransferOnAnotherContract() throws {
        let wrong = [Sample.otherContract, world.escrow.string, world.network.accountFactory.string, Sample.sender, world.network.usdcIssuer.string]
        for text in wrong {
            rejects(createPhoneEntry.editingSub { $0.contractAddress = try! StellarAddress(text).scAddress() }, world.createPhone(), .contract, text)
        }
    }

    func testRejectsAFundingCallToAnotherFunction() throws {
        for name in ["transfer_from", "approve", "mint", "burn", "Transfer", "transfer ", "accept", "create_claim", ""] {
            rejects(createPhoneEntry.editingSub { $0.functionName = Data(name.utf8) }, world.createPhone(), .function, name)
        }
        rejects(createPhoneEntry.editingSub { $0.functionName = Data([0xff]) }, world.createPhone(), .function, "non-UTF-8")
    }

    func testRejectsAFundingTransferWithAWrongArgumentCount() throws {
        rejects(createPhoneEntry.editingSub { $0.args = Array($0.args.prefix(2)) }, world.createPhone(), .argumentCount)
        rejects(createPhoneEntry.editingSub { $0.args.append(.void) }, world.createPhone(), .argumentCount)
        rejects(createPhoneEntry.editingSub { $0.args = [] }, world.createPhone(), .argumentCount)
    }

    func testRejectsAFundingTransferFromSomeoneElse() throws {
        for text in wrongAddresses + [Sample.recipient, Sample.escrow] {
            rejects(createPhoneEntry.editingSub { $0.args[0] = try! self.address(text) }, world.createPhone(), .from, text)
        }
        rejects(createPhoneEntry.editingSub { $0.args[0] = .symbol("me") }, world.createPhone(), .from, "a symbol")
    }

    func testRejectsAFundingTransferToAnywhereButTheEscrow() throws {
        for text in wrongAddresses + [Sample.recipient, Sample.sender, world.usdc.string] {
            rejects(createPhoneEntry.editingSub { $0.args[1] = try! self.address(text) }, world.createPhone(), .to, text)
        }
        rejects(createPhoneEntry.editingSub { $0.args[1] = .string(Data(Sample.escrow.utf8)) }, world.createPhone(), .to, "text")
    }

    func testRejectsAFundingTransferOfAnotherAmount() throws {
        // The root call says 25 USDC, the transfer moves a different amount: money would move that the call does not account for.
        for (label, value) in amountVariants(of: Sample.amount) {
            rejects(createPhoneEntry.editingSub { $0.args[2] = value }, world.createPhone(), .amount, label)
        }
    }

    func testRejectsAFundingTransferByAnotherAccountEvenIfTheRootIsRight() throws {
        var entry = createPhoneEntry!
        entry.rootInvocation.subInvocations = [try world.fundingTransfer(from: world.recipient)]
        rejects(entry, world.createPhone(), .from)
    }

    // MARK: claim and decline arguments

    private func settleCases() -> [(String, SorobanAuthorizationEntryXDR, EscrowIntent)] {
        [("accept", claimEntry, world.accept()), ("decline", declineEntry, world.decline())]
    }

    func testRejectsAWrongRecipientArgumentInClaimAndDecline() throws {
        for (name, entry, intent) in settleCases() {
            for wrong in wrongAddresses + [Sample.sender, Sample.escrow] {
                rejects(entry.editingRoot { $0.args[1] = try! self.address(wrong) }, intent, .recipient, "\(name) \(wrong)")
            }
            rejects(entry.editingRoot { $0.args[1] = .string(Data(Sample.recipient.utf8)) }, intent, .recipient, "\(name) text")
            rejects(entry.editingRoot { $0.args[1] = .void }, intent, .recipient, "\(name) void")
        }
    }

    func testRejectsAnAttestationInAUserSignedCall() throws {
        let values: [(String, SCValXDR)] = [
            ("64 bytes", .bytes(Data(repeating: 7, count: 64))), ("empty bytes", .bytes(Data())), ("an address", try address(Sample.recipient)),
            ("a string", .string(Data("none".utf8))), ("a u32", .u32(0)), ("bool false", .bool(false)), ("a symbol", .symbol("none")),
        ]
        for (name, entry, intent) in settleCases() {
            for (label, value) in values {
                rejects(entry.editingRoot { $0.args[2] = value }, intent, .attestation, "\(name) \(label)")
            }
        }
    }

    func testRejectsAValidUntilOtherThanZero() throws {
        let values: [(String, SCValXDR, GuardedField)] = [
            ("1", .u64(1), .validUntil), ("u64 max", .u64(UInt64.max), .validUntil), ("a real timestamp", .u64(1_797_640_200), .validUntil),
            ("a u32", .u32(0), .validUntil), ("an i64", .i64(0), .validUntil), ("a u128", .u128(UInt128PartsXDR(hi: 0, lo: 0)), .validUntil),
            ("void", .void, .validUntil), ("a string", .string(Data("0".utf8)), .validUntil),
        ]
        for (name, entry, intent) in settleCases() {
            for (label, value, field) in values {
                rejects(entry.editingRoot { $0.args[3] = value }, intent, field, "\(name) \(label)")
            }
        }
    }

    func testRejectsAnySubInvocationOfClaimAndDecline() throws {
        let transfer = try world.fundingTransfer()
        let sameCall = SorobanAuthorizedInvocationXDR(function: claimEntry.rootInvocation.function, subInvocations: [])
        for (name, entry, intent) in settleCases() {
            for (label, subs) in [("the funding transfer", [transfer]), ("a repeat", [sameCall]), ("two", [transfer, transfer])] {
                var edited = entry
                edited.rootInvocation.subInvocations = subs
                rejects(edited, intent, .subInvocations, "\(name) \(label)")
            }
        }
    }

    // MARK: The error

    func testErrorsNameTheFieldAndWhatWasFound() throws {
        let edited = createPhoneEntry.editingRoot { $0.args[3] = .i128(Int128PartsXDR(hi: 0, lo: 99)) }
        XCTAssertThrowsError(try guardian.verify(edited, intent: world.createPhone())) { error in
            let text = String(describing: error)
            XCTAssertTrue(text.contains("amount"), text)
            XCTAssertTrue(text.contains("25000000"), text)
            XCTAssertTrue(text.contains("99"), text)
        }
        let wrongClaim = claimEntry.editingRoot { $0.args[0] = .bytes(Data(count: 32)) }
        XCTAssertThrowsError(try guardian.verify(wrongClaim, intent: world.accept())) { error in
            let text = String(describing: error)
            XCTAssertTrue(text.contains("claimID"), text)
            XCTAssertTrue(text.contains(Sample.claim1), text)
        }
    }

    func testEveryNewGuardedFieldIsReachable() throws {
        // Each field this guard added is named by at least one rejection above; this keeps the list honest.
        var seen = Set<GuardedField>()
        let probes: [(SorobanAuthorizationEntryXDR, EscrowIntent)] = [
            (createPhoneEntry.editingRoot { $0.contractAddress = try! self.world.usdc.scAddress() }, world.createPhone()),
            (createPhoneEntry.editingRoot { $0.args[1] = .void }, world.createPhone()),
            (createPhoneEntry.editingRoot { $0.args[2] = try! self.address(Sample.sender) }, world.createPhone()),
            (claimEntry.editingRoot { $0.args[2] = .u32(1) }, world.accept()),
            (claimEntry.editingRoot { $0.args[3] = .u64(5) }, world.accept()),
        ]
        for (entry, intent) in probes {
            do { try guardian.verify(entry, intent: intent) } catch let error as InvocationGuardError { seen.insert(error.field) }
        }
        XCTAssertEqual(seen, [.escrowContract, .claimID, .recipient, .attestation, .validUntil])
    }

    // MARK: Cases

    /// One correct entry and its intent for each of the four shapes.
    private func cases() -> [(SorobanAuthorizationEntryXDR, EscrowIntent)] {
        [(createPhoneEntry, world.createPhone()), (createKnownEntry, world.createKnown()), (claimEntry, world.accept()), (declineEntry, world.decline())]
    }
}

private extension EscrowIntent {
    /// The name of the contract function the intent calls.
    var functionName: String {
        switch self {
        case .create: EscrowInvocationGuard.createFunction
        case .accept: EscrowInvocationGuard.acceptFunction
        case .decline: EscrowInvocationGuard.declineFunction
        }
    }

    /// Where the claim id sits in the argument list.
    var claimIDSlot: Int {
        switch self {
        case .create: 1
        case .accept, .decline: 0
        }
    }
}
