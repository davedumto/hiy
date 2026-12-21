import CryptoKit
import HiyCore
import HiyOnboarding
import HiyPasskey
import HiyStellar
import XCTest
@testable import HiyMacUI

private func address(_ seed: String) -> StellarAddress {
    try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
}

private let hiyveID = String(repeating: "a1", count: 16)
private let billID = String(repeating: "b2", count: 16)
private let t0 = Date(timeIntervalSince1970: 1_797_000_000)
private func usdc(_ text: String) -> USDCAmount { try! USDCAmount(parsing: text) }

// MARK: - The honeycomb's shape

final class HoneycombLayoutTests: XCTestCase {
    func testRowsHoldEveryoneAndNoRowIsEmptyOrWiderThanFour() {
        for n in 1...12 {
            let rows = HoneycombLayout.rowCounts(n)
            XCTAssertEqual(rows.reduce(0, +), n, "\(n) people")
            XCTAssertTrue(rows.allSatisfy { $0 >= 1 && $0 <= 4 }, "\(n): \(rows)")
            XCTAssertLessThanOrEqual((rows.max() ?? 0) - (rows.min() ?? 0), 1, "\(n): rows are as even as they can be")
        }
    }

    func testTheThreeSizesTheBriefNames() {
        XCTAssertEqual(HoneycombLayout.rowCounts(2), [2])
        XCTAssertEqual(HoneycombLayout.rowCounts(5), [3, 2])
        XCTAssertEqual(HoneycombLayout.rowCounts(12), [4, 4, 4])
    }

    func testNobodyAndOneAreHandled() {
        XCTAssertEqual(HoneycombLayout.rowCounts(0), [])
        XCTAssertEqual(HoneycombLayout.centers(count: 0, cell: 50).count, 0)
        XCTAssertEqual(HoneycombLayout.rowCounts(1), [1])
        let one = HoneycombLayout.centers(count: 1, cell: 50)
        XCTAssertEqual(one.count, 1)
        XCTAssertEqual(one[0].x, 0, accuracy: 1e-9)
    }

    func testCellsAreCenteredAndNeverOverlapAndNeighboursTouch() {
        for n in [2, 5, 12] {
            let cell = 50.0
            let c = HoneycombLayout.centers(count: n, cell: cell)
            XCTAssertEqual(c.count, n)
            XCTAssertEqual((c.map(\.x).min()! + c.map(\.x).max()!) / 2, 0, accuracy: 1e-9, "\(n) centred across")
            XCTAssertEqual((c.map(\.y).min()! + c.map(\.y).max()!) / 2, 0, accuracy: 1e-9, "\(n) centred down")
            var nearest = Double.infinity
            for i in 0..<n { for j in (i + 1)..<max(n, i + 1) {
                let d = ((c[i].x - c[j].x) * (c[i].x - c[j].x) + (c[i].y - c[j].y) * (c[i].y - c[j].y)).squareRoot()
                XCTAssertGreaterThanOrEqual(d, cell - 1e-6, "\(n): cells \(i) and \(j) overlap")
                nearest = min(nearest, d)
            } }
            if n > 1 { XCTAssertEqual(nearest, cell, accuracy: 1e-6, "\(n): neighbours touch like a honeycomb") }
        }
    }

    func testRowsSitInTheGapsOfTheRowAbove() {
        let c = HoneycombLayout.centers(count: 5, cell: 40)
        // [3, 2]: the two cells of the lower row sit between the three above.
        XCTAssertEqual(c[3].x, (c[0].x + c[1].x) / 2, accuracy: 1e-9)
        XCTAssertEqual(c[4].x, (c[1].x + c[2].x) / 2, accuracy: 1e-9)
    }
}

// MARK: - Dividing a bill

final class BillMathTests: XCTestCase {
    private func sum(_ parts: [(address: StellarAddress, amount: USDCAmount)]) -> Int64 { parts.reduce(0) { $0 + $1.amount.baseUnits } }

    func testSharesAlwaysAddUpToTheTotal() {
        let people = (0..<7).map { address("p\($0)") }
        for total in ["100", "48", "0.0000007", "0.0000010", "1234.5678901"] {
            let parts = Bill.divide(usdc(total), among: people)
            XCTAssertEqual(sum(parts), usdc(total).baseUnits, total)
            XCTAssertLessThanOrEqual(parts.map(\.amount.baseUnits).max()! - parts.map(\.amount.baseUnits).min()!, 1, "never more than one base unit apart")
        }
    }

    func testTheRemainderGoesToTheFirstAddressesInSortedOrder() {
        let people = [address("c"), address("a"), address("b")]
        let sorted = people.sorted { $0.string < $1.string }
        let parts = Bill.divide(try! USDCAmount(baseUnits: 10), among: people)
        XCTAssertEqual(parts.map(\.address), sorted)
        XCTAssertEqual(parts.map(\.amount.baseUnits), [4, 3, 3])
    }

