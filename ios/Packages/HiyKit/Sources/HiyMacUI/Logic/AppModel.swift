import AppKit
import Foundation
import HiyCore
import HiyOnboarding
import HiyStellar
import Observation

public protocol BalanceReading: Sendable {
    func balance(of holder: StellarAddress) async throws -> USDCAmount
}

extension USDCBalanceReader: BalanceReading {}

/// What the app model needs from the outside world, so tests can replace every part.
public struct MacServices: Sendable {
    public var balance: any BalanceReading
    /// Builds the sender for this wallet (needs the passkey, so it can fail).
    public var makeSendService: @Sendable (WalletDescriptor) async throws -> any SendService
    /// The wallet's escrowed payments: listing from the relay, accepting and declining with the passkey.
    public var makePayments: @Sendable (WalletDescriptor) -> any PaymentsRepository
    public var paymentNotes: any PaymentNotesStore
    /// How often the relay is asked for payment changes (incoming payments, expiries). `nil`: not at all (tests).
    public var paymentPollInterval: Duration?
    public var now: @Sendable () -> Date
    public var copyToPasteboard: @MainActor @Sendable (String) -> Void
    public var openSystemSettings: @MainActor @Sendable () -> Void
    /// The picture of this Mac's user account (the one in System Settings), or nil. Not the iCloud picture.
    public var accountPicture: @MainActor @Sendable () -> NSImage?
    /// The name of this Mac's user account, or nil. When there is one, onboarding uses it and does not ask (D-045).
    public var accountName: @MainActor @Sendable () -> String?
    /// Where this Mac's wallet key lives, for the Settings text (D-047).
    public var passkeyKind: PasskeyKind
    /// How long "Your wallet is ready" stays up before the name question (or the home, when the name is already known).
    public var readyScreenDuration: Duration

    public init(
        balance: any BalanceReading,
        makeSendService: @escaping @Sendable (WalletDescriptor) async throws -> any SendService,
        makePayments: @escaping @Sendable (WalletDescriptor) -> any PaymentsRepository = { _ in NoPayments() },
        paymentNotes: any PaymentNotesStore = MemoryPaymentNotes(),
        paymentPollInterval: Duration? = nil,
        now: @escaping @Sendable () -> Date = { Date() },
        copyToPasteboard: @escaping @MainActor @Sendable (String) -> Void,
        openSystemSettings: @escaping @MainActor @Sendable () -> Void,
        accountPicture: @escaping @MainActor @Sendable () -> NSImage? = { nil },
        accountName: @escaping @MainActor @Sendable () -> String? = { nil },
        passkeyKind: PasskeyKind = .software,
        readyScreenDuration: Duration = .milliseconds(1400)
    ) {
        self.balance = balance
        self.makeSendService = makeSendService
        self.makePayments = makePayments
        self.paymentNotes = paymentNotes
        self.paymentPollInterval = paymentPollInterval
        self.now = now
        self.copyToPasteboard = copyToPasteboard
        self.openSystemSettings = openSystemSettings
        self.accountPicture = accountPicture
        self.accountName = accountName
        self.passkeyKind = passkeyKind
        self.readyScreenDuration = readyScreenDuration
    }
}

public enum Route: Hashable, Sendable {
    case choosePayee
    case send
    case wallet
    case receive
    case settings
    /// The list of conversations, for leaving a chat in the popover.
    case conversations
    /// A screen of the design that has no backend yet (add money, cash out, recovery...). Local sample text only.
    case info(String)
}

public enum BalanceState: Equatable, Sendable {
    case unknown
    case loading
    case loaded(USDCAmount)
    /// The read failed (offline, RPC down). The last known value is kept in `AppModel.lastBalance`.
    case failed
}

/// Everything the popover and the expanded window show, in one place: they are two views of one model, so
/// expanding or collapsing never loses a draft, a thread or a payment in flight.
@MainActor @Observable
public final class AppModel {
    public let machine: OnboardingMachine
    private let services: MacServices

    // Navigation
    public var path: [Route] = []
    public var selectedConversationID = SampleData.me.id
    public private(set) var isExpanded = false
    /// Told when the user asks to expand or collapse; the app glue moves the popover and the window.
    public var onExpandedChanged: (@MainActor (Bool) -> Void)?

    /// How tall the dropdown is right now (D-044). Screens report what they need; the menu bar controller resizes the panel.
    public private(set) var popoverHeight: CGFloat = PopoverMetrics.maxHeight
    public var onPopoverHeightChanged: (@MainActor (CGFloat) -> Void)?

