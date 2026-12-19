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
    public var copyToPasteboard: @MainActor @Sendable (String) -> Void
    public var openSystemSettings: @MainActor @Sendable () -> Void
    /// The picture of this Mac's user account (the one in System Settings), or nil. Not the iCloud picture.
    public var accountPicture: @MainActor @Sendable () -> NSImage?

    public init(
        balance: any BalanceReading,
        makeSendService: @escaping @Sendable (WalletDescriptor) async throws -> any SendService,
        copyToPasteboard: @escaping @MainActor @Sendable (String) -> Void,
        openSystemSettings: @escaping @MainActor @Sendable () -> Void,
        accountPicture: @escaping @MainActor @Sendable () -> NSImage? = { nil }
    ) {
        self.balance = balance
        self.makeSendService = makeSendService
        self.copyToPasteboard = copyToPasteboard
        self.openSystemSettings = openSystemSettings
        self.accountPicture = accountPicture
    }
}

public enum Route: Hashable, Sendable {
    case choosePayee
    case send
    case wallet
    case receive
    case settings
    /// The list of channels, for leaving a chat in the popover.
    case channels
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
    public var selectedChannelID = SampleData.me.id
    public private(set) var isExpanded = false
    /// Told when the user asks to expand or collapse; the app glue moves the popover and the window.
    public var onExpandedChanged: (@MainActor (Bool) -> Void)?

    // Data
    public var sampleDataOn = false
    public private(set) var threads = SampleData.initialThreads()
    public private(set) var walletHistory = SampleData.initialWalletHistory()
    public var split = SampleData.sundayLunchSplit()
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

    /// The user's own avatar: their Mac account picture when there is one, else the initial.
    public let accountPicture: NSImage?

    public init(machine: OnboardingMachine, services: MacServices) {
        self.machine = machine
        self.services = services
        self.accountPicture = services.accountPicture()
    }

    // MARK: Wallet

    public var descriptor: WalletDescriptor? { machine.state.descriptor }
    public var address: StellarAddress? { descriptor?.cAddress }
    public var displayName: String { machine.displayName ?? "Me" }
    public var avatarInitial: String { machine.displayName?.first.map { String($0).uppercased() } ?? "M" }

    public var channels: [Channel] { sampleDataOn ? SampleData.channels : [] }
    public var selectedChannel: Channel { SampleData.channels.first { $0.id == selectedChannelID } ?? SampleData.me }
    public var selectedThread: [ThreadItem] { threads[selectedChannelID] ?? [] }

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
            try? await Task.sleep(for: .milliseconds(1400))
            showingWalletReady = false
        }
        if case .ready = new { refreshBalance() }
    }

    // MARK: Navigation

    public func select(_ channel: Channel) {
        selectedChannelID = channel.id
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
            sendUnavailableReason = "Sending is off until your wallet is ready."
            return false
        }
        sendUnavailableReason = nil
        let channelID = SampleData.channel(for: person)?.id ?? selectedChannelID
        let flow = SendFlow(recipient: person, from: from, service: LazySendService(services: services, descriptor: descriptor), knownBalance: displayedBalance) {
            [weak self] status in self?.paymentProgressed(person: person, channelID: channelID, status: status)
        }
        send = flow
        pendingChannelID = channelID
        if path.last != .send { path.append(.send) }
        return true
    }

    private var pendingChannelID = SampleData.me.id

    private func paymentProgressed(person: Person, channelID: String, status: PaymentCard.Status) {
        guard let flow = send, let card = flow.card(status: status) else { return }
        var items = threads[channelID] ?? []
        if let index = items.firstIndex(where: { $0.id == card.id }) {
            items[index] = .payment(card)
        } else {
            items.append(.day(id: "day-\(card.id)", label: "Today"))
            items.append(.payment(card))
        }
        threads[channelID] = items
        switch status {
        case .sent:
            walletHistory.insert(
                WalletEntry(id: "wallet-\(card.id)", day: "Today", title: "To \(person.name)", detail: card.reason,
                            amountText: "−\(card.amount.dollarsDisplay)", tintKey: person.tintKey), at: 0)
            refreshBalance()
        case .failed:
            if case .failed(let failure) = flow.step, failure.reason == .offline { failedOffline = flow }
        default: break
        }
    }

    /// Leaves the send screens ("Done" or closing a failed payment).
    public func finishSend() {
        let channelID = pendingChannelID
        path.removeAll()
        if threads[channelID] != nil, SampleData.channels.contains(where: { $0.id == channelID }) {
            selectedChannelID = channelID
            sampleDataOn = sampleDataOn || channelID != SampleData.me.id
        }
        send = nil
    }

    /// The failed card's Retry.
    public func retryFailedPayment() {
        if let flow = send, case .failed = flow.step { flow.retry(); return }
        if let flow = failedOffline { flow.retry() }
    }

    /// A payment sent on this Mac that failed, for the thread's "1 hiy didn't send" footer.
    public func failedPaymentCount(in channelID: String) -> Int {
        (threads[channelID] ?? []).filter { if case .payment(let card) = $0, case .failed = card.status { return true } else { return false } }.count
    }

    // MARK: Sample interactions (local only)

    public func sendNote(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        threads[selectedChannelID, default: []].append(.text(id: "note-\(UUID().uuidString)", fromThem: false, text: trimmed))
    }

    public func acceptIncoming(id: String) { setIncoming(id: id, to: .accepted) }
    public func declineIncoming(id: String) { setIncoming(id: id, to: .declined) }

    private func setIncoming(id: String, to status: PaymentCard.Status) {
        guard var items = threads[selectedChannelID], let index = items.firstIndex(where: { $0.id == id }),
              case .payment(var card) = items[index], card.status == .incoming else { return }
        card.status = status
        items[index] = .payment(card)
        threads[selectedChannelID] = items
        if status == .accepted {
            walletHistory.insert(
                WalletEntry(id: "wallet-\(id)", day: "Today", title: "From \(card.counterpart)", detail: "\(card.reason) (sample)",
                            amountText: "+\(card.amount.dollarsDisplay)", tintKey: "Tobi"), at: 0)
        }
    }

    /// "Pay my $48.00" on the sample split: settles the sample bill only. No money moves.
    public func paySampleShare() {
        guard let index = split.shares.firstIndex(where: { $0.id == "you" && $0.state == .yourShare }) else { return }
        split.shares[index].state = .paid
        walletHistory.insert(
            WalletEntry(id: "wallet-split", day: "Today", title: "To \(split.title)", detail: "Your share (sample)",
                        amountText: "−\(split.shares[index].amount.dollarsDisplay)", tintKey: "Sunday lunch"), at: 0)
    }
}

/// Builds the real sender on first use, because that needs the passkey and the relay and is only wanted
/// when a payment is actually confirmed.
struct LazySendService: SendService {
    let services: MacServices
    let descriptor: WalletDescriptor?

    func send(intent: TransferIntent, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        guard let descriptor else { throw SendFailure(reason: .other, message: "Your wallet isn't ready yet.") }
        let service: any SendService
        do { service = try await services.makeSendService(descriptor) } catch {
            throw SendFailure(reason: .signingFailed, message: "Hiy couldn't open your passkey. Nothing was sent.")
        }
        return try await service.send(intent: intent, idempotencyKey: idempotencyKey)
    }
}