    func testSomeoneListedTwiceIsOnePerson() {
        let a = address("a")
        XCTAssertEqual(Bill.divide(usdc("10"), among: [a, a]).count, 1)
    }

    func testNobodyMeansNoShares() {
        XCTAssertTrue(Bill.divide(usdc("10"), among: []).isEmpty)
    }

    func testAnEvenTotalIsDividedExactly() {
        let parts = Bill.divide(usdc("120"), among: [address("a"), address("b"), address("c"), address("d")])
        XCTAssertEqual(Set(parts.map(\.amount.baseUnits)), [300_000_000])
    }
}

// MARK: - What the relay sends

final class HiyveWireTests: XCTestCase {
    private let me = address("me"), tobi = address("tobi")

    private func billJSON(id: String = billID, owner: String = hiyveID, paidBy: String? = nil, state: String = "open", hash: String? = nil) -> String {
        let paid = paidBy != nil
        return #"{"id":"\#(id)","hiyveId":"\#(owner)","creator":"\#(me.string)","title":"Dinner","total":"1000000000","state":"\#(state)","createdAt":1797000000,"settledAt":null,"shares":[{"address":"\#(me.string)","amount":"500000000","state":"paid","paidTxHash":null},{"address":"\#(tobi.string)","amount":"500000000","state":"\#(paid ? "paid" : "unpaid")","paidTxHash":\#(hash.map { "\"\($0)\"" } ?? "null")}]}"#
    }

    func testABillDecodesWithItsSharesAndStates() throws {
        let bill = Bill(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON().utf8)))
        XCTAssertEqual(bill.id, billID)
        XCTAssertEqual(bill.total, usdc("100"))
        XCTAssertEqual(bill.shares.map(\.isPaid), [true, false])
        XCTAssertEqual(bill.collected, usdc("50"))
        XCTAssertEqual(bill.paidCount, 1)
        XCTAssertFalse(bill.isSettled)
    }

    func testOnlyAnUnpaidShareOfSomeoneElsesOpenBillIsOwed() throws {
        let bill = Bill(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON().utf8)))
        XCTAssertNil(bill.owed(by: me), "the one who paid the bill owes nobody")
        XCTAssertEqual(bill.owed(by: tobi)?.amount, usdc("50"))
        XCTAssertNil(bill.owed(by: address("stranger")), "someone with no share owes nothing")
        let paid = Bill(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON(paidBy: "tobi", hash: String(repeating: "e", count: 64)).utf8)))
        XCTAssertNil(paid.owed(by: tobi), "a paid share is not owed again")
        XCTAssertEqual(paid.shares.last?.paidTxHash, String(repeating: "e", count: 64))
    }

    func testASettledBillOwesNothing() throws {
        let settled = Bill(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON(state: "settled").utf8)))
        XCTAssertTrue(settled.isSettled)
        XCTAssertNil(settled.owed(by: tobi))
    }

    func testAnIdThatIsNotAnIdOrAnAddressThatIsNotAnAddressIsRefused() {
        XCTAssertThrowsError(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON(id: "nope").utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON(owner: "../x").utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON().replacingOccurrences(of: tobi.string, with: "GNOTACONTRACT").utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(BillRecord.self, from: Data(billJSON(hash: "zz").utf8)), "a transaction hash must be 64 hex characters")
    }

    func testAHiyveDecodesWithItsMembers() throws {
        let json = #"{"id":"\#(hiyveID)","name":"Flat 4B","creator":"\#(me.string)","createdAt":1797000000,"members":[{"address":"\#(me.string)","joinedAt":1797000000},{"address":"\#(tobi.string)","joinedAt":1797000000}]}"#
        let hiyve = Hiyve(try JSONDecoder().decode(HiyveRecord.self, from: Data(json.utf8)))
        XCTAssertEqual(hiyve.name, "Flat 4B")
        XCTAssertEqual(hiyve.members, [me, tobi])
        XCTAssertEqual(hiyve.conversationID, "hiyve-\(hiyveID)")
    }
}

// MARK: - The relay client

final class RelayHiyvesTests: XCTestCase {
    private let me = address("me"), tobi = address("tobi")
    private let token = String(repeating: "cd", count: 32)

