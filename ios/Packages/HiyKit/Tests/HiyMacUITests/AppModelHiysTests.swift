import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private final class FakeHiys: HiysRepository, @unchecked Sendable {
    private let lock = NSLock()
    private var list: [Hiy] = []
    private var listFails = false
    private var settleResults: [SendFailure?] = []
    private(set) var settleCalls: [(op: SettleOp, claimID: ClaimID)] = []
    private(set) var listCalls = 0
    var settleDelay: Duration?

    private var directList: [DirectHiy] = []
    func set(_ hiys: [Hiy]) { lock.withLock { list = hiys } }
    func setDirect(_ hiys: [DirectHiy]) { lock.withLock { directList = hiys } }
    func directHiys(for account: StellarAddress) async throws -> [DirectHiy] { lock.withLock { directList } }
    func failListing(_ fails: Bool) { lock.withLock { listFails = fails } }
    /// `nil` succeeds, a failure fails, in order; then success.
    func script(_ results: [SendFailure?]) { lock.withLock { settleResults = results } }

    func hiys(for account: StellarAddress) async throws -> [Hiy] {
        let (fails, hiys) = lock.withLock { listCalls += 1; return (listFails, list) }
        if fails { throw URLError(.notConnectedToInternet) }
        return hiys
    }

    func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure) {
        let next: SendFailure? = lock.withLock {
            settleCalls.append((op, claimID))
            return settleResults.isEmpty ? nil : settleResults.removeFirst()
        }
        if let settleDelay { try? await Task.sleep(for: settleDelay) }
        if let next { throw next }
    }

    func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure) {}
}

private actor FakeSender: SendService {
    private var results: [Result<SendReceipt, SendFailure>]
    private(set) var hiys: [OutgoingHiy] = []
    init(_ results: [Result<SendReceipt, SendFailure>]) { self.results = results }
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        hiys.append(hiy)
        return try (results.isEmpty ? .success(SendReceipt(txHash: String(repeating: "d", count: 64), confirmed: true)) : results.removeFirst()).get()
    }
}

