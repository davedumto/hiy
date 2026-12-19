import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private final class FakePayments: PaymentsRepository, @unchecked Sendable {
    private let lock = NSLock()
    private var list: [Payment] = []
    private var listFails = false
    private var settleResults: [SendFailure?] = []
    private(set) var settleCalls: [(op: SettleOp, claimID: ClaimID)] = []
    private(set) var listCalls = 0
    var settleDelay: Duration?

    func set(_ payments: [Payment]) { lock.withLock { list = payments } }
    func failListing(_ fails: Bool) { lock.withLock { listFails = fails } }
    /// `nil` succeeds, a failure fails, in order; then success.
    func script(_ results: [SendFailure?]) { lock.withLock { settleResults = results } }

    func payments(for account: StellarAddress) async throws -> [Payment] {
        let (fails, payments) = lock.withLock { listCalls += 1; return (listFails, list) }
        if fails { throw URLError(.notConnectedToInternet) }
        return payments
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
    private(set) var payments: [OutgoingPayment] = []
    init(_ results: [Result<SendReceipt, SendFailure>]) { self.results = results }
    func send(_ payment: OutgoingPayment, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        payments.append(payment)
        return try (results.isEmpty ? .success(SendReceipt(txHash: String(repeating: "d", count: 64), confirmed: true)) : results.removeFirst()).get()
    }
}

@MainActor
final class AppModelPaymentsTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private let stranger = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xBB, count: 32))
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation
    private let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    private struct Rig {
        let model: AppModel
        let payments: FakePayments
        let sender: FakeSender
        let balance: Locked<Result<USDCAmount, BalanceError>>
        let notes: MemoryPaymentNotes
        let clock: Locked<Date>
    }

    private func rig(
        sends: [Result<SendReceipt, SendFailure>] = [], notes: MemoryPaymentNotes = MemoryPaymentNotes(), poll: Duration? = nil, balance: String = "100"
    ) async throws -> Rig {
        let descriptor = try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let balanceBox = Locked<Result<USDCAmount, BalanceError>>(.success(try USDCAmount(parsing: balance)))
        let payments = FakePayments()
        let sender = FakeSender(sends)
        let clock = Locked(t0)
        let model = AppModel(
            machine: machine,
            services: MacServices(
                balance: PaymentsFakeBalance(result: balanceBox), makeSendService: { _ in sender }, makePayments: { _ in payments },
                paymentNotes: notes, paymentPollInterval: poll, now: { clock.withLock { $0 } },
                copyToPasteboard: { _ in }, openSystemSettings: {}))
        return Rig(model: model, payments: payments, sender: sender, balance: balanceBox, notes: notes, clock: clock)
    }

    private func payment(
        _ direction: Payment.Direction = .received, from counterpart: StellarAddress? = nil, state: ClaimState = .open, amount: String = "12",
        id: ClaimID = .random(), reason: String = "Taxi from the airport", created: Date? = nil
    ) -> Payment {
        let created = created ?? t0
        return Payment(
            claimID: id, direction: direction, counterpart: counterpart ?? (direction == .received ? stranger : nil), amount: try! USDCAmount(parsing: amount),
            reason: reason, createdAt: created, expiresAt: created.addingTimeInterval(86_400), state: state)
    }

    private func cards(_ model: AppModel, in conversation: String) -> [PaymentCard] {
        (model.threads[conversation] ?? []).compactMap { if case .payment(let c) = $0 { c } else { nil } }
    }

    private func pay(_ model: AppModel, to person: Person, amount: String = "12") async {
        XCTAssertTrue(model.beginPayment(to: person))
        let flow = model.send!
        for c in amount { flow.entry.press(c == "." ? .point : .digit(Int(String(c))!)) }
        flow.amountNext(); flow.reason = "Dinner"; flow.reasonNext(); flow.confirm()
        await flow.waitUntilSettled()
    }

    // MARK: Incoming

    func testAnIncomingPaymentFromSomeoneNewGetsItsOwnConversationAndAnAcceptDeclineCard() async throws {
        let r = try await rig()
        XCTAssertFalse(r.model.showsConversations, "nothing to show yet")
        let incoming = payment()
        r.payments.set([incoming])
        r.model.refreshPayments(); await r.model.waitForPayments()

        XCTAssertTrue(r.model.showsConversations, "a real payment replaces the empty home even with sample data off")
        XCTAssertFalse(r.model.sampleDataOn)
        let conversation = try XCTUnwrap(r.model.paymentConversations.first)
        XCTAssertEqual(conversation.id, stranger.string)
        let card = try XCTUnwrap(cards(r.model, in: conversation.id).first)
        XCTAssertEqual(card.status, .incoming)
        XCTAssertEqual(card.direction, .received)
        XCTAssertEqual(card.amount.dollarsDisplay, "$12.00")
        XCTAssertEqual(card.reason, "Taxi from the airport")
        XCTAssertEqual(card.claimID, incoming.claimID)
        XCTAssertEqual(card.id, PaymentCard.id(for: incoming.claimID))
        XCTAssertFalse(card.isSample)
    }

    func testListingTwiceUpdatesTheCardInsteadOfAddingAnother() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.model.refreshPayments(); await r.model.waitForPayments()
        XCTAssertEqual(cards(r.model, in: stranger.string).count, 1)
        XCTAssertEqual(r.model.paymentConversations.count, 1)
    }

    func testAcceptReleasesThePaymentToTheRecipientAndRefreshesTheBalance() async throws {
        let r = try await rig(balance: "5")
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.balance.withLock { $0 = .success(try! USDCAmount(parsing: "17")) }
        r.payments.set([payment(state: .claimed, id: id)])

        r.model.acceptIncoming(id: PaymentCard.id(for: id))
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .working("Accepting"))
        await r.model.waitForSettlements(); await r.model.waitForPayments(); await r.model.waitForBalance()
        r.model.refreshPayments(); await r.model.waitForPayments()

        XCTAssertEqual(r.payments.settleCalls.map(\.op), [.accept])
        XCTAssertEqual(r.payments.settleCalls.first?.claimID, id)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .accepted)
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$17.00")
        XCTAssertEqual(r.model.walletHistory.first?.title, "From CCCCC…CCCC".replacingOccurrences(of: "CCCCC…CCCC", with: Person.known(address: stranger).name))
        XCTAssertEqual(r.model.walletHistory.first?.amountText, "+$12.00")
    }

    func testDeclineReturnsThePaymentToTheSender() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.model.declineIncoming(id: PaymentCard.id(for: id))
        await r.model.waitForSettlements()
        XCTAssertEqual(r.payments.settleCalls.map(\.op), [.decline])
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .declined)
        XCTAssertTrue(r.model.walletHistory.allSatisfy { !$0.id.contains(id.hex) }, "a declined payment never reached this wallet")
    }

    func testASecondTapWhileSettlingDoesNothing() async throws {
        let r = try await rig()
        r.payments.settleDelay = .milliseconds(50)
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.model.acceptIncoming(id: PaymentCard.id(for: id))
        r.model.acceptIncoming(id: PaymentCard.id(for: id))
        r.model.declineIncoming(id: PaymentCard.id(for: id))
        await r.model.waitForSettlements()
        XCTAssertEqual(r.payments.settleCalls.count, 1, "one passkey prompt, one transaction")
    }

    func testAFailedAcceptShowsTheReasonKeepsBothButtonsAndCanBeRetried() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.payments.script([SendFailure(reason: .offline, message: "You're offline. Try to accept again when you're back."), nil])
        r.model.refreshPayments(); await r.model.waitForPayments()

        r.model.acceptIncoming(id: PaymentCard.id(for: id)); await r.model.waitForSettlements()
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .incomingFailed("You're offline. Try to accept again when you're back."))
        XCTAssertTrue(r.model.walletHistory.isEmpty || r.model.walletHistory.allSatisfy { !$0.id.contains(id.hex) })

        r.model.acceptIncoming(id: PaymentCard.id(for: id)); await r.model.waitForSettlements()
        XCTAssertEqual(r.payments.settleCalls.count, 2)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .accepted)
    }

    func testAListingWhileAnAcceptIsInFlightDoesNotFlipTheCardBack() async throws {
        let r = try await rig()
        r.payments.settleDelay = .milliseconds(80)
        let id = ClaimID.random()
        r.payments.set([payment(id: id)])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.model.acceptIncoming(id: PaymentCard.id(for: id))
        r.model.applyPayments([payment(id: id)], now: t0)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .working("Accepting"))
        await r.model.waitForSettlements()
    }

    func testAnIncomingPaymentNobodyAcceptedInTimeIsShownAsExpired() async throws {
        let r = try await rig()
        r.model.applyPayments([payment(created: t0.addingTimeInterval(-90_000))], now: t0)
        XCTAssertEqual(cards(r.model, in: stranger.string).first?.status, .expired)
    }

    func testAcceptOnTheSampleCardNeverTouchesTheNetwork() async throws {
        let r = try await rig()
        r.model.sampleDataOn = true
        r.model.acceptIncoming(id: "sample-incoming-tobi")
        await r.model.waitForSettlements()
        XCTAssertTrue(r.payments.settleCalls.isEmpty)
        let status = (r.model.threads["me"] ?? []).compactMap { item -> PaymentCard.Status? in if case .payment(let c) = item { c.status } else { nil } }.first
        XCTAssertEqual(status, .accepted)
    }

    // MARK: Sending to someone not on Hiy

    func testPayingSomeoneNotOnHiyShowsWaitingWithTheRefundTimeAndLocksTheMoney() async throws {
        let expires = t0.addingTimeInterval(86_400)
        let r = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: expires))])
        await pay(r.model, to: SampleData.tobi)
        let sent = await r.sender.payments
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0].route, .phone("+2348012340001"), "Tobi is not on Hiy: the payment waits in the escrow for his phone")
        let card = try XCTUnwrap(cards(r.model, in: "tobi").first)
        XCTAssertEqual(card.status, .waiting(expiresAt: expires))
        XCTAssertEqual(card.id, PaymentCard.id(for: sent[0].claimID), "the card is the claim's card")
        XCTAssertEqual(card.claimID, sent[0].claimID)
        XCTAssertGreaterThan(r.payments.listCalls, 0, "the relay's list is read after a send to follow the payment")
    }

    func testTheRelaysListNamesTheRecipientFromTheNoteAndDoesNotDuplicateTheCard() async throws {
        let r = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: t0.addingTimeInterval(86_400)))])
        await pay(r.model, to: SampleData.tobi)
        let sent = await r.sender.payments
        // The relay lists a phone claim with no recipient address.
        r.payments.set([payment(.sent, state: .open, amount: "12", id: sent[0].claimID, reason: "Dinner")])
        r.model.refreshPayments(); await r.model.waitForPayments()
        let thread = cards(r.model, in: "tobi")
        XCTAssertEqual(thread.count, 1)
        XCTAssertEqual(thread[0].counterpart, "Tobi")
        XCTAssertEqual(thread[0].status, .waiting(expiresAt: t0.addingTimeInterval(86_400)))
        XCTAssertEqual(r.model.paymentConversations.count, 0, "Tobi's conversation is the sample one")
    }

    func testTheNoteSurvivesARestart() async throws {
        let notes = MemoryPaymentNotes()
        let first = try await rig(sends: [.success(SendReceipt(txHash: String(repeating: "e", count: 64), confirmed: true, expiresAt: t0.addingTimeInterval(86_400)))], notes: notes)
        await pay(first.model, to: SampleData.ama)
        let sent = await first.sender.payments

        let second = try await rig(notes: notes)
        second.payments.set([payment(.sent, id: sent[0].claimID, reason: "Dinner")])
        second.model.refreshPayments(); await second.model.waitForPayments()
        XCTAssertEqual(cards(second.model, in: "ama").first?.counterpart, "Ama")
    }

    func testAPhonePaymentThisMacHasNoNoteForIsNamedSomeone() async throws {
        let r = try await rig()
        r.model.applyPayments([payment(.sent)], now: t0)
        let conversation = try XCTUnwrap(r.model.paymentConversations.first)
        XCTAssertEqual(conversation.title, "Someone")
        XCTAssertEqual(cards(r.model, in: conversation.id).first?.status, .waiting(expiresAt: t0.addingTimeInterval(86_400)))
    }

    /// The claim's words (D-050) are only for money held for someone who is not on Hiy: a sent payment with no account behind it.
    func testOnlyAPaymentHeldForAPhoneIsMarkedForANonUser() async throws {
        let r = try await rig()
        r.model.applyPayments([payment(.sent)], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.paymentConversations[0].id).first?.heldForNonUser, true)

        let toAnAccount = try await rig()
        let account = SampleData.address(for: "someone-on-hiy")
        toAnAccount.model.applyPayments(
            [Payment(claimID: .random(), direction: .sent, counterpart: account, amount: try USDCAmount(parsing: "12"), reason: "Taxi",
                     createdAt: t0, expiresAt: t0.addingTimeInterval(86_400), state: .open)], now: t0)
        XCTAssertEqual(cards(toAnAccount.model, in: toAnAccount.model.paymentConversations[0].id).first?.heldForNonUser, false)

        let incoming = try await rig()
        incoming.model.applyPayments([payment(.received)], now: t0)
        XCTAssertEqual(cards(incoming.model, in: incoming.model.paymentConversations[0].id).first?.heldForNonUser, false)
    }

    // MARK: Expiry and refund

    func testAnUnclaimedPaymentIsRefundedAndTheBalanceIsReadAgain() async throws {
        let r = try await rig(balance: "87.5")
        let id = ClaimID.random()
        let open = payment(.sent, id: id)
        r.model.applyPayments([open], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.paymentConversations[0].id).first?.status, .waiting(expiresAt: open.expiresAt))

        // The 24 hours are over; the relay has not refunded yet.
        let late = t0.addingTimeInterval(86_400 + 5)
        r.model.applyPayments([open], now: late)
        XCTAssertEqual(cards(r.model, in: r.model.paymentConversations[0].id).first?.status, .refunding)

        // The refund landed: "Not claimed. $12.00 is back with you", and the balance is read again.
        r.balance.withLock { $0 = .success(try! USDCAmount(parsing: "99.5")) }
        r.model.applyPayments([payment(.sent, state: .refunded, id: id)], now: late)
        await r.model.waitForBalance()
        let card = try XCTUnwrap(cards(r.model, in: r.model.paymentConversations[0].id).first)
        XCTAssertEqual(card.status, .notClaimed)
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$99.50")
        XCTAssertEqual(r.model.walletHistory.prefix(2).map(\.amountText), ["+$12.00", "−$12.00"], "out and back, so the history adds up")
    }

    func testADeclineBySomeoneElseReturnsTheMoneyAndSaysSo() async throws {
        let r = try await rig()
        let id = ClaimID.random()
        r.model.applyPayments([payment(.sent, id: id)], now: t0)
        r.model.applyPayments([payment(.sent, state: .declined, id: id)], now: t0)
        XCTAssertEqual(cards(r.model, in: r.model.paymentConversations[0].id).first?.status, .declined)
    }

    func testTheBalanceIsNotReadAgainWhenNothingChangedHands() async throws {
        let r = try await rig()
        let open = payment(.sent)
        r.model.applyPayments([open], now: t0)
        r.model.applyPayments([open], now: t0.addingTimeInterval(60))
        XCTAssertEqual(r.model.balance, .unknown, "no payment changed state: no balance read was started")
    }

    // MARK: Failure and offline

    func testAFailedSendChangesNothingAndOffersARetryWithTheSameClaim() async throws {
        let failure = SendFailure(reason: .other, message: "The payment didn't go through. Try again.")
        let r = try await rig(sends: [.failure(failure)])
        r.model.refreshBalance(); await r.model.waitForBalance()
        let before = r.model.displayedBalance
        await pay(r.model, to: SampleData.tobi)
        XCTAssertEqual(r.model.failedPaymentCount(in: "tobi"), 1)
        XCTAssertEqual(r.model.displayedBalance, before, "a failed send does not change the balance")
        XCTAssertTrue(r.model.walletHistory.allSatisfy { !$0.title.hasPrefix("To Tobi") || $0.id == "w1" })

        r.model.retryFailedPayment()
        await r.model.send?.waitUntilSettled()
        let sent = await r.sender.payments
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent[0].claimID, sent[1].claimID, "the retry names the same claim, so the contract can refuse a double payment")
        XCTAssertEqual(r.model.failedPaymentCount(in: "tobi"), 0)
        XCTAssertEqual(cards(r.model, in: "tobi").count, 1)
    }

    func testAFailedListingKeepsWhatWasShown() async throws {
        let r = try await rig()
        r.payments.set([payment()])
        r.model.refreshPayments(); await r.model.waitForPayments()
        r.payments.failListing(true)
        r.model.refreshPayments(); await r.model.waitForPayments()
        XCTAssertEqual(cards(r.model, in: stranger.string).count, 1)
    }

    // MARK: Polling

    func testPollingFollowsTheRelayUntilItIsStopped() async throws {
        let r = try await rig(poll: .milliseconds(20))
        await r.model.onboardingStateChanged(from: .launching, to: .ready(try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: t0)))
        try await Task.sleep(for: .milliseconds(150))
        r.model.stopPaymentPolling()
        let calls = r.payments.listCalls
        XCTAssertGreaterThan(calls, 2, "it asked more than once")
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(r.payments.listCalls, calls, "and stopped asking")
    }

    func testPollingSkipsTheRelayWhileOffline() async throws {
        let r = try await rig(poll: .milliseconds(20))
        r.model.setOnline(false)
        await r.model.onboardingStateChanged(from: .launching, to: .ready(try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: t0)))
        await r.model.waitForPayments()
        let before = r.payments.listCalls
        try await Task.sleep(for: .milliseconds(120))
        r.model.stopPaymentPolling()
        XCTAssertEqual(r.payments.listCalls, before)
    }
}

private struct PaymentsFakeBalance: BalanceReading {
    let result: Locked<Result<USDCAmount, BalanceError>>
    func balance(of holder: StellarAddress) async throws -> USDCAmount { try result.withLock { try $0.get() } }
}