    private func rig(_ replies: [String: [ScriptedTransport.Reply]]) async throws -> (RelayHiyves, ScriptedTransport, Locked<Int>) {
        var all = replies
        all["POST /v1/session"] = [.init(body: Data(#"{"token":"\#(token)","expiresAt":1900000000}"#.utf8))]
        let transport = ScriptedTransport(all)
        let relay = RelayClient(baseURL: URL(string: "https://relay.example")!, network: try NetworkConfig.bundledTestnet(), transport: transport)
        let key = P256.Signing.PrivateKey()
        let passkey = try SoftwarePasskeySigner(privateKey: key, credentialID: Data([1]), rpID: "rp.hiy.invalid", origin: "https://rp.hiy.invalid")
        let signs = Locked(0)
        let me = me
        let keeper = SessionKeeper(relay: relay, makeSigner: {
            signs.withLock { $0 += 1 }
            return RequestSigner(address: me, credentialID: Data([1]), publicKey65: key.publicKey.x963Representation, passkey: passkey, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        }, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        return (RelayHiyves(relay: relay, sessions: keeper), transport, signs)
    }

    private func body(_ transport: ScriptedTransport, _ route: String) async throws -> [String: Any] {
        let request = await transport.requests.last { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" == route }
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: try XCTUnwrap(request?.httpBody)) as? [String: Any])
    }

    private var hiyveJSON: String { #"{"id":"\#(hiyveID)","name":"Flat 4B","creator":"\#(me.string)","createdAt":1,"members":[{"address":"\#(me.string)","joinedAt":1},{"address":"\#(tobi.string)","joinedAt":1}]}"# }

    func testStartingAHiyveSendsTheOthersAndOneKeyUnderOneSession() async throws {
        let (hiyves, transport, signs) = try await rig(["POST /v1/hiyves": [.init(body: Data(hiyveJSON.utf8))]])
        let made = try await hiyves.create(name: "Flat 4B", members: [tobi], idempotencyKey: "k-1")
        XCTAssertEqual(made.members.count, 2)
        let sent = try await body(transport, "POST /v1/hiyves")
        XCTAssertEqual(sent["members"] as? [String], [tobi.string])
        XCTAssertEqual(sent["idempotencyKey"] as? String, "k-1")
        XCTAssertEqual(sent["name"] as? String, "Flat 4B")
        XCTAssertEqual(signs.withLock { $0 }, 1)
        let request = await transport.requests.last
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
    }

    func testABillSendsTheTotalInBaseUnitsAndWhoOwes() async throws {
        let json = #"{"id":"\#(billID)","hiyveId":"\#(hiyveID)","creator":"\#(me.string)","title":"Dinner","total":"1000000000","state":"open","createdAt":1,"settledAt":null,"shares":[]}"#
        let (hiyves, transport, _) = try await rig(["POST /v1/hiyves/\(hiyveID)/bills": [.init(body: Data(json.utf8))]])
        _ = try await hiyves.createBill(in: hiyveID, title: "Dinner", total: usdc("100"), owing: [tobi], includeMe: false, idempotencyKey: "k-2")
        let sent = try await body(transport, "POST /v1/hiyves/\(hiyveID)/bills")
        XCTAssertEqual(sent["total"] as? String, "1000000000")
        XCTAssertEqual(sent["owing"] as? [String], [tobi.string])
        XCTAssertEqual(sent["includeMe"] as? Bool, false)
    }

    func testAnIdThatIsNotAnIdNeverReachesTheUrl() async throws {
        let (hiyves, transport, _) = try await rig([:])
        do { _ = try await hiyves.bills(of: "../session"); XCTFail("sent") } catch {}
        let paths = await transport.paths()
        XCTAssertFalse(paths.contains { $0.contains("session") && $0.hasPrefix("GET") })
    }

    func testFailuresAreSaidInTheWordsOfTheScreen() {
        XCTAssertEqual(RelayHiyves.failure(for: RelayError.transport("offline")).message, Copy.text("error.offline"))
        XCTAssertEqual(RelayHiyves.failure(for: RelayError.server(status: 404, code: "not_found", message: "", cause: nil)).message, Copy.text("error.hiyve.notFound"))
        XCTAssertEqual(RelayHiyves.failure(for: RelayError.server(status: 429, code: "rate_limited", message: "", cause: nil)).message, Copy.text("error.hiyve.tooMany"))
        XCTAssertEqual(RelayHiyves.failure(for: RelayError.server(status: 500, code: "internal", message: "", cause: nil)).message, Copy.text("error.hiyve.failed"))
        XCTAssertTrue(RelayHiyves.failure(for: CancellationError()).cancelled)
    }

    func testPayingAShareCarriesTheBillIdOnThePrepareRequest() async throws {
        let reply = #"{"preparedId":"\#(String(repeating: "ab", count: 16))","authEntryXdr":"AAAA","expiresAtLedger":1,"fromAddress":"x"}"#
        let transport = ScriptedTransport(["POST /v1/hiys/prepare": [.init(body: Data(reply.utf8))]])
        let relay = RelayClient(baseURL: URL(string: "https://relay.example")!, network: try NetworkConfig.bundledTestnet(), transport: transport)
        let intent = try TransferIntent(from: me, to: tobi, amount: usdc("50"))
        _ = try? await relay.prepareHiy(intent: intent, reason: "Dinner", billID: billID, idempotencyKey: "k-3")
        let sent = try await body(transport, "POST /v1/hiys/prepare")
        XCTAssertEqual(sent["billId"] as? String, billID)
        XCTAssertEqual(sent["amount"] as? String, "500000000")
    }
}

// MARK: - The app model

private actor FakeHiyves: HiyvesRepository {
    var list: [Hiyve] = []
    var bills: [String: [Bill]] = [:]
    private(set) var created: [(name: String, members: [StellarAddress], key: String)] = []
    private(set) var billsMade: [(hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, key: String)] = []
    private(set) var reads = 0
    private var failure: HiyveFailure?

    func set(_ list: [Hiyve], bills: [String: [Bill]]) { self.list = list; self.bills = bills }
    func failNext(_ failure: HiyveFailure?) { self.failure = failure }

    func hiyves() async throws -> [Hiyve] { reads += 1; return list }
    func bills(of hiyveID: String) async throws -> [Bill] { bills[hiyveID] ?? [] }

    func create(name: String, members: [StellarAddress], idempotencyKey: String) async throws(HiyveFailure) -> Hiyve {
        created.append((name, members, idempotencyKey))
        if let failure { self.failure = nil; throw failure }
        let made = Hiyve(id: hiyveID, name: name, creator: address("me"), members: [address("me")] + members, createdAt: t0)
        list.insert(made, at: 0)
        return made
    }

    func createBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String) async throws(HiyveFailure) -> Bill {
        billsMade.append((hiyveID, title, total, owing, includeMe, idempotencyKey))
        if let failure { self.failure = nil; throw failure }
        let me = address("me")
        let payers = (owing ?? []) + (includeMe ? [me] : [])
        let shares = Bill.divide(total, among: payers).map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.address == me) }
        let bill = Bill(id: billID, hiyveID: hiyveID, creator: me, title: title, total: total, isSettled: false, createdAt: t0, shares: shares)
        bills[hiyveID, default: []].insert(bill, at: 0)
        return bill
    }
}

private actor RecordingSender: SendService {
    private(set) var sent: [OutgoingHiy] = []
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        sent.append(hiy)
        return SendReceipt(txHash: String(repeating: "d", count: 64), confirmed: true)
    }
}

private struct FlatBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { usdc("100") }
}

