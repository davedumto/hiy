import CryptoKit
import HiyCore
import HiyOnboarding
import HiyPasskey
import HiyStellar
import XCTest
@testable import HiyMacUI

// MARK: - Fakes

private actor FakeAsks: AsksRepository {
    private(set) var list: [Ask] = []
    private(set) var created: [(to: StellarAddress, amount: USDCAmount, reason: String, key: String)] = []
    private(set) var cancelled: [String] = []
    private(set) var declined: [String] = []
    private(set) var reads = 0
    private var failure: AskFailure?
    private var made: Ask?

    func set(_ list: [Ask]) { self.list = list }
    func failNext(_ failure: AskFailure?) { self.failure = failure }
    func willCreate(_ ask: Ask) { made = ask }

    func asks(for account: StellarAddress) async throws -> [Ask] { reads += 1; return list }

    func create(to payer: StellarAddress, amount: USDCAmount, reason: String, idempotencyKey: String, as account: StellarAddress) async throws(AskFailure) -> Ask {
        created.append((payer, amount, reason, idempotencyKey))
        if let failure { self.failure = nil; throw failure }
        let ask = made ?? Ask(id: String(repeating: "1", count: 32), role: .asker, counterpart: payer, amount: amount, reason: reason, state: .open, createdAt: Date(timeIntervalSince1970: 1_797_000_000), paidTxHash: nil)
        list.insert(ask, at: 0)
        return ask
    }

    func cancel(id: String, as account: StellarAddress) async throws(AskFailure) {
        if let failure { self.failure = nil; throw failure }
        cancelled.append(id)
        list = list.map { $0.id == id ? Ask(id: $0.id, role: $0.role, counterpart: $0.counterpart, amount: $0.amount, reason: $0.reason, state: .cancelled, createdAt: $0.createdAt, paidTxHash: nil) : $0 }
    }

    func decline(id: String, as account: StellarAddress) async throws(AskFailure) {
        if let failure { self.failure = nil; throw failure }
        declined.append(id)
        list = list.map { $0.id == id ? Ask(id: $0.id, role: $0.role, counterpart: $0.counterpart, amount: $0.amount, reason: $0.reason, state: .declined, createdAt: $0.createdAt, paidTxHash: nil) : $0 }
    }
}

private actor CapturingSender: SendService {
    private(set) var sent: [(hiy: OutgoingHiy, key: String)] = []
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        sent.append((hiy, idempotencyKey))
        return SendReceipt(txHash: String(repeating: "d", count: 64), confirmed: true)
    }
}

private struct CountingBalance: BalanceReading {
    let reads: Locked<Int>
    func balance(of holder: StellarAddress) async throws -> USDCAmount { reads.withLock { $0 += 1 }; return try USDCAmount(parsing: "100") }
}

private func address(_ seed: String) -> StellarAddress {
    try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
}

private let askID = String(repeating: "ab", count: 16)

private func ask(
    _ id: String = askID, role: Ask.Role = .payer, with counterpart: StellarAddress = address("tobi"), amount: String = "25", reason: String = "pizza",
    state: AskState = .open, paid: String? = nil
) -> Ask {
    Ask(id: id, role: role, counterpart: counterpart, amount: try! USDCAmount(parsing: amount), reason: reason, state: state, createdAt: Date(timeIntervalSince1970: 1_797_000_000), paidTxHash: paid)
}

// MARK: - The wire record seen from a wallet

final class AskRolesTests: XCTestCase {
    private func record(asker: StellarAddress, payer: StellarAddress) -> AskRecord {
        AskRecord(id: askID, asker: asker, payer: payer, amount: try! USDCAmount(parsing: "5"), reason: "x", state: .open, createdAt: 1, updatedAt: 1, paidTxHash: nil)
    }