    /// A screen says how much content it has (`nil`: it does not measure itself and takes the full height).
    public func popoverWantsContentHeight(_ wanted: CGFloat?) {
        let height = PopoverMetrics.height(forContent: wanted)
        guard abs(height - popoverHeight) >= 1 else { return }
        popoverHeight = height
        onPopoverHeightChanged?(height)
    }

    // Data
    public var sampleDataOn = false
    public private(set) var threads = SampleData.initialThreads()
    /// Entries of the local sample history and of direct transfers, newest first.
    private var localWalletHistory = SampleData.initialWalletHistory()
    /// Entries for the escrowed payments, rebuilt from the relay's list each time it changes.
    private var paymentWalletHistory: [WalletEntry] = []
    /// Conversations that exist because of real payments (a phone number, an account address) and are not in the sample set.
    public private(set) var paymentConversations: [Conversation] = []
    public var hiyve = SampleData.sundayLunchHiyve()
    public private(set) var balance: BalanceState = .unknown
    public private(set) var lastBalance: USDCAmount?
    public private(set) var isOnline = true
    /// The send in progress or just finished, shown by the send screens.
    public private(set) var send: SendFlow?
    public private(set) var sendUnavailableReason: String?
    /// The "Your wallet is ready" screen (O5) is shown for a moment between setup and the name question.
    public private(set) var showingWalletReady = false

    private var balanceTask: Task<Void, Never>?
    private var failedOffline: SendFlow?
    private var paymentsTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?
    private var settlementTasks: [String: Task<Void, Never>] = [:]
    private var repository: (any PaymentsRepository)?
    private var notes: [String: RecipientNote]
    /// The state each payment was last seen in, to notice when the balance must be read again.
    private var seenStates: [ClaimID: ClaimState] = [:]

    /// The user's own avatar: their Mac account picture when there is one, else the initial.
    public let accountPicture: NSImage?

    public init(machine: OnboardingMachine, services: MacServices) {
        self.machine = machine
        self.services = services
        self.accountPicture = services.accountPicture()
        self.notes = services.paymentNotes.load()
    }

    // MARK: Wallet

    public var descriptor: WalletDescriptor? { machine.state.descriptor }
    public var address: StellarAddress? { descriptor?.cAddress }
    public var passkeyKind: PasskeyKind { services.passkeyKind }
    public var displayName: String { machine.displayName ?? Copy.text("common.me") }
    public var avatarInitial: String { machine.displayName?.first.map { String($0).uppercased() } ?? "M" }

    /// The sample conversations while "Sample data" is on, then the conversations real payments created.
    public var conversations: [Conversation] { (sampleDataOn ? SampleData.conversations : []) + paymentConversations }
    /// True when the sidebar and the conversation view have something to show.
    public var showsConversations: Bool { sampleDataOn || !paymentConversations.isEmpty }
    public var selectedConversation: Conversation {
        let all = SampleData.conversations + paymentConversations
        return all.first { $0.id == selectedConversationID } ?? paymentConversations.first ?? SampleData.me
    }
    public var walletHistory: [WalletEntry] { paymentWalletHistory + localWalletHistory }
    public var selectedThread: [ThreadItem] { threads[selectedConversationID] ?? [] }

    /// Balance for display: the value just read, or the last one while a new read runs or fails.
    public var displayedBalance: USDCAmount? {
        if case .loaded(let value) = balance { return value }
        return lastBalance
    }

    public func refreshBalance() {
        guard let address, balanceTask == nil else { return }
        balance = .loading
        balanceTask = Task {
            let result: Result<USDCAmount, any Error>
            do { result = .success(try await services.balance.balance(of: address)) } catch { result = .failure(error) }
            switch result {
            case .success(let value):
                lastBalance = value
                balance = .loaded(value)
            case .failure:
                balance = .failed
            }
            balanceTask = nil
        }
    }

    public func waitForBalance() async { await balanceTask?.value }

    public func copyAddress() {
        guard let address else { return }
        services.copyToPasteboard(address.string)
    }

    public func openSystemSettings() { services.openSystemSettings() }

    // MARK: Onboarding