@MainActor
final class HiyvesModelTests: XCTestCase {
    private let me = address("me"), tobi = address("tobi"), ama = address("ama"), zed = address("zed")

    private struct Rig {
        let model: AppModel
        let hiyves: FakeHiyves
        let sender: RecordingSender
    }

    private func rig(faces: [Face] = [], repository: (any HiyvesRepository)? = nil) async throws -> Rig {
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let descriptor = try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(name: "Kemi"),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let hiyves = FakeHiyves()
        let sender = RecordingSender()
        let model = AppModel(machine: machine, services: MacServices(
            balance: FlatBalance(), makeSendService: { _ in sender }, makeHiyves: { _ in repository ?? hiyves }, faces: MemoryFaces(faces),
            now: { t0 }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        model.skipTagStep()
        return Rig(model: model, hiyves: hiyves, sender: sender)
    }

    private var faces: [Face] {
        [Face(id: "tobi", name: "Tobi", tintKey: "Tobi", address: tobi.string), Face(id: "ama", name: "Ama", tintKey: "Ama", address: ama.string),
         Face(id: "phone", name: "Dayo", tintKey: "Cash", phone: "+2348012345678")]
    }

    private func hiyve(_ members: [StellarAddress]? = nil) -> Hiyve { Hiyve(id: hiyveID, name: "Flat 4B", creator: me, members: members ?? [me, tobi, ama], createdAt: t0) }

    private func bill(paid: Set<StellarAddress> = [], settled: Bool = false, total: String = "90") -> Bill {
        let shares = Bill.divide(usdc(total), among: [me, tobi, ama]).map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.address == me || paid.contains($0.address)) }
        return Bill(id: billID, hiyveID: hiyveID, creator: me, title: "Dinner", total: usdc(total), isSettled: settled, createdAt: t0, shares: shares)
    }

    private func cards(_ model: AppModel) -> [BillCard] { model.threads.values.flatMap { $0 }.compactMap { if case .bill(let c) = $0 { c } else { nil } } }
    private func headers(_ model: AppModel) -> [HiyveCard] { model.threads.values.flatMap { $0 }.compactMap { if case .hiyve(let c) = $0 { c } else { nil } } }

    // MARK: Showing hiyves