@MainActor
final class AppModelHiysTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private let stranger = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xBB, count: 32))
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation
    private let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    private struct Rig {
        let model: AppModel
        let hiys: FakeHiys
        let sender: FakeSender
        let balance: Locked<Result<USDCAmount, BalanceError>>
        let notes: MemoryHiyNotes
        let clock: Locked<Date>
    }

    private func rig(
        sends: [Result<SendReceipt, SendFailure>] = [], notes: MemoryHiyNotes = MemoryHiyNotes(), poll: Duration? = nil, balance: String = "100"
    ) async throws -> Rig {
        let descriptor = try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let balanceBox = Locked<Result<USDCAmount, BalanceError>>(.success(try USDCAmount(parsing: balance)))
        let hiys = FakeHiys()
        let sender = FakeSender(sends)
        let clock = Locked(t0)
        let model = AppModel(
            machine: machine,
            services: MacServices(
                balance: HiysFakeBalance(result: balanceBox), makeSendService: { _ in sender }, makeHiys: { _ in hiys },
                hiyNotes: notes, hiyPollInterval: poll, now: { clock.withLock { $0 } },
                copyToPasteboard: { _ in }, openSystemSettings: {}))
        return Rig(model: model, hiys: hiys, sender: sender, balance: balanceBox, notes: notes, clock: clock)
    }

    private func hiy(
        _ direction: Hiy.Direction = .received, from counterpart: StellarAddress? = nil, state: ClaimState = .open, amount: String = "12",
        id: ClaimID = .random(), reason: String = "Taxi from the airport", created: Date? = nil
    ) -> Hiy {
        let created = created ?? t0
        return Hiy(
            claimID: id, direction: direction, counterpart: counterpart ?? (direction == .received ? stranger : nil), amount: try! USDCAmount(parsing: amount),
            reason: reason, createdAt: created, expiresAt: created.addingTimeInterval(86_400), state: state)
    }

    private func cards(_ model: AppModel, in conversation: String) -> [HiyCard] {
        (model.threads[conversation] ?? []).compactMap { if case .hiy(let c) = $0 { c } else { nil } }
    }

    private func pay(_ model: AppModel, to person: Person, amount: String = "12") async {
        XCTAssertTrue(model.beginHiy(to: person))
        let flow = model.send!
        for c in amount { flow.entry.press(c == "." ? .point : .digit(Int(String(c))!)) }
        flow.amountNext(); flow.reason = "Dinner"; flow.reasonNext(); flow.confirm()
        await flow.waitUntilSettled()
    }

    // MARK: Incoming

    func testAnIncomingHiyFromSomeoneNewGetsItsOwnConversationAndAnAcceptDeclineCard() async throws {
        let r = try await rig()
        XCTAssertFalse(r.model.showsConversations, "nothing to show yet")
        let incoming = hiy()
        r.hiys.set([incoming])
        r.model.refreshHiys(); await r.model.waitForHiys()

        XCTAssertTrue(r.model.showsConversations, "a real hiy replaces the empty home even with sample data off")
        XCTAssertFalse(r.model.sampleDataOn)
        let conversation = try XCTUnwrap(r.model.hiyConversations.first)
        XCTAssertEqual(conversation.id, stranger.string)
        let card = try XCTUnwrap(cards(r.model, in: conversation.id).first)
        XCTAssertEqual(card.status, .incoming)
        XCTAssertEqual(card.direction, .received)
        XCTAssertEqual(card.amount.dollarsDisplay, "$12.00")
        XCTAssertEqual(card.reason, "Taxi from the airport")
        XCTAssertEqual(card.claimID, incoming.claimID)
        XCTAssertEqual(card.id, HiyCard.id(for: incoming.claimID))
        XCTAssertFalse(card.isSample)
    }

    func testListingTwiceUpdatesTheCardInsteadOfAddingAnother() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(cards(r.model, in: stranger.string).count, 1)
        XCTAssertEqual(r.model.hiyConversations.count, 1)
    }

    func testAcceptReleasesTheHiyToTheRecipientAndRefreshesTheBalance() async throws {
        let r = try await rig(balance: "5")
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.balance.withLock { $0 = .success(try! USDCAmount(parsing: "17")) }
        r.hiys.set([hiy(state: .accepted, id: id)])

        r.model.acceptIncoming(id: HiyCard.id(for: id))
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .working("Accepting"))
        await r.model.waitForSettlements(); await r.model.waitForHiys(); await r.model.waitForBalance()
        r.model.refreshHiys(); await r.model.waitForHiys()

        XCTAssertEqual(r.hiys.settleCalls.map(\.op), [.accept])
        XCTAssertEqual(r.hiys.settleCalls.first?.claimID, id)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .accepted)
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$17.00")
        XCTAssertEqual(r.model.walletHistory.first?.title, "From CCCCC…CCCC".replacingOccurrences(of: "CCCCC…CCCC", with: Person.known(address: stranger).name))
        XCTAssertEqual(r.model.walletHistory.first?.amountText, "+$12.00")
    }

    func testDeclineReturnsTheHiyToTheSender() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.model.declineIncoming(id: HiyCard.id(for: id))
        await r.model.waitForSettlements()
        XCTAssertEqual(r.hiys.settleCalls.map(\.op), [.decline])
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .declined)
        XCTAssertTrue(r.model.walletHistory.allSatisfy { !$0.id.contains(id.hex) }, "a declined hiy never reached this wallet")
    }

    func testASecondTapWhileSettlingDoesNothing() async throws {
        let r = try await rig()
        r.hiys.settleDelay = .milliseconds(50)
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.model.acceptIncoming(id: HiyCard.id(for: id))
        r.model.acceptIncoming(id: HiyCard.id(for: id))
        r.model.declineIncoming(id: HiyCard.id(for: id))
        await r.model.waitForSettlements()
        XCTAssertEqual(r.hiys.settleCalls.count, 1, "one passkey prompt, one transaction")
    }

    func testAFailedAcceptShowsTheReasonKeepsBothButtonsAndCanBeRetried() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.hiys.script([SendFailure(reason: .offline, message: "You're offline. Try to accept again when you're back."), nil])
        r.model.refreshHiys(); await r.model.waitForHiys()

        r.model.acceptIncoming(id: HiyCard.id(for: id)); await r.model.waitForSettlements()
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .incomingFailed("You're offline. Try to accept again when you're back."))
        XCTAssertTrue(r.model.walletHistory.isEmpty || r.model.walletHistory.allSatisfy { !$0.id.contains(id.hex) })

        r.model.acceptIncoming(id: HiyCard.id(for: id)); await r.model.waitForSettlements()
        XCTAssertEqual(r.hiys.settleCalls.count, 2)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .accepted)
    }

    func testAListingWhileAnAcceptIsInFlightDoesNotFlipTheCardBack() async throws {
        let r = try await rig()
        r.hiys.settleDelay = .milliseconds(80)
        let id = ClaimID.random()
        r.hiys.set([hiy(id: id)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.model.acceptIncoming(id: HiyCard.id(for: id))
        r.model.applyHiys([hiy(id: id)], now: t0)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .working("Accepting"))
        await r.model.waitForSettlements()
    }

    func testAnIncomingHiyNobodyAcceptedInTimeIsShownAsExpired() async throws {
        let r = try await rig()
        r.model.applyHiys([hiy(created: t0.addingTimeInterval(-90_000))], now: t0)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .expired)
    }

    func testAcceptOnTheSampleCardNeverTouchesTheNetwork() async throws {
        let r = try await rig()
        r.model.sampleDataOn = true
        r.model.acceptIncoming(id: "sample-incoming-tobi")
        await r.model.waitForSettlements()
        XCTAssertTrue(r.hiys.settleCalls.isEmpty)
        let status = (r.model.threads["me"] ?? []).compactMap { item -> HiyCard.Status? in if case .hiy(let c) = item { c.status } else { nil } }.first
        XCTAssertEqual(status, .accepted)
    }

    // MARK: Sending to someone not on Hiy

    func testPayingSomeoneNotOnHiyShowsWaitingWithTheRefundTimeAndLocksTheMoney() async throws {
        let expires = t0.addingTimeInterval(86_400)
        let r = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: expires))])
        await pay(r.model, to: SampleData.tobi)
        let sent = await r.sender.hiys
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0].route, .phone("+2348012340001"), "Tobi is not on Hiy: the hiy waits in the escrow for his phone")
        let card = try XCTUnwrap(cards(r.model, in: "tobi").first)
        XCTAssertEqual(card.status, .waiting(expiresAt: expires))
        XCTAssertEqual(card.id, HiyCard.id(for: sent[0].claimID), "the card is the claim's card")
        XCTAssertEqual(card.claimID, sent[0].claimID)
        XCTAssertGreaterThan(r.hiys.listCalls, 0, "the relay's list is read after a send to follow the hiy")
    }

    func testTheRelaysListNamesTheRecipientFromTheNoteAndDoesNotDuplicateTheCard() async throws {
        let r = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: t0.addingTimeInterval(86_400)))])
        r.model.sampleDataOn = true
        await pay(r.model, to: SampleData.tobi)
        let sent = await r.sender.hiys
        // The relay lists a phone claim with no recipient address.
        r.hiys.set([hiy(.sent, state: .open, amount: "12", id: sent[0].claimID, reason: "Dinner")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        let thread = cards(r.model, in: "tobi")
        XCTAssertEqual(thread.count, 1)
        XCTAssertEqual(thread[0].counterpart, "Tobi")
        XCTAssertEqual(thread[0].status, .waiting(expiresAt: t0.addingTimeInterval(86_400)))
        XCTAssertEqual(r.model.hiyConversations.count, 0, "Tobi's conversation is the sample one")
    }

    func testTheNoteSurvivesARestart() async throws {
        let notes = MemoryHiyNotes()
        let first = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: t0.addingTimeInterval(86_400)))], notes: notes)
        await pay(first.model, to: SampleData.ama)
        let sent = await first.sender.hiys

        let second = try await rig(notes: notes)
        second.hiys.set([hiy(.sent, id: sent[0].claimID, reason: "Dinner")])
        second.model.refreshHiys(); await second.model.waitForHiys()
        XCTAssertEqual(cards(second.model, in: "ama").first?.counterpart, "Ama")
    }

    func testAPhoneHiyThisMacHasNoNoteForIsNamedSomeone() async throws {
        let r = try await rig()
        r.model.applyHiys([hiy(.sent)], now: t0)
        let conversation = try XCTUnwrap(r.model.hiyConversations.first)
        XCTAssertEqual(conversation.title, "Someone")
        XCTAssertEqual(cards(r.model, in: conversation.id).first?.status, .waiting(expiresAt: t0.addingTimeInterval(86_400)))
    }

    /// The claim's words (D-050) are only for money held for someone who is not on Hiy: a sent hiy with no account behind it.
    func testOnlyAHiyHeldForAPhoneIsMarkedForANonUser() async throws {
        let r = try await rig()
        r.model.applyHiys([hiy(.sent)], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.hiyConversations[0].id).first?.heldForNonUser, true)

        let toAnAccount = try await rig()
        let account = SampleData.address(for: "someone-on-hiy")
        toAnAccount.model.applyHiys(
            [Hiy(claimID: .random(), direction: .sent, counterpart: account, amount: try USDCAmount(parsing: "12"), reason: "Taxi",
                     createdAt: t0, expiresAt: t0.addingTimeInterval(86_400), state: .open)], now: t0)
        XCTAssertEqual(cards(toAnAccount.model, in: toAnAccount.model.hiyConversations[0].id).first?.heldForNonUser, false)

        let incoming = try await rig()
        incoming.model.applyHiys([hiy(.received)], now: t0)
        XCTAssertEqual(cards(incoming.model, in: incoming.model.hiyConversations[0].id).first?.heldForNonUser, false)
    }

    // MARK: Expiry and refund

    func testAnUnclaimedHiyIsRefundedAndTheBalanceIsReadAgain() async throws {
        let r = try await rig(balance: "87.5")
        let id = ClaimID.random()
        let open = hiy(.sent, id: id)
        r.model.applyHiys([open], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.hiyConversations[0].id).first?.status, .waiting(expiresAt: open.expiresAt))

        // The 24 hours are over; the relay has not refunded yet.
        let late = t0.addingTimeInterval(86_400 + 5)
        r.model.applyHiys([open], now: late)
        XCTAssertEqual(cards(r.model, in: r.model.hiyConversations[0].id).first?.status, .refunding)

        // The refund landed: "Not claimed. $12.00 is back with you", and the balance is read again.
        r.balance.withLock { $0 = .success(try! USDCAmount(parsing: "99.5")) }
        r.model.applyHiys([hiy(.sent, state: .refunded, id: id)], now: late)
        await r.model.waitForBalance()
        let card = try XCTUnwrap(cards(r.model, in: r.model.hiyConversations[0].id).first)
        XCTAssertEqual(card.status, .notClaimed)
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$99.50")
        XCTAssertEqual(r.model.walletHistory.prefix(2).map(\.amountText), ["+$12.00", "−$12.00"], "out and back, so the history adds up")
    }

    func testADeclineBySomeoneElseReturnsTheMoneyAndSaysSo() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.model.applyHiys([hiy(.sent, id: id)], now: t0)
        r.model.applyHiys([hiy(.sent, state: .declined, id: id)], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.hiyConversations[0].id).first?.status, .declined)
    }

    func testTheBalanceIsNotReadAgainWhenNothingChangedHands() async throws {
        let r = try await rig()
        let open = hiy(.sent)
        r.model.applyHiys([open], now: t0)
        r.model.applyHiys([open], now: t0.addingTimeInterval(60))
        XCTAssertEqual(r.model.balance, .unknown, "no hiy changed state: no balance read was started")
    }

    // MARK: Failure and offline

    func testAFailedSendChangesNothingAndOffersARetryWithTheSameClaim() async throws {
        let failure = SendFailure(reason: .other, message: "The hiy didn't go through. Try again.")
        let r = try await rig(sends: [.failure(failure)])
        r.model.refreshBalance(); await r.model.waitForBalance()
        let before = r.model.displayedBalance
        await pay(r.model, to: SampleData.tobi)
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 1)
        XCTAssertEqual(r.model.displayedBalance, before, "a failed send does not change the balance")
        XCTAssertTrue(r.model.walletHistory.allSatisfy { !$0.title.hasPrefix("To Tobi") || $0.id == "w1" })

        r.model.retryFailedHiy()
        await r.model.send?.waitUntilSettled()
        let sent = await r.sender.hiys
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent[0].claimID, sent[1].claimID, "the retry names the same claim, so the contract can refuse a double hiy")
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 0)
        XCTAssertEqual(cards(r.model, in: "tobi").count, 1)
    }

    func testAFailedListingKeepsWhatWasShown() async throws {
        let r = try await rig()
        r.hiys.set([hiy()])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.hiys.failListing(true)
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(cards(r.model, in: stranger.string).count, 1)
    }

    // MARK: Polling

    func testPollingFollowsTheRelayUntilItIsStopped() async throws {
        let r = try await rig(poll: .milliseconds(20))
        await r.model.onboardingStateChanged(from: .launching, to: .ready(try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: t0)))
        try await Task.sleep(for: .milliseconds(150))
        r.model.stopHiyPolling()
        let calls = r.hiys.listCalls
        XCTAssertGreaterThan(calls, 2, "it asked more than once")
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(r.hiys.listCalls, calls, "and stopped asking")
    }

    func testPollingSkipsTheRelayWhileOffline() async throws {
        let r = try await rig(poll: .milliseconds(20))
        r.model.setOnline(false)
        await r.model.onboardingStateChanged(from: .launching, to: .ready(try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: t0)))
        await r.model.waitForHiys()
        let before = r.hiys.listCalls
        try await Task.sleep(for: .milliseconds(120))
        r.model.stopHiyPolling()
        XCTAssertEqual(r.hiys.listCalls, before)
    }

    // MARK: Direct hiys (W1, D-063)

    private func direct(
        _ direction: Hiy.Direction, with other: StellarAddress? = nil, key: String = "key-1", amount: String = "7", reason: String = "Lunch", settled: Bool = true
    ) -> DirectHiy {
        DirectHiy(id: DirectHiy.cardID(forKey: key), direction: direction, counterpart: other ?? stranger, amount: try! USDCAmount(parsing: amount),
                  reason: reason, createdAt: t0, settled: settled, txHash: settled ? String(repeating: "e", count: 64) : nil)
    }

    func testAHiyReceivedByAFreshWalletIsInTheConversationThatOpens() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.received, key: "from-david", amount: "10", reason: "vibes")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.count, 1)
        XCTAssertTrue(r.model.showsConversations)
        // The Mac has not selected anything yet (the default is the sample "Me" thread): what opens must be the real one.
        let opened = r.model.selectedConversation
        XCTAssertEqual(opened.id, r.model.hiyConversations[0].id)
        let shown = r.model.threads[opened.id] ?? []
        XCTAssertEqual(cards(r.model, in: opened.id).first?.direction, .received)
        XCTAssertEqual(cards(r.model, in: opened.id).first?.reason, "vibes")
        XCTAssertFalse(shown.isEmpty)
        XCTAssertEqual(r.model.selectedThread.count, shown.count, "the thread on screen is that conversation's thread")
    }

    func testAMoneyArrivalAfterTheFirstReadAnnouncesOnceAndOnlyForReceivedMoney() async throws {
        let r = try await rig()
        var arrivals: [Arrival] = []
        r.model.onArrival = { arrivals.append($0) }
        r.hiys.setDirect([direct(.received, key: "old")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertTrue(arrivals.isEmpty, "what was there when the app opened is not an arrival")
        r.hiys.setDirect([direct(.received, key: "old"), direct(.sent, key: "mine")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertTrue(arrivals.isEmpty, "money this wallet sent is not an arrival")
        r.hiys.setDirect([direct(.received, key: "old"), direct(.sent, key: "mine"), direct(.received, key: "new", amount: "12", reason: "vibes", settled: false)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertTrue(arrivals.isEmpty, "not settled yet: nothing has landed")
        r.hiys.setDirect([direct(.received, key: "old"), direct(.sent, key: "mine"), direct(.received, key: "new", amount: "12", reason: "vibes")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(arrivals.count, 1, "it landed")
        XCTAssertEqual(arrivals.first?.kind, .hiy)
        XCTAssertEqual(arrivals.first?.amount, "$12.00")
        XCTAssertEqual(arrivals.first?.reason, "vibes")
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(arrivals.count, 1, "reading it again does not announce again")
    }

    func testAHiyWaitingToBeAcceptedAnnouncesWhenItAppearsAfterTheFirstRead() async throws {
        let r = try await rig()
        var arrivals: [Arrival] = []
        r.model.onArrival = { arrivals.append($0) }
        r.hiys.set([])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.hiys.set([hiy(.received, state: .open, amount: "5")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(arrivals.map(\.amount), ["$5.00"])
    }

    func testAHiyThatCameStraightInIsAReceivedCardWithNothingToAccept() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.received)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        let card = try XCTUnwrap(cards(r.model, in: stranger.string).first)
        XCTAssertEqual(card.status, .received)
        XCTAssertEqual(card.direction, .received)
        XCTAssertEqual(card.amount.dollarsDisplay, "$7.00")
        XCTAssertEqual(card.reason, "Lunch")
        XCTAssertNil(card.claimID, "no escrow behind it")
        XCTAssertTrue(r.model.showsConversations)
    }

    func testAHiySentFromAnotherDeviceIsListedAsSent() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.sent)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(try XCTUnwrap(cards(r.model, in: stranger.string).first).status, .sent)
    }

    func testADirectHiyStillConfirmingShowsAsSending() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.sent, settled: false)])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(try XCTUnwrap(cards(r.model, in: stranger.string).first).status, .sending)
        XCTAssertFalse(r.model.walletHistory.contains { $0.id == "wallet-\(DirectHiy.cardID(forKey: "key-1"))" }, "nothing is in the history until it is confirmed")
    }

    func testTheCardThisMacSentIsNotDoubledWhenTheRelayListsIt() async throws {
        let r = try await rig()
        let other = Person(id: "ama", name: "Ama", tintKey: "Ama", address: stranger, isOnHiy: true)
        await pay(r.model, to: other)
        let flow = try XCTUnwrap(r.model.send)
        XCTAssertFalse(flow.recipient.route!.usesEscrow)
        let sent = await r.sender.hiys
        XCTAssertEqual(sent.count, 1)
        let key = flow.idempotencyKey
        r.hiys.setDirect([direct(.sent, with: stranger, key: key, amount: "12", reason: "Dinner")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        let all = (r.model.threads.values.flatMap { $0 }).compactMap { item -> HiyCard? in if case .hiy(let c) = item { c } else { nil } }
        XCTAssertEqual(all.filter { $0.id == DirectHiy.cardID(forKey: key) }.count, 1, "one card for one hiy")
        XCTAssertEqual(r.model.walletHistory.filter { $0.id == "wallet-\(DirectHiy.cardID(forKey: key))" }.count, 1, "one history line for one hiy")
    }

    func testAHiyThatArrivesAfterTheFirstReadReadsTheBalanceAgain() async throws {
        let r = try await rig(balance: "100")
        r.model.refreshBalance(); await r.model.waitForBalance()
        r.hiys.setDirect([]); r.model.refreshHiys(); await r.model.waitForHiys()
        r.balance.withLock { $0 = .success(try! USDCAmount(parsing: "107")) }
        r.hiys.setDirect([direct(.received, key: "new-1")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        await r.model.waitForBalance()
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$107.00")
    }

    func testTheHistoryHasAReceivedAndASentLineForDirectHiys() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.received, key: "a", amount: "5"), direct(.sent, key: "b", amount: "3")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        let amounts = Set(r.model.walletHistory.map(\.amountText))
        XCTAssertTrue(amounts.contains("+$5.00") && amounts.contains("−$3.00"), "\(amounts)")
    }
}

private struct HiysFakeBalance: BalanceReading {
    let result: Locked<Result<USDCAmount, BalanceError>>
    func balance(of holder: StellarAddress) async throws -> USDCAmount { try result.withLock { try $0.get() } }
}