    /// Called as the machine changes state. Shows the "ready" screen once, on the way to the name question.
    public func onboardingStateChanged(from old: OnboardingState, to new: OnboardingState) async {
        if case .savingDescriptor = old, case .askName = new {
            showingWalletReady = true
            try? await Task.sleep(for: services.readyScreenDuration)
            showingWalletReady = false
        }
        // The Mac account already has a name, so the name question is not asked; it is asked only when there is none (D-045).
        if case .askName = new, let name = services.accountName()?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            machine.submitName(name)
        }
        if case .ready = new {
            refreshBalance()
            refreshPayments()
            startPaymentPolling()
        }
    }

    // MARK: Navigation

    public func select(_ conversation: Conversation) {
        selectedConversationID = conversation.id
        path.removeAll()
    }

    public func push(_ route: Route) { path.append(route) }

    public func pop() { if !path.isEmpty { path.removeLast() } }

    public func popToRoot() { path.removeAll() }

    public func setExpanded(_ expanded: Bool) {
        guard expanded != isExpanded else { return }
        isExpanded = expanded
        onExpandedChanged?(expanded)
    }

    public func setOnline(_ online: Bool) {
        guard online != isOnline else { return }
        isOnline = online
        if online {
            refreshBalance()
            refreshPayments()
            // "Payments send when you're back": a payment that failed only for lack of network goes again.
            if let flow = failedOffline, case .failed(let failure) = flow.step, failure.reason == .offline {
                failedOffline = nil
                flow.retry()
            }
        }
    }

    // MARK: Sending

    /// Starts a payment to `person`. Fails closed: no wallet, or a wallet the relay contradicted, sends nothing.
    @discardableResult
    public func beginPayment(to person: Person) -> Bool {
        guard machine.canSend, let from = address else {
            sendUnavailableReason = Copy.text("error.hiy.notReady")
            return false
        }
        sendUnavailableReason = nil
        let conversationID = conversationID(for: person)
        let flow = SendFlow(recipient: person, from: from, service: LazySendService(services: services, descriptor: descriptor), knownBalance: displayedBalance) {
            [weak self] status in self?.paymentProgressed(person: person, conversationID: conversationID, status: status)
        }
        send = flow
        pendingConversationID = conversationID
        if path.last != .send { path.append(.send) }
        return true
    }

    private var pendingConversationID = SampleData.me.id

    private func paymentProgressed(person: Person, conversationID: String, status: PaymentCard.Status) {
        guard let flow = send, let card = flow.card(status: status) else { return }
        ensureConversation(conversationID, for: person)
        if status == .sending, flow.recipient.route?.usesEscrow == true { remember(person, for: flow.claimID) }
        var items = threads[conversationID] ?? []
        if let index = items.firstIndex(where: { $0.id == card.id }) {
            items[index] = .payment(card)
        } else {
            items.append(.day(id: "day-\(card.id)", label: Copy.text("common.today")))
            items.append(.payment(card))
        }
        threads[conversationID] = items
        switch status {
        case .waiting:
            // The money is locked in the escrow: the balance dropped now, and the list from the relay adds the history line.
            refreshBalance()
            refreshPayments()
        case .sent:
            localWalletHistory.insert(
                WalletEntry(id: "wallet-\(card.id)", day: Copy.text("common.today"), title: Copy.text("balance.history.to", ["name": person.name]), detail: card.reason,
                            amountText: "−\(card.amount.dollarsDisplay)", tintKey: person.tintKey), at: 0)
            refreshBalance()
        case .failed:
            if case .failed(let failure) = flow.step, failure.reason == .offline { failedOffline = flow }
        default: break
        }
    }

    /// Leaves the send screens ("Done" or closing a failed payment).
    public func finishSend() {
        let conversationID = pendingConversationID
        path.removeAll()
        if threads[conversationID] != nil, SampleData.conversations.contains(where: { $0.id == conversationID }) {
            selectedConversationID = conversationID
            sampleDataOn = sampleDataOn || conversationID != SampleData.me.id
        }
        else if paymentConversations.contains(where: { $0.id == conversationID }) {
            selectedConversationID = conversationID
        }
        send = nil
    }

    /// The failed card's Retry.
    public func retryFailedPayment() {
        if let flow = send, case .failed = flow.step { flow.retry(); return }
        if let flow = failedOffline { flow.retry() }
    }

    /// A payment sent on this Mac that failed, for the thread's "1 hiy didn't send" footer.
    public func failedPaymentCount(in conversationID: String) -> Int {
        (threads[conversationID] ?? []).filter { if case .payment(let card) = $0, case .failed = card.status { return true } else { return false } }.count
    }

    // MARK: Sample interactions (local only)

    public func sendNote(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        threads[selectedConversationID, default: []].append(.text(id: "note-\(UUID().uuidString)", fromThem: false, text: trimmed))
    }

    public func acceptIncoming(id: String) { settleIncoming(id: id, op: .accept) }
    public func declineIncoming(id: String) { settleIncoming(id: id, op: .decline) }

    /// Waits for accepts and declines in progress (tests, and a clean shutdown).
    public func waitForSettlements() async {
        for task in Array(settlementTasks.values) { await task.value }
    }

    private func settleIncoming(id: String, op: SettleOp) {
        guard let (conversationID, index, card) = findCard(id), settlementTasks[id] == nil else { return }
        switch card.status {
        case .incoming, .incomingFailed: break
        default: return
        }
        guard !card.isSample, let claimID = card.claimID else {
            setIncoming(id: id, to: op == .accept ? .accepted : .declined)
            return
        }
        guard let account = address else { return }
        setCard(conversationID, index, status: .working(Copy.text(op == .accept ? "hiy.card.accepting" : "hiy.card.declining")))
        let repository = paymentsRepository()
        settlementTasks[id] = Task {
            var failure: SendFailure?
            do throws(SendFailure) { try await repository?.settle(op, claimID: claimID, as: account) } catch { failure = error }
            settlementTasks[id] = nil
            if let failure {
                if let (conversationID, index, _) = findCard(id) { setCard(conversationID, index, status: .incomingFailed(failure.message)) }
                return
            }
            if let (conversationID, index, _) = findCard(id) { setCard(conversationID, index, status: op == .accept ? .accepted : .declined) }
            refreshBalance()
            refreshPayments()
        }
    }

    private func findCard(_ id: String) -> (conversation: String, index: Int, card: PaymentCard)? {
        for (conversationID, items) in threads {
            if let index = items.firstIndex(where: { $0.id == id }), case .payment(let card) = items[index] { return (conversationID, index, card) }
        }
        return nil
    }

    private func setCard(_ conversationID: String, _ index: Int, status: PaymentCard.Status) {
        guard var items = threads[conversationID], index < items.count, case .payment(var card) = items[index] else { return }
        card.status = status
        items[index] = .payment(card)
        threads[conversationID] = items
    }

    private func setIncoming(id: String, to status: PaymentCard.Status) {
        guard let (conversationID, index, card) = findCard(id), card.status == .incoming else { return }
        setCard(conversationID, index, status: status)
        if status == .accepted {
            localWalletHistory.insert(
                WalletEntry(id: "wallet-\(id)", day: Copy.text("common.today"), title: Copy.text("balance.history.from", ["name": card.counterpart]), detail: card.reason + Copy.text("common.sample.suffix"),
                            amountText: "+\(card.amount.dollarsDisplay)", tintKey: "Tobi"), at: 0)
        }
    }

    // MARK: Payments from the relay

    private func paymentsRepository() -> (any PaymentsRepository)? {
        if repository == nil, let descriptor { repository = services.makePayments(descriptor) }
        return repository
    }

    /// Asks the relay for the wallet's payments and updates the threads, the wallet history and, when a payment changed
    /// hands, the balance. A failed read (offline) leaves everything as it was.
    public func refreshPayments() {
        guard let account = address, paymentsTask == nil, let repository = paymentsRepository() else { return }
        paymentsTask = Task {
            let payments = try? await repository.payments(for: account)
            paymentsTask = nil
            if let payments { applyPayments(payments, now: services.now()) }
        }
    }

    public func waitForPayments() async { await paymentsTask?.value }

    private func startPaymentPolling() {
        guard pollTask == nil, let interval = services.paymentPollInterval else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let self else { return }
                if self.isOnline { self.refreshPayments() }
            }
        }
    }

    public func stopPaymentPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    /// Shows `payments` in the threads: one card per payment, in the conversation of the person on the other side. Cards the
    /// user is acting on (accepting, declining) are left alone until that finishes.
    public func applyPayments(_ payments: [Payment], now: Date) {
        var balanceChanged = false
        for payment in payments.reversed() {
            let person = person(for: payment)
            let conversationID = conversationID(for: person)
            ensureConversation(conversationID, for: person)
            let cardID = PaymentCard.id(for: payment.claimID)
            let status = payment.cardStatus(now: now)
            let card = PaymentCard(
                id: cardID, direction: payment.direction == .sent ? .sent : .received, counterpart: person.name, amount: payment.amount,
                reason: payment.reason, status: status, isSample: false, claimID: payment.claimID,
                heldForNonUser: payment.direction == .sent && payment.counterpart == nil)
            var items = threads[conversationID] ?? []
            if let index = items.firstIndex(where: { $0.id == cardID }) {
                if case .payment(let existing) = items[index], case .working = existing.status { continue }
                items[index] = .payment(card)
            } else {
                items.append(.day(id: "day-\(cardID)", label: DayLabel.text(for: payment.createdAt, now: now)))
                items.append(.payment(card))
            }
            threads[conversationID] = items
            if let seen = seenStates[payment.claimID], seen != payment.state { balanceChanged = true }
            seenStates[payment.claimID] = payment.state
        }
        paymentWalletHistory = payments.flatMap { walletEntries(for: $0, now: now) }
        if balanceChanged { refreshBalance() }
    }

    private func walletEntries(for payment: Payment, now: Date) -> [WalletEntry] {
        let person = person(for: payment)
        let day = DayLabel.text(for: payment.createdAt, now: now)
        let id = "wallet-\(payment.claimID.hex)"
        let amount = payment.amount.dollarsDisplay
        switch (payment.direction, payment.state) {
        case (.sent, .open):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: Copy.text("balance.history.waiting", ["reason": payment.reason]), amountText: "−\(amount)", tintKey: person.tintKey)]
        case (.sent, .claimed):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: payment.reason, amountText: "−\(amount)", tintKey: person.tintKey)]
        case (.sent, .declined), (.sent, .refunded):
            // Out and back: both lines, so the history adds up to the balance.
            let back = payment.state == .declined ? Copy.text("balance.history.declinedBy", ["name": person.name]) : Copy.text("balance.history.notClaimed")
            return [
                WalletEntry(id: "\(id)-back", day: day, title: Copy.text("balance.history.backFrom", ["name": person.name]), detail: back, amountText: "+\(amount)", tintKey: person.tintKey),
                WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: payment.reason, amountText: "−\(amount)", tintKey: person.tintKey),
            ]
        case (.received, .claimed):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.from", ["name": person.name]), detail: payment.reason, amountText: "+\(amount)", tintKey: person.tintKey)]
        case (.received, _):
            return []
        }
    }

    // MARK: People and conversations behind payments

    private func conversationID(for person: Person) -> String { SampleData.conversation(for: person)?.id ?? person.id }

    /// Adds the conversation of a person who is not in the sample set, once.
    private func ensureConversation(_ conversationID: String, for person: Person) {
        guard !SampleData.conversations.contains(where: { $0.id == conversationID }), !paymentConversations.contains(where: { $0.id == conversationID }) else { return }
        paymentConversations.append(Conversation(id: conversationID, title: person.name, subtitle: Copy.text("home.thread.subtitle.person"), kind: .face, tintKey: person.tintKey, person: person))
    }

    private func remember(_ person: Person, for claimID: ClaimID) {
        notes[claimID.hex] = RecipientNote(personID: person.id, name: person.name, tintKey: person.tintKey, phone: person.phone)
        services.paymentNotes.save(notes)
    }

    /// The person on the other side of a payment: a sample person with that address, the name remembered when it was sent,
    /// or just the address.
    private func person(for payment: Payment) -> Person {
        if let counterpart = payment.counterpart, let sample = SampleData.people.first(where: { $0.address == counterpart }) { return sample }
        if let note = notes[payment.claimID.hex] {
            if let sample = SampleData.people.first(where: { $0.id == note.personID }) { return sample }
            return Person(id: note.personID, name: note.name, tintKey: note.tintKey, address: payment.counterpart, phone: note.phone, isOnHiy: payment.counterpart != nil)
        }
        if let counterpart = payment.counterpart { return .known(address: counterpart) }
        // One conversation for every phone payment this Mac has no note for (sent from another device).
        return Person(id: "phone-unknown", name: Copy.text("balance.history.someone"), tintKey: "Cash", address: nil)
    }

    /// "Pay my $48.00" on the sample hiyve: settles the sample bill only. No money moves.
    public func paySampleShare() {
        guard let index = hiyve.shares.firstIndex(where: { $0.id == "you" && $0.state == .yourShare }) else { return }
        hiyve.shares[index].state = .paid
        localWalletHistory.insert(
            WalletEntry(id: "wallet-hiyve", day: Copy.text("common.today"), title: Copy.text("balance.history.to", ["name": hiyve.title]), detail: Copy.text("hiyve.card.share") + Copy.text("common.sample.suffix"),
                        amountText: "−\(hiyve.shares[index].amount.dollarsDisplay)", tintKey: "Sunday lunch"), at: 0)
    }
}

/// Builds the real sender on first use, because that needs the passkey and the relay and is only wanted
/// when a payment is actually confirmed.
struct LazySendService: SendService {
    let services: MacServices
    let descriptor: WalletDescriptor?

    func send(_ payment: OutgoingPayment, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        guard let descriptor else { throw SendFailure(reason: .other, message: Copy.text("error.hiy.notReadyShort")) }
        let service: any SendService
        do { service = try await services.makeSendService(descriptor) } catch {
            throw SendFailure(reason: .signingFailed, message: Copy.text("error.hiy.passkeyOpen"))
        }
        return try await service.send(payment, idempotencyKey: idempotencyKey)
    }
}