    func testAHiyveBecomesAConversationWithItsPeopleAtTheTop() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [:], now: t0)
        let conversation = try XCTUnwrap(r.model.hiyConversations.first { $0.id == "hiyve-\(hiyveID)" })
        XCTAssertEqual(conversation.kind, .hiyve)
        XCTAssertEqual(conversation.title, "Flat 4B")
        XCTAssertNil(conversation.person)
        let header = try XCTUnwrap(headers(r.model).first)
        XCTAssertEqual(header.members.map(\.name), ["Kemi", "Tobi", "Ama"], "named the way this Mac knows them")
        XCTAssertEqual(header.members.filter(\.isMe).count, 1)
        if case .hiyve = r.model.threads["hiyve-\(hiyveID)"]?.first {} else { XCTFail("the people come first") }
    }

    /// The words for a hiy that paid a share name the hiyve and the bill ("You hiy'd Flat 4B for Dinner"), never the person who made it.
    func testAHiyThatPaidAShareSaysWhatItWasFor() async throws {
        let r = try await rig(faces: faces)
        let tx = String(repeating: "ab", count: 32)
        let shares = Bill.divide(usdc("90"), among: [me, tobi, ama]).map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.address == me || $0.address == tobi, paidTxHash: $0.address == tobi ? tx : nil) }
        let paid = Bill(id: billID, hiyveID: hiyveID, creator: me, title: "Dinner", total: usdc("90"), isSettled: false, createdAt: t0, shares: shares)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [paid]], now: t0)
        let payment = try XCTUnwrap(r.model.billPayment(forTx: tx))
        XCTAssertEqual(payment.hiyve, "Flat 4B")
        XCTAssertEqual(payment.title, "Dinner")
        XCTAssertEqual(AppModel.billPaymentText(sent: true, counterpart: "Kemi", payment: payment), "You hiy'd Flat 4B for Dinner")
        XCTAssertEqual(AppModel.billPaymentText(sent: false, counterpart: "Tobi", payment: payment), "Tobi hiy'd you for Dinner")
        XCTAssertNil(r.model.billPayment(forTx: String(repeating: "cd", count: 32)), "an ordinary hiy is not a bill payment")
        XCTAssertNil(r.model.billPayment(forTx: nil))
        XCTAssertNil(r.model.billPayment(forTx: ""))
    }

    func testEveryHiyveHasAColourTheDesignKnowsWhateverItIsCalled() async throws {
        for name in ["Tobi and me", "🍯", "", String(repeating: "x", count: 40)] {
            let h = Hiyve(id: String(repeating: "7f", count: 16), name: name, creator: me, members: [me, tobi], createdAt: t0)
            XCTAssertNoThrow(try DesignTokens.bundled().avatarTint(h.tintKey), name)
        }
        let r = try await rig()
        r.model.applyHiyves([Hiyve(id: hiyveID, name: "Tobi and me", creator: me, members: [me, tobi], createdAt: t0)], bills: [:], now: t0)
        XCTAssertTrue(Hiyve.tintKeys.contains(r.model.hiyConversations.first?.tintKey ?? ""))
    }

    func testAPersonThisMacDoesNotKnowIsShownAsTheStartOfTheirAccountNotAFullAddress() async throws {
        let r = try await rig()
        r.model.applyHiyves([hiyve([me, zed])], bills: [:], now: t0)
        let name = try XCTUnwrap(headers(r.model).first?.members.last?.name)
        XCTAssertTrue(name.contains("…"), name)
        XCTAssertFalse(name.contains(zed.string))
    }

    func testABillIsOneCardThatUpdatesInPlace() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill()]], now: t0)
        XCTAssertEqual(cards(r.model).count, 1)
        XCTAssertEqual(cards(r.model).first?.id, "bill-\(billID)")
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill(paid: [tobi])]], now: t0)
        XCTAssertEqual(cards(r.model).count, 1, "the same bill updates its card")
        XCTAssertEqual(cards(r.model).first?.bill.paidCount, 2)
        XCTAssertEqual(headers(r.model).count, 1)
    }

    func testTheBillCardKnowsWhatThisWalletCanDo() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill()]], now: t0)
        let card = try XCTUnwrap(cards(r.model).first)
        XCTAssertTrue(card.iPaidTheBill)
        XCTAssertNil(card.myOwedShare, "the one who paid owes nothing")
    }

    func testTheHiyveListsBeginWithTheNewestAndShowInTheConversationList() async throws {
        let r = try await rig()
        let older = Hiyve(id: String(repeating: "c3", count: 16), name: "Old", creator: me, members: [me, tobi], createdAt: t0.addingTimeInterval(-100))
        r.model.applyHiyves([older, hiyve()], bills: [:], now: t0)
        XCTAssertEqual(r.model.hiyves.map(\.name), ["Flat 4B", "Old"])
        XCTAssertTrue(r.model.showsConversations)
    }

    func testTheRelaysListIsReadAndShown() async throws {
        let r = try await rig(faces: faces)
        await r.hiyves.set([hiyve()], bills: [hiyveID: [bill()]])
        r.model.refreshHiyves()
        await r.model.waitForHiyves()
        XCTAssertEqual(cards(r.model).count, 1)
        XCTAssertEqual(r.model.hiyve(withID: hiyveID)?.name, "Flat 4B")
    }

    func testAFailedReadLeavesWhatWasShown() async throws {
        let r = try await rig(faces: faces, repository: FailingHiyves())
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill()]], now: t0)
        r.model.refreshHiyves()
        await r.model.waitForHiyves()
        XCTAssertEqual(cards(r.model).count, 1)
        XCTAssertEqual(r.model.hiyves.count, 1)
    }

    // MARK: Settling is noticed once

    func testABillThatSettlesWhileTheAppIsOpenIsNewsOnceAndMovesTheBalance() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill(paid: [tobi])]], now: t0)
        XCTAssertNil(r.model.justSettledBillID)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill(paid: [tobi, ama], settled: true)]], now: t0)
        XCTAssertEqual(r.model.justSettledBillID, billID)
        XCTAssertEqual(cards(r.model).first?.bill.isSettled, true)
    }

    func testABillAlreadySettledWhenFirstSeenIsNotNews() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill(paid: [tobi, ama], settled: true)]], now: t0)
        XCTAssertNil(r.model.justSettledBillID)
    }

    // MARK: Paying a share

    func testPayingMyShareLocksTheAmountNamesTheBillAndCarriesItsId() async throws {
        let r = try await rig(faces: faces)
        // Tobi paid this bill; this wallet owes a share of it.
        let owed = Bill(id: billID, hiyveID: hiyveID, creator: tobi, title: "Dinner", total: usdc("90"), isSettled: false, createdAt: t0,
                        shares: Bill.divide(usdc("90"), among: [me, tobi, ama]).map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.address == tobi) })
        r.model.applyHiyves([Hiyve(id: hiyveID, name: "Flat 4B", creator: tobi, members: [me, tobi, ama], createdAt: t0)], bills: [hiyveID: [owed]], now: t0)
        let card = try XCTUnwrap(cards(r.model).first)
        XCTAssertEqual(card.myOwedShare?.amount, usdc("30"))
        r.model.payShare(billID: billID)
        let flow = try XCTUnwrap(r.model.send)
        XCTAssertEqual(flow.payingBill, ShareToPay(billID: billID, title: "Dinner", amount: usdc("30")))
        XCTAssertEqual(flow.amountDisplay, "$30.00")
        XCTAssertEqual(flow.reason, "Dinner")
        XCTAssertTrue(flow.hasFixedAmount)
        flow.entry.press(.digit(9))
        XCTAssertEqual(flow.amount, usdc("30"), "typing cannot change what a share is")
        flow.submit(); await flow.waitUntilSettled()
        let sent = await r.sender.sent
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.billID, billID)
        XCTAssertEqual(sent.first?.amount, usdc("30"))
        XCTAssertEqual(sent.first?.route, .hiyAccount(tobi), "the hiy goes to whoever paid the bill")
    }

    func testPayingReadsTheHiyvesAgainSoTheCellTurnsHoney() async throws {
        let r = try await rig(faces: faces)
        let owed = Bill(id: billID, hiyveID: hiyveID, creator: tobi, title: "Dinner", total: usdc("90"), isSettled: false, createdAt: t0,
                        shares: Bill.divide(usdc("90"), among: [me, tobi, ama]).map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.address == tobi) })
        let space = Hiyve(id: hiyveID, name: "Flat 4B", creator: tobi, members: [me, tobi, ama], createdAt: t0)
        r.model.applyHiyves([space], bills: [hiyveID: [owed]], now: t0)
        r.model.payShare(billID: billID)
        let flow = try XCTUnwrap(r.model.send)
        let paid = Bill(id: billID, hiyveID: hiyveID, creator: tobi, title: "Dinner", total: usdc("90"), isSettled: false, createdAt: t0,
                        shares: owed.shares.map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.isPaid || $0.address == r.model.address) })
        await r.hiyves.set([space], bills: [hiyveID: [paid]])
        flow.submit(); await flow.waitUntilSettled()
        await r.model.waitForHiyves()
        XCTAssertNil(cards(r.model).first?.myOwedShare, "nothing left to pay")
        XCTAssertEqual(cards(r.model).first?.bill.paidCount, 2)
    }

    func testTheOneWhoPaidTheBillAndSomeoneWithNoShareCannotPayIt() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [hiyveID: [bill()]], now: t0)
        r.model.payShare(billID: billID)
        XCTAssertNil(r.model.send, "the creator owes nobody")
        r.model.payShare(billID: String(repeating: "ee", count: 16))
        XCTAssertNil(r.model.send, "an unknown bill")
    }

    func testAPaidShareCannotBePaidAgain() async throws {
        let r = try await rig(faces: faces)
        let paid = Bill(id: billID, hiyveID: hiyveID, creator: tobi, title: "Dinner", total: usdc("90"), isSettled: false, createdAt: t0,
                        shares: Bill.divide(usdc("90"), among: [me, tobi, ama]).map { BillShare(address: $0.address, amount: $0.amount, isPaid: true) })
        r.model.applyHiyves([Hiyve(id: hiyveID, name: "x", creator: tobi, members: [me, tobi, ama], createdAt: t0)], bills: [hiyveID: [paid]], now: t0)
        r.model.payShare(billID: billID)
        XCTAssertNil(r.model.send)
    }

    // MARK: Hiy and Ask inside a hiyve

    func testTheMemberListIsTheHiyvesOwnPeopleWithoutMe() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve([me, tobi, ama, zed])], bills: [:], now: t0)
        let people = r.model.otherMembers(of: hiyveID)
        XCTAssertEqual(people.count, 3)
        XCTAssertFalse(people.contains { $0.address == me })
        XCTAssertEqual(people.map(\.name).prefix(2), ["Tobi", "Ama"])
        XCTAssertTrue(people.allSatisfy { $0.isOnHiy && $0.route == .hiyAccount($0.address!) })
        XCTAssertTrue(r.model.otherMembers(of: "no-such-hiyve").isEmpty)
    }

    func testChoosingAMemberOpensTheAmountSheetForThemInTheRightMode() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [:], now: t0)
        r.model.select(try XCTUnwrap(r.model.hiyConversations.first))
        XCTAssertEqual(r.model.selectedHiyve?.id, hiyveID)
        r.model.push(.hiyveMember(hiyveID, asking: false))
        r.model.chooseMember(try XCTUnwrap(r.model.otherMembers(of: hiyveID).first), asking: false)
        XCTAssertEqual(r.model.send?.recipient.address, tobi)
        XCTAssertEqual(r.model.send?.mode, .hiy)
        XCTAssertEqual(r.model.path, [.send], "the picker is gone, the sheet is there")
        r.model.finishSend()
        r.model.push(.hiyveMember(hiyveID, asking: true))
        r.model.chooseMember(try XCTUnwrap(r.model.otherMembers(of: hiyveID).last), asking: true)
        XCTAssertEqual(r.model.send?.recipient.address, ama)
        XCTAssertEqual(r.model.send?.mode, .ask)
    }

    // MARK: Starting a hiyve

    func testAHiyveNeedsSomeoneOnHiyAndHoldsAtMostTwelve() async throws {
        let r = try await rig()
        XCTAssertEqual(r.model.problem(forHiyveWith: []), .needsSomeone)
        XCTAssertEqual(r.model.problem(forHiyveWith: [Person(id: "p", name: "Dayo", tintKey: "Cash", address: nil, phone: "+2348012345678")]), .needsSomeone, "a phone number has no account to be in a hiyve")
        let eleven = (0..<11).map { Person(id: "p\($0)", name: "P\($0)", tintKey: "Cash", address: address("p\($0)"), isOnHiy: true) }
        XCTAssertNil(r.model.problem(forHiyveWith: eleven), "eleven others and you is twelve")
        XCTAssertEqual(r.model.problem(forHiyveWith: eleven + [Person(id: "x", name: "X", tintKey: "Cash", address: address("x"), isOnHiy: true)]), .tooManyPeople)
    }

    func testOnlyPeopleOnHiyCanBePickedForAHiyve() async throws {
        let r = try await rig(faces: faces)
        XCTAssertEqual(r.model.hiyveCandidates.map(\.name), ["Tobi", "Ama"], "Dayo has only a phone number")
    }

    func testStartingAHiyveSendsTheOthersOpensItAndRemembersThem() async throws {
        let r = try await rig(faces: faces)
        r.model.push(.newHiyve)
        let others = r.model.hiyveCandidates
        r.model.startHiyve(name: "  Flat 4B  ", with: others)
        XCTAssertEqual(r.model.hiyveAction, .working)
        await r.model.waitForHiyves()
        let created = await r.hiyves.created
        XCTAssertEqual(created.count, 1)
        XCTAssertEqual(created.first?.name, "Flat 4B")
        XCTAssertEqual(Set(created.first?.members ?? []), [tobi, ama])
        XCTAssertEqual(r.model.hiyveAction, .idle)
        XCTAssertEqual(r.model.selectedConversationID, "hiyve-\(hiyveID)")
        XCTAssertTrue(r.model.path.isEmpty)
        XCTAssertEqual(headers(r.model).count, 1)
    }

    func testANamelessHiyveGetsAName() async throws {
        let r = try await rig(faces: faces)
        r.model.startHiyve(name: "   ", with: r.model.hiyveCandidates)
        await r.model.waitForHiyves()
        let created = await r.hiyves.created
        XCTAssertEqual(created.first?.name, Copy.text("hiyve.start.defaultName"))
    }

    func testAHiyveThatCouldNotBeMadeSaysSoAndStaysOnTheScreen() async throws {
        let r = try await rig(faces: faces)
        r.model.push(.newHiyve)
        await r.hiyves.failNext(HiyveFailure(message: "That didn't go through. Try again."))
        r.model.startHiyve(name: "x", with: r.model.hiyveCandidates)
        await r.model.waitForHiyves()
        XCTAssertEqual(r.model.hiyveAction, .failed("That didn't go through. Try again."))
        XCTAssertEqual(r.model.path, [.newHiyve])
        XCTAssertTrue(headers(r.model).isEmpty)
        r.model.clearHiyveAction()
        XCTAssertEqual(r.model.hiyveAction, .idle)
    }

    func testACancelledTouchIDIsNotAnError() async throws {
        let r = try await rig(faces: faces)
        await r.hiyves.failNext(HiyveFailure(message: "Cancelled", cancelled: true))
        r.model.startHiyve(name: "x", with: r.model.hiyveCandidates)
        await r.model.waitForHiyves()
        XCTAssertEqual(r.model.hiyveAction, .idle)
    }

    func testNothingIsSentForAHiyveWithNobodyIn() async throws {
        let r = try await rig(faces: faces)
        r.model.startHiyve(name: "x", with: [])
        await r.model.waitForHiyves()
        let created = await r.hiyves.created
        XCTAssertTrue(created.isEmpty)
        XCTAssertEqual(r.model.hiyveAction, .idle)
    }

    // MARK: Sharing a bill

    func testWhatMakesABillValid() async throws {
        let r = try await rig()
        XCTAssertEqual(r.model.problem(forBill: nil, title: "x", people: 2), .noAmount)
        XCTAssertEqual(r.model.problem(forBill: .zero, title: "x", people: 2), .noAmount)
        XCTAssertEqual(r.model.problem(forBill: usdc("10"), title: "  ", people: 2), .noTitle)
        XCTAssertEqual(r.model.problem(forBill: usdc("10"), title: "x", people: 0), .needsSomeone)
        XCTAssertEqual(r.model.problem(forBill: try USDCAmount(baseUnits: 2), title: "x", people: 3), .amountTooSmall, "every share needs at least one base unit")
        XCTAssertNil(r.model.problem(forBill: try USDCAmount(baseUnits: 3), title: "x", people: 3))
    }

    func testSharingABillSendsTheTotalAndWhoOwesAndShowsTheCard() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [:], now: t0)
        r.model.push(.shareBill(hiyveID))
        r.model.shareBill(in: hiyveID, title: " Dinner ", total: usdc("90"), owing: [tobi, ama], includeMe: true)
        XCTAssertEqual(r.model.hiyveAction, .working)
        await r.model.waitForHiyves()
        let made = await r.hiyves.billsMade
        XCTAssertEqual(made.count, 1)
        XCTAssertEqual(made.first?.title, "Dinner")
        XCTAssertEqual(made.first?.total, usdc("90"))
        XCTAssertEqual(made.first?.owing, [tobi, ama])
        XCTAssertEqual(made.first?.includeMe, true)
        XCTAssertEqual(r.model.hiyveAction, .idle)
        XCTAssertTrue(r.model.path.isEmpty)
        let card = try XCTUnwrap(cards(r.model).first)
        XCTAssertEqual(card.bill.shares.map(\.amount), [usdc("30"), usdc("30"), usdc("30")])
        XCTAssertEqual(card.bill.paidCount, 1, "the creator's own share is already paid")
    }

    func testABillThatFailedKeepsTheScreenAndDoesNotShowACard() async throws {
        let r = try await rig(faces: faces)
        r.model.applyHiyves([hiyve()], bills: [:], now: t0)
        await r.hiyves.failNext(HiyveFailure(message: "You have too many hiyves or open bills. Settle some first."))
        r.model.shareBill(in: hiyveID, title: "x", total: usdc("90"), owing: [tobi], includeMe: true)
        await r.model.waitForHiyves()
        XCTAssertEqual(r.model.hiyveAction, .failed("You have too many hiyves or open bills. Settle some first."))
        XCTAssertTrue(cards(r.model).isEmpty)
    }

    func testABillWithNobodyOwingIsNotSent() async throws {
        let r = try await rig(faces: faces)
        r.model.shareBill(in: hiyveID, title: "x", total: usdc("90"), owing: [], includeMe: true)
        await r.model.waitForHiyves()
        let made = await r.hiyves.billsMade
        XCTAssertTrue(made.isEmpty)
    }
}