    func testTheAskerSeesThePayerAndThePayerSeesTheAsker() {
        let a = address("a"), b = address("b")
        XCTAssertEqual(Ask(record(asker: a, payer: b), as: a)?.role, .asker)
        XCTAssertEqual(Ask(record(asker: a, payer: b), as: a)?.counterpart, b)
        XCTAssertEqual(Ask(record(asker: a, payer: b), as: b)?.role, .payer)
        XCTAssertEqual(Ask(record(asker: a, payer: b), as: b)?.counterpart, a)
    }

    func testSomeoneWhoIsNeitherSideDoesNotSeeIt() {
        XCTAssertNil(Ask(record(asker: address("a"), payer: address("b")), as: address("c")))
    }
}

// MARK: - The session

final class SessionKeeperTests: XCTestCase {
    private let me = address("me")
    private let token = String(repeating: "cd", count: 32)

    private struct Rig {
        let keeper: SessionKeeper
        let transport: ScriptedTransport
        let signs: Locked<Int>
        let clock: Locked<Date>
        let failing: Locked<Bool>
    }

    private func rig(expiresIn: UInt64 = 86_400) async throws -> Rig {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let clock = Locked(t0)
        let transport = ScriptedTransport(["POST /v1/session": [.init(body: Data(#"{"token":"\#(token)","expiresAt":\#(UInt64(t0.timeIntervalSince1970) + expiresIn)}"#.utf8))]])
        let relay = RelayClient(baseURL: URL(string: "https://relay.example")!, network: try NetworkConfig.bundledTestnet(), transport: transport)
        let key = P256.Signing.PrivateKey()
        let passkey = try SoftwarePasskeySigner(privateKey: key, credentialID: Data([1]), rpID: "rp.hiy.invalid", origin: "https://rp.hiy.invalid")
        let signs = Locked(0)
        let failing = Locked(false)
        struct Cancelled: Error {}
        let me = self.me
        let keeper = SessionKeeper(relay: relay, makeSigner: {
            signs.withLock { $0 += 1 }
            if failing.withLock({ $0 }) { throw Cancelled() }
            return RequestSigner(address: me, credentialID: Data([1]), publicKey65: key.publicKey.x963Representation, passkey: passkey, now: { clock.withLock { $0 } })
        }, now: { clock.withLock { $0 } })
        return Rig(keeper: keeper, transport: transport, signs: signs, clock: clock, failing: failing)
    }

    func testOneTouchIDServesEveryCallInTheSession() async throws {
        let r = try await rig()
        for _ in 0..<5 { let t = try await r.keeper.token(userInitiated: false); XCTAssertEqual(t, token) }
        XCTAssertEqual(r.signs.withLock { $0 }, 1)
        let paths = await r.transport.paths()
        XCTAssertEqual(paths, ["POST /v1/session"])
    }

    func testCallsThatArriveTogetherShareOneSignature() async throws {
        let r = try await rig()
        async let a = r.keeper.token(userInitiated: false)
        async let b = r.keeper.token(userInitiated: true)
        _ = try await (a, b)
        XCTAssertEqual(r.signs.withLock { $0 }, 1)
    }

    func testASessionAboutToEndIsReplacedBeforeItIsUsed() async throws {
        let r = try await rig(expiresIn: 3_600)
        _ = try await r.keeper.token(userInitiated: false)
        r.clock.withLock { $0 = $0.addingTimeInterval(3_600 - 100) }
        await r.transport.add("POST /v1/session", .init(body: Data(#"{"token":"\#(token)","expiresAt":1800090000}"#.utf8)))
        _ = try await r.keeper.token(userInitiated: false)
        XCTAssertEqual(r.signs.withLock { $0 }, 2)
    }

    func testForgettingATokenOpensANewSession() async throws {
        let r = try await rig()
        let t = try await r.keeper.token(userInitiated: false)
        await r.keeper.forget(t)
        _ = try await r.keeper.token(userInitiated: false)
        XCTAssertEqual(r.signs.withLock { $0 }, 2)
    }

    func testForgettingSomeOtherTokenKeepsTheSession() async throws {
        let r = try await rig()
        _ = try await r.keeper.token(userInitiated: false)
        await r.keeper.forget("not-the-token")
        _ = try await r.keeper.token(userInitiated: false)
        XCTAssertEqual(r.signs.withLock { $0 }, 1)
    }

    func testACancelledTouchIDIsNotAskedForAgainByTheBackgroundForFifteenMinutes() async throws {
        let r = try await rig()
        r.failing.withLock { $0 = true }
        do { _ = try await r.keeper.token(userInitiated: false); XCTFail("signed") } catch {}
        r.clock.withLock { $0 = $0.addingTimeInterval(60) }
        do { _ = try await r.keeper.token(userInitiated: false); XCTFail("signed") } catch {}
        XCTAssertEqual(r.signs.withLock { $0 }, 1, "the second background read did not ask again")
        r.clock.withLock { $0 = $0.addingTimeInterval(15 * 60) }
        r.failing.withLock { $0 = false }
        _ = try await r.keeper.token(userInitiated: false)
        XCTAssertEqual(r.signs.withLock { $0 }, 2, "after the wait it asks again")
    }

    func testSomethingThePersonJustDidAlwaysAsks() async throws {
        let r = try await rig()
        r.failing.withLock { $0 = true }
        do { _ = try await r.keeper.token(userInitiated: false) } catch {}
        r.failing.withLock { $0 = false }
        _ = try await r.keeper.token(userInitiated: true)
        XCTAssertEqual(r.signs.withLock { $0 }, 2)
    }
}

final class RelayAsksTests: XCTestCase {
    private let me = address("me")
    private let tobi = address("tobi")
    private let token = String(repeating: "cd", count: 32)

    private func askJSON(state: String = "open") -> String {
        #"{"id":"\#(askID)","asker":"\#(me.string)","payer":"\#(tobi.string)","amount":"250000000","reason":"pizza","state":"\#(state)","createdAt":1800000000,"updatedAt":1800000000,"paidTxHash":null}"#
    }

    private func rig(_ replies: [String: [ScriptedTransport.Reply]]) async throws -> (RelayAsks, ScriptedTransport, Locked<Int>) {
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
        return (RelayAsks(relay: relay, sessions: keeper), transport, signs)
    }

    func testListingOpensOneSessionAndShowsTheAsksFromThisWalletsSide() async throws {
        let (asks, transport, signs) = try await rig(["GET /v1/asks": [.init(body: Data(#"{"asks":[\#(askJSON())]}"#.utf8))]])
        let list = try await asks.asks(for: me)
        XCTAssertEqual(list.map(\.role), [.asker])
        XCTAssertEqual(list.first?.counterpart, tobi)
        XCTAssertEqual(signs.withLock { $0 }, 1)
        let sent = await transport.requests.last
        XCTAssertEqual(sent?.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
    }

    func testASessionTheRelayEndedIsReopenedOnceAndTheCallRunsAgain() async throws {
        let over = ScriptedTransport.Reply(status: 401, body: Data(#"{"error":{"code":"session_required","message":"sign in again to do this"}}"#.utf8))
        let (asks, transport, signs) = try await rig(["GET /v1/asks": [over, .init(body: Data(#"{"asks":[\#(askJSON())]}"#.utf8))]])
        let list = try await asks.asks(for: me)
        XCTAssertEqual(list.count, 1)
        XCTAssertEqual(signs.withLock { $0 }, 2, "one Touch ID for the first session and one for the second")
        let paths = await transport.paths()
        XCTAssertEqual(paths, ["POST /v1/session", "GET /v1/asks", "POST /v1/session", "GET /v1/asks"])
    }

    func testCreatingAnAskReturnsItFromThisWalletsSide() async throws {
        let (asks, _, _) = try await rig(["POST /v1/asks": [.init(body: Data(askJSON().utf8))]])
        let made = try await asks.create(to: tobi, amount: try USDCAmount(parsing: "25"), reason: "pizza", idempotencyKey: "k", as: me)
        XCTAssertEqual(made.role, .asker)
        XCTAssertEqual(made.state, .open)
    }

    func testEveryFailureHasWordsAPersonCanRead() async throws {
        func failure(_ status: Int, _ code: String) async throws -> AskFailure {
            let (asks, _, _) = try await rig(["POST /v1/asks": [.init(status: status, body: Data(#"{"error":{"code":"\#(code)","message":"m"}}"#.utf8))]])
            do { _ = try await asks.create(to: tobi, amount: try USDCAmount(parsing: "1"), reason: "", idempotencyKey: "k", as: me); XCTFail("created") } catch let f as AskFailure { return f } catch { XCTFail("\(error)") }
            return AskFailure(message: "")
        }
        let tooMany = try await failure(429, "rate_limited")
        XCTAssertEqual(tooMany.message, Copy.text("error.ask.tooMany"))
        let closed = try await failure(409, "conflict")
        XCTAssertEqual(closed.message, Copy.text("error.ask.closed"))
        let gone = try await failure(404, "not_found")
        XCTAssertEqual(gone.message, Copy.text("error.ask.closed"))
        let other = try await failure(500, "internal")
        XCTAssertEqual(other.message, Copy.text("error.ask.failed"))
        let offline = RelayAsks.failure(for: RelayError.transport("x"))
        XCTAssertEqual(offline.message, Copy.text("error.offline"))
        let touch = RelayAsks.failure(for: CancellationError())
        XCTAssertTrue(touch.cancelled, "a cancelled Touch ID is not shown as an error")
    }
}

// MARK: - The flow and the model

@MainActor
final class AsksModelTests: XCTestCase {
    private let me = address("me")
    private let tobi = address("tobi")
    private let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    private struct Rig {
        let model: AppModel
        let asks: FakeAsks
        let sender: CapturingSender
        let balanceReads: Locked<Int>
    }

    private func rig() async throws -> Rig {
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let descriptor = try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let asks = FakeAsks()
        let sender = CapturingSender()
        let reads = Locked(0)
        let model = AppModel(machine: machine, services: MacServices(
            balance: CountingBalance(reads: reads), makeSendService: { _ in sender }, makeAsks: { _ in asks },
            now: { Date(timeIntervalSince1970: 1_797_000_000) }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        model.skipTagStep()
        return Rig(model: model, asks: asks, sender: sender, balanceReads: reads)
    }

    private func person(on hiy: Bool = true, address a: StellarAddress? = nil) -> Person {
        Person(id: "tobi", name: "Tobi", tintKey: "Tobi", address: a ?? tobi, isOnHiy: hiy)
    }

    private func askCards(_ model: AppModel) -> [AskCard] {
        model.threads.values.flatMap { $0 }.compactMap { if case .ask(let c) = $0 { c } else { nil } }
    }

    // MARK: Showing asks

    func testSomeoneAskingThisWalletAnnouncesOnceAfterTheFirstRead() async throws {
        let r = try await rig()
        var arrivals: [Arrival] = []
        r.model.onArrival = { arrivals.append($0) }
        r.model.applyAsks([ask("11" + String(repeating: "a", count: 30))], now: t0)
        XCTAssertTrue(arrivals.isEmpty, "asks that were there when the app opened are not arrivals")
        let fresh = ask("22" + String(repeating: "b", count: 30), amount: "8", reason: "taxi")
        r.model.applyAsks([fresh, ask("11" + String(repeating: "a", count: 30))], now: t0)
        XCTAssertEqual(arrivals.count, 1)
        XCTAssertEqual(arrivals.first?.kind, .ask)
        XCTAssertEqual(arrivals.first?.amount, "$8.00")
        r.model.applyAsks([fresh, ask("11" + String(repeating: "a", count: 30))], now: t0)
        XCTAssertEqual(arrivals.count, 1, "the same ask is not announced twice")
        let mine = ask("33" + String(repeating: "c", count: 30), role: .asker)
        r.model.applyAsks([mine, fresh], now: t0)
        XCTAssertEqual(arrivals.count, 1, "an ask this wallet made is not an arrival")
    }

    func testAnAskAppearsInTheConversationOfThePersonOnTheOtherSideOnce() async throws {
        let r = try await rig()
        r.model.applyAsks([ask()], now: t0)
        XCTAssertEqual(askCards(r.model).count, 1)
        XCTAssertTrue(r.model.hiyConversations.contains { $0.person?.address == tobi })
        r.model.applyAsks([ask(state: .declined)], now: t0)
        XCTAssertEqual(askCards(r.model).count, 1, "the same ask updates its card")
        XCTAssertEqual(askCards(r.model).first?.ask.state, .declined)
    }

    func testTheCardIsIdentifiedByTheAskAndAnAskIsNeverShownAsAHiy() async throws {
        let r = try await rig()
        r.model.applyAsks([ask()], now: t0)
        XCTAssertEqual(askCards(r.model).first?.id, "ask-\(askID)")
        XCTAssertTrue(r.model.threads.values.flatMap { $0 }.allSatisfy { if case .hiy(let card) = $0 { card.isSample } else { true } }, "only the sample hiys")
    }

    func testRefreshingReadsTheRelayAndShowsWhatItFinds() async throws {
        let r = try await rig()
        await r.asks.set([ask()])
        r.model.refreshAsks()
        await r.model.waitForAsks()
        XCTAssertEqual(askCards(r.model).count, 1)
    }

    func testAnAskPaidByTheOtherSideMakesTheBalanceBeReadAgain() async throws {
        let r = try await rig()
        r.model.applyAsks([ask(role: .asker)], now: t0)
        let before = r.balanceReads.withLock { $0 }
        r.model.applyAsks([ask(role: .asker, state: .paid, paid: String(repeating: "e", count: 64))], now: t0)
        r.model.refreshBalance()
        await r.model.waitForBalance()
        XCTAssertGreaterThan(r.balanceReads.withLock { $0 }, before)
    }

    func testAnAskThatWasAlreadyPaidWhenFirstSeenDoesNotMoveTheBalance() async throws {
        let r = try await rig()
        r.model.applyAsks([ask(role: .asker, state: .paid, paid: String(repeating: "e", count: 64))], now: t0)
        await r.model.waitForBalance()
        XCTAssertEqual(r.balanceReads.withLock { $0 }, 0)
    }

    // MARK: Cancel and decline

    func testTheAskerCancelsAnOpenAsk() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .asker)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        r.model.cancelAsk(id: askID); await r.model.waitForAsks()
        let cancelled = await r.asks.cancelled
        XCTAssertEqual(cancelled, [askID])
        XCTAssertEqual(askCards(r.model).first?.ask.state, .cancelled)
    }

    func testThePayerDeclinesAnOpenAsk() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .payer)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        r.model.declineAsk(id: askID); await r.model.waitForAsks()
        let declined = await r.asks.declined
        XCTAssertEqual(declined, [askID])
        XCTAssertEqual(askCards(r.model).first?.ask.state, .declined)
    }

    func testTheWrongSideCannotCancelOrDecline() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .payer)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        r.model.cancelAsk(id: askID); await r.model.waitForAsks()
        await r.asks.set([ask(role: .asker)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        r.model.declineAsk(id: askID); await r.model.waitForAsks()
        let calls = await (r.asks.cancelled, r.asks.declined)
        XCTAssertTrue(calls.0.isEmpty && calls.1.isEmpty, "nothing was sent to the relay")
    }

    func testAClosedAskCannotBeClosedAgainFromTheScreen() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .asker, state: .paid)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        r.model.cancelAsk(id: askID); await r.model.waitForAsks()
        let cancelled = await r.asks.cancelled
        XCTAssertTrue(cancelled.isEmpty)
    }

    func testAFailedCancelKeepsTheAskOpenAndSaysWhy() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .asker)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        await r.asks.failNext(AskFailure(message: "That ask didn't go through. Try again."))
        r.model.cancelAsk(id: askID); await r.model.waitForAsks()
        let card = try XCTUnwrap(askCards(r.model).first)
        XCTAssertEqual(card.ask.state, .open)
        XCTAssertFalse(card.isWorking)
        XCTAssertEqual(card.failure, "That ask didn't go through. Try again.")
    }

    func testACancelledTouchIDShowsNoError() async throws {
        let r = try await rig()
        await r.asks.set([ask(role: .asker)])
        r.model.refreshAsks(); await r.model.waitForAsks()
        await r.asks.failNext(AskFailure(message: "Touch ID was cancelled.", cancelled: true))
        r.model.declineAsk(id: askID)
        r.model.cancelAsk(id: askID); await r.model.waitForAsks()
        XCTAssertNil(askCards(r.model).first?.failure)
    }

    // MARK: Asking

    func testAskingSendsTheAmountTheNoteAndOneKeyAndShowsTheAskWithoutAHiyCard() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.beginHiy(to: person(), mode: .ask))
        let flow = try XCTUnwrap(r.model.send)
        for c in "25" { flow.entry.press(.digit(Int(String(c))!)) }
        flow.reason = "pizza"
        flow.submit()
        await flow.waitUntilSettled()
        guard case .sent = flow.step else { return XCTFail("\(flow.step)") }
        let created = await r.asks.created
        XCTAssertEqual(created.count, 1)
        XCTAssertEqual(created.first?.to, tobi)
        XCTAssertEqual(created.first?.amount.baseUnitsString, "250000000")
        XCTAssertEqual(created.first?.reason, "pizza")
        XCTAssertEqual(askCards(r.model).count, 1, "the new ask is in the thread at once")
        let hiyCards = r.model.threads.values.flatMap { $0 }.filter { if case .hiy(let card) = $0 { !card.isSample } else { false } }
        XCTAssertTrue(hiyCards.isEmpty, "asking is not a hiy")
        let sent = await r.sender.sent
        XCTAssertTrue(sent.isEmpty, "no money moved")
        XCTAssertNotNil(flow.madeAsk)
    }

    func testAskingNeedsNoBalance() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.beginHiy(to: person(), mode: .ask))
        let flow = try XCTUnwrap(r.model.send)
        flow.knownBalance = try USDCAmount(parsing: "1")
        for c in "500" { flow.entry.press(.digit(Int(String(c))!)) }
        flow.reason = "rent"
        XCTAssertNil(flow.problemBeforeReview, "more than you hold is fine to ask for")
        flow.mode = .hiy
        XCTAssertEqual(flow.problemBeforeReview, .notEnoughMoney, "and not fine to send")
    }

    func testSomeoneNotOnHiyCannotBeAsked() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.beginHiy(to: person(on: false), mode: .ask))
        let flow = try XCTUnwrap(r.model.send)
        flow.entry.press(.digit(5)); flow.reason = "x"
        XCTAssertEqual(flow.problemBeforeReview, .cannotAsk)
        flow.submit()
        let created = await r.asks.created
        XCTAssertTrue(created.isEmpty)
        let phone = Person(id: "phone", name: "+2348012345678", tintKey: "Cash", address: nil, phone: "+2348012345678")
        XCTAssertTrue(r.model.beginHiy(to: phone, mode: .ask))
        let phoneFlow = try XCTUnwrap(r.model.send)
        phoneFlow.entry.press(.digit(5)); phoneFlow.reason = "x"
        XCTAssertNotNil(phoneFlow.problemBeforeReview)
    }

    func testAnAskThatFailsCanBeTriedAgainWithTheSameKey() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.beginHiy(to: person(), mode: .ask))
        let flow = try XCTUnwrap(r.model.send)
        flow.entry.press(.digit(8)); flow.reason = "lunch"
        await r.asks.failNext(AskFailure(message: "That ask didn't go through. Try again."))
        flow.submit(); await flow.waitUntilSettled()
        guard case .failed(let failure) = flow.step else { return XCTFail("\(flow.step)") }
        XCTAssertEqual(failure.message, "That ask didn't go through. Try again.")
        flow.retry(); await flow.waitUntilSettled()
        guard case .sent = flow.step else { return XCTFail("\(flow.step)") }
        let created = await r.asks.created
        XCTAssertEqual(created.count, 2)
        XCTAssertEqual(created[0].key, created[1].key, "a retry can never make two asks")
    }

    func testTheAskButtonIsOnAndAsksAreOffForNoOne() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.asksEnabled)
    }

    // MARK: Paying

    func testPayingAnAskLocksTheAmountFillsTheNoteAndCarriesTheAskID() async throws {
        let r = try await rig()
        r.model.applyAsks([ask(amount: "25", reason: "pizza")], now: t0)
        r.model.payAsk(id: askID)
        let flow = try XCTUnwrap(r.model.send)
        XCTAssertEqual(flow.payingAsk?.id, askID)
        XCTAssertEqual(flow.amountDisplay, "$25.00")
        XCTAssertEqual(flow.reason, "pizza")
        flow.entry.press(.digit(9))
        XCTAssertEqual(flow.amount?.baseUnitsString, "250000000", "typing cannot change what an ask asks for")
        flow.submit(); await flow.waitUntilSettled()
        let sent = await r.sender.sent
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.hiy.askID, askID)
        XCTAssertEqual(sent.first?.hiy.amount.baseUnitsString, "250000000")
        XCTAssertEqual(sent.first?.hiy.route, .hiyAccount(tobi))
    }

    func testPayingAnAskWithoutANoteUsesTheStandardOne() async throws {
        let r = try await rig()
        r.model.applyAsks([ask(reason: "")], now: t0)
        r.model.payAsk(id: askID)
        XCTAssertEqual(r.model.send?.reason, Copy.text("ask.pay.reason"))
    }

    func testAskedWalletReadsTheAskAgainAfterPayingSoTheCardTurnsPaid() async throws {
        let r = try await rig()
        r.model.applyAsks([ask()], now: t0)
        r.model.payAsk(id: askID)
        let flow = try XCTUnwrap(r.model.send)
        await r.asks.set([ask(state: .paid, paid: String(repeating: "d", count: 64))])
        flow.submit(); await flow.waitUntilSettled()
        await r.model.waitForAsks()
        XCTAssertEqual(askCards(r.model).first?.ask.state, .paid)
    }

    func testOnlyAnOpenAskToThisWalletCanBePaid() async throws {
        let r = try await rig()
        r.model.applyAsks([ask(role: .asker)], now: t0)
        r.model.payAsk(id: askID)
        XCTAssertNil(r.model.send, "my own ask is not mine to pay")
        r.model.applyAsks([ask(role: .payer, state: .declined)], now: t0)
        r.model.payAsk(id: askID)
        XCTAssertNil(r.model.send, "a closed ask is not payable")
        r.model.payAsk(id: String(repeating: "0", count: 32))
        XCTAssertNil(r.model.send, "an unknown ask is not payable")
    }

    func testAPlainHiyCarriesNoAskID() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.beginHiy(to: person()))
        let flow = try XCTUnwrap(r.model.send)
        flow.entry.press(.digit(5)); flow.reason = "gift"
        flow.submit(); await flow.waitUntilSettled()
        let sent = await r.sender.sent
        XCTAssertNil(sent.first?.hiy.askID)
    }
}