private struct FailingHiyves: HiyvesRepository {
    struct Down: Error {}
    func hiyves() async throws -> [Hiyve] { throw Down() }
    func bills(of hiyveID: String) async throws -> [Bill] { throw Down() }
    func create(name: String, members: [StellarAddress], idempotencyKey: String) async throws(HiyveFailure) -> Hiyve { throw HiyveFailure(message: "x") }
    func createBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String) async throws(HiyveFailure) -> Bill { throw HiyveFailure(message: "x") }
}

final class HonestPlaceholderTests: XCTestCase {
    @MainActor func testEverySettingsPlaceholderSaysOneSpecificThingNotTheGenericLine() {
        let generic = Copy.text("settings.placeholder.generic")
        for key in ["settings.list.notifications", "settings.list.permissions", "settings.list.recovery", "home.toolbar.search", "settings.list.signOut"] {
            let line = InfoScreen.message(for: Copy.text(key))
            XCTAssertNotEqual(line, generic, key)
            XCTAssertFalse(line.isEmpty)
        }
        for key in ["settings.list.permissions", "settings.list.recovery"] {
            XCTAssertTrue(InfoScreen.message(for: Copy.text(key)).contains("coming after the hackathon"), key)
        }
        // Notifications exist now: the line says what happens and where to change it.
        XCTAssertTrue(InfoScreen.message(for: Copy.text("settings.list.notifications")).contains("System Settings"))
    }
}
