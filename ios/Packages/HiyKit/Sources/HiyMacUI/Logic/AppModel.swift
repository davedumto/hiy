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
    /// The wallet's escrowed hiys: listing from the relay, accepting and declining with the passkey.
    public var makeHiys: @Sendable (WalletDescriptor) -> any HiysRepository
    public var hiyNotes: any HiyNotesStore
    /// Voice notes, under the same session as asks (D-079).
    public var makeVoice: @Sendable (WalletDescriptor) -> any VoiceRepository
    /// The microphone and the speaker. Replaceable so tests need neither.
    public var makeVoiceRecorder: @MainActor @Sendable () -> any VoiceRecorder
    public var makeVoicePlayer: @MainActor @Sendable () -> any VoicePlayer
    /// Profile pictures people chose to share (D-120), under the same session as asks.
    public var makeAvatars: @Sendable (WalletDescriptor) -> any AvatarsRepository
    /// Asks, under a session the wallet's passkey opens (D-077, D-078).
    public var makeAsks: @Sendable (WalletDescriptor) -> any AsksRepository
    /// Hiyves and bills, under the same session as asks (D-091).
    public var makeHiyves: @Sendable (WalletDescriptor) -> any HiyvesRepository
    /// Tags and test money (D-064).
    public var makeDirectory: @Sendable (WalletDescriptor) -> any DirectoryService
    public var preferences: any PreferencesStore
    /// The people this Mac has hiy'd, kept on this Mac only (W16).
    public var faces: any FacesStore
    /// How often the relay is asked for hiy changes (incoming hiys, expiries). `nil`: not at all (tests).
    public var hiyPollInterval: Duration?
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
        makeHiys: @escaping @Sendable (WalletDescriptor) -> any HiysRepository = { _ in NoHiys() },
        hiyNotes: any HiyNotesStore = MemoryHiyNotes(),
        makeAsks: @escaping @Sendable (WalletDescriptor) -> any AsksRepository = { _ in NoAsks() },
        makeHiyves: @escaping @Sendable (WalletDescriptor) -> any HiyvesRepository = { _ in NoHiyves() },
        makeVoice: @escaping @Sendable (WalletDescriptor) -> any VoiceRepository = { _ in NoVoice() },
        makeAvatars: @escaping @Sendable (WalletDescriptor) -> any AvatarsRepository = { _ in NoAvatars() },
        makeVoiceRecorder: @escaping @MainActor @Sendable () -> any VoiceRecorder = { AVVoiceRecorder() },
        makeVoicePlayer: @escaping @MainActor @Sendable () -> any VoicePlayer = { AVVoicePlayer() },
        makeDirectory: @escaping @Sendable (WalletDescriptor) -> any DirectoryService = { _ in NoDirectory() },
        preferences: any PreferencesStore = MemoryPreferences(),
        faces: any FacesStore = MemoryFaces(),
        hiyPollInterval: Duration? = nil,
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
        self.makeHiys = makeHiys
        self.hiyNotes = hiyNotes
        self.makeAsks = makeAsks
        self.makeHiyves = makeHiyves
        self.makeVoice = makeVoice
        self.makeAvatars = makeAvatars
        self.makeVoiceRecorder = makeVoiceRecorder
        self.makeVoicePlayer = makeVoicePlayer
        self.makeDirectory = makeDirectory
        self.preferences = preferences
        self.faces = faces
        self.hiyPollInterval = hiyPollInterval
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
    /// Starting a hiyve: a name and who is in it.
    case newHiyve
    /// Sharing a bill in the hiyve with this id.
    case shareBill(String)
    /// Choosing which member of a hiyve to hiy (`asking: false`) or ask (`asking: true`).
    case hiyveMember(String, asking: Bool)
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
/// expanding or collapsing never loses a draft, a thread or a hiy in flight.
@MainActor @Observable
public final class AppModel {
    public let machine: OnboardingMachine
    let services: MacServices

    // Navigation
    public var path: [Route] = []
    public var selectedConversationID = SampleData.me.id
    /// The dropdown opens on the list of chats; a thread is on screen only after one was chosen (and until its back button).
    public private(set) var threadOpen = false
    /// What the person chooser is for: the Hiy button of the home screen opens it for a hiy, the Ask button for an ask.
    public private(set) var payeeMode: SendFlow.Mode = .hiy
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
    /// Sample conversations and history are loaded into `threads` and the wallet history only while this is on (debug builds),
    /// and taken out again when it goes off, so a real wallet never shows a made-up "Tobi hiy'd you".
    public var sampleDataOn = false { didSet { if sampleDataOn != oldValue { sampleDataOn ? seedSampleData() : clearSampleData() } } }
    public internal(set) var threads: [String: [ThreadItem]] = [:]
    /// Entries of this Mac's own sends not yet in the relay's list, and the sample history while sample data is on, newest first.
    private var localWalletHistory: [WalletEntry] = []
    private var sampleThreadItemIDs: Set<String> = []
    private var sampleWalletEntryIDs: Set<String> = []
    /// Entries for the escrowed hiys, rebuilt from the relay's list each time it changes.
    private var hiyWalletHistory: [WalletEntry] = []
    private var directWalletHistory: [WalletEntry] = []
    var friendbotWalletHistory: [WalletEntry] = []
    private var seenDirect: Set<String> = []
    /// Wallets whose tag was asked for, so a wallet without one is not asked about on every read.
    private var tagChecked: Set<StellarAddress> = []
    private var directLoaded = false
    /// Conversations that exist because of real hiys (a phone number, an account address) and are not in the sample set.
    public internal(set) var hiyConversations: [Conversation] = []
    public var hiyve = SampleData.sundayLunchHiyve()
    public private(set) var balance: BalanceState = .unknown
    public private(set) var lastBalance: USDCAmount?
    /// When `lastBalance` was last confirmed by the chain.
    public private(set) var lastBalanceAt: Date?
    /// How the last read moved the balance, for the header's animation. Cleared on the next read.
    public private(set) var balanceMovement: BalanceMovement?
    /// The person chose to hide the balance (shown as four dots). Remembered across launches.
    public private(set) var balanceHidden: Bool
    public private(set) var isOnline = true
    /// The send in progress or just finished, shown by the send screens.
    public private(set) var send: SendFlow?
    public private(set) var sendUnavailableReason: String?
    /// The "Your wallet is ready" screen (O5) is shown for a moment between setup and the name question.
    public private(set) var showingWalletReady = false

    private var balanceTask: Task<Void, Never>?
    private var failedOffline: SendFlow?
    private var hiysTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?
    private var settlementTasks: [String: Task<Void, Never>] = [:]
    private var repository: (any HiysRepository)?
    var directoryService: (any DirectoryService)?
    var asksService: (any AsksRepository)?
    var voiceService: (any VoiceRepository)?
    var avatarsService: (any AvatarsRepository)?
    var avatarsTask: Task<Void, Never>?
    /// Pictures people shared with this Mac's wallet, by address, as last read.
    public internal(set) var pictures: [String: NSImage] = [:]
    /// When each address was last looked at, so a picture (or "none") is trusted for ten minutes.
    var picturesLooked: [String: Date] = [:]
    /// Bumped when the sharing switch changes, so the screens read it again.
    var pictureRevision = 0
    /// A sentence for the last problem with sharing, or nil.
    public internal(set) var pictureProblem: String?
    var voicePlayer: (any VoicePlayer)?
    var voicePlayTask: Task<Void, Never>?
    /// Voice notes this Mac has the sound of (recorded here, or played and kept for this run), by id.
    var voiceSounds: [String: VoiceSound] = [:]
    /// What each voice note is doing: loading, playing, or why it could not play. Absent: idle.
    public internal(set) var voicePlayback: [String: VoicePlayback] = [:]
    var hiyvesService: (any HiyvesRepository)?
    var hiyvesTask: Task<Void, Never>?
    var hiyveActionTask: Task<Void, Never>?
    /// The hiyves and bills as last read from the relay.
    var knownHiyves: [Hiyve] = []
    var knownBills: [String: [Bill]] = [:]
    /// The bills whose settling this Mac has already shown, so the settled moment plays once.
    var seenSettled: Set<String> = []
    /// What the "Start a hiyve" and "Share a bill" screens are doing.
    public internal(set) var hiyveAction = HiyveActionState.idle
    /// A bill that has just settled: the thread plays the honeycomb's moment once.
    public internal(set) var justSettledBillID: String?
    var asksTask: Task<Void, Never>?
    var askActionTasks: [String: Task<Void, Never>] = [:]
    /// The asks as last read from the relay, newest first.
    var knownAsks: [Ask] = []
    /// What each open ask was last seen as, to notice an ask paid by the other side (the balance moves).
    var seenAskStates: [String: AskState] = [:]
    var asksLoaded = false
    var tagTask: Task<Void, Never>?
    var testMoneyTask: Task<Void, Never>?
    /// This wallet's own `@tag`, once the directory has told us or it was just reserved.
    public internal(set) var myTag: String?
    public internal(set) var tagStatus = TagStatus.idle
    /// The tag step was finished or skipped (kept across launches).
    public internal(set) var tagStepDone: Bool
    public internal(set) var testMoney = TestMoneyState.notAsked
    /// People this Mac has hiy'd. Stored on this Mac only.
    public internal(set) var faces: [Face]
    /// Set while a face's tag points at a different wallet than the one this Mac knew; sending is blocked until it is confirmed.
    public internal(set) var addressChange: AddressChange?
    private var notes: [String: RecipientNote]
    /// The state each hiy was last seen in, to notice when the balance must be read again.
    private var seenStates: [ClaimID: ClaimState] = [:]
    private var hiysLoaded = false
    /// Told when a hiy or an ask from someone else shows up after the first read: money that landed, a hiy waiting to be
    /// accepted, or someone asking for money. The app glue plays the chime and posts the notification. Never fires for what
    /// was already there when the app opened.
    public var onArrival: (@MainActor (Arrival) -> Void)?
    /// Told after a hiy of this wallet's own was sent, so the app glue can ask for notification permission at that moment.
    public var onHiySent: (@MainActor () -> Void)?

    /// The version of an update that is downloaded and waits for a restart (D-102), or nil.
    public private(set) var updateReady: String?
    /// Told when the person taps "Restart to update"; the app glue quits and installs.
    public var onInstallUpdate: (@MainActor () -> Void)?
    /// Told when the person asks "Check for Updates…".
    public var onCheckForUpdates: (@MainActor () -> Void)?

    /// True when the app can look for updates (a running app; not tests or previews).
    public var canCheckForUpdates: Bool { onCheckForUpdates != nil }
    /// "0.1.4", from the app's own Info.plist; nil where there is none (tests).
    public var appVersion: String? { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String }

    public func updateIsReady(version: String) { updateReady = version }
    public func installUpdate() { onInstallUpdate?() }

    /// The user's own avatar: their Mac account picture when there is one, else the initial.
    public let accountPicture: NSImage?

    public init(machine: OnboardingMachine, services: MacServices) {
        self.machine = machine
        self.services = services
        self.accountPicture = services.accountPicture()
        self.notes = services.hiyNotes.load()
        self.tagStepDone = services.preferences.bool(PrefKey.tagStepDone)
        self.balanceHidden = services.preferences.bool(PrefKey.balanceHidden)
        self.faces = services.faces.load()
    }

    // MARK: Wallet

    public var descriptor: WalletDescriptor? { machine.state.descriptor }
    public var address: StellarAddress? { descriptor?.cAddress }
    public var passkeyKind: PasskeyKind { services.passkeyKind }
    public var displayName: String { machine.displayName ?? Copy.text("common.me") }
    public var avatarInitial: String { machine.displayName?.first.map { String($0).uppercased() } ?? "M" }

    /// The sample conversations while "Sample data" is on, then the conversations real hiys created.
    public var conversations: [Conversation] { sampleConversations + hiyConversations }
    /// The sample people and conversations count only while sample data is on. A real address or name never turns into one.
    var samplePeople: [Person] { sampleDataOn ? SampleData.people : [] }
    var sampleConversations: [Conversation] { sampleDataOn ? SampleData.conversations : [] }

    private func seedSampleData() {
        for (id, items) in SampleData.initialThreads() {
            sampleThreadItemIDs.formUnion(items.map(\.id))
            threads[id] = items + (threads[id] ?? [])
        }
        let history = SampleData.initialWalletHistory()
        sampleWalletEntryIDs.formUnion(history.map(\.id))
        localWalletHistory = history + localWalletHistory
    }

    private func clearSampleData() {
        let suffix = Copy.text("common.sample.suffix")
        threads = threads.mapValues { items in items.filter { !sampleThreadItemIDs.contains($0.id) } }
        localWalletHistory.removeAll { sampleWalletEntryIDs.contains($0.id) || $0.detail.hasSuffix(suffix) }
        sampleThreadItemIDs = []
        sampleWalletEntryIDs = []
    }
    /// True when the sidebar and the conversation view have something to show.
    public var showsConversations: Bool { sampleDataOn || !hiyConversations.isEmpty }
    public var selectedConversation: Conversation {
        let all = sampleConversations + hiyConversations
        return all.first { $0.id == selectedConversationID } ?? hiyConversations.first ?? SampleData.me
    }
    public var walletHistory: [WalletEntry] {
        // A direct hiy this Mac sent is in the local list at first and in the relay's list later; it is shown once.
        let direct = Set(directWalletHistory.map(\.id))
        return hiyWalletHistory + directWalletHistory + friendbotWalletHistory + localWalletHistory.filter { !direct.contains($0.id) }
    }
    public var selectedThread: [ThreadItem] { threads[selectedConversationID] ?? [] }

    /// Balance for display: the value just read, or the last one while a new read runs or fails.
    public var displayedBalance: USDCAmount? {
        if case .loaded(let value) = balance { return value }
        return lastBalance
    }

    /// What the balance header shows now.
    public var balanceView: BalanceView { BalanceView.make(state: balance, last: lastBalance, confirmedAt: lastBalanceAt) }

    public func toggleBalanceHidden() {
        balanceHidden.toggle()
        services.preferences.set(balanceHidden, for: PrefKey.balanceHidden)
    }

    public func refreshBalance() {
        guard let address, balanceTask == nil else { return }
        balance = .loading
        balanceTask = Task {
            let result: Result<USDCAmount, any Error>
            do { result = .success(try await services.balance.balance(of: address)) } catch { result = .failure(error) }
            switch result {
            case .success(let value):
                balanceMovement = BalanceMovement.between(lastBalance, value)
                lastBalance = value
                lastBalanceAt = services.now()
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

    /// The Mac account's name, trimmed and capped, for the name screen to start with. The screen always shows it
    /// and the person can change it or skip; it is never saved unseen (W5, D-062).
    public var suggestedName: String {
        let name = services.accountName()?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return String(name.prefix(machine.configuration.maximumNameLength))
    }

    /// Called as the machine changes state. Shows the "ready" screen once, on the way to the name question.
    public func onboardingStateChanged(from old: OnboardingState, to new: OnboardingState) async {
        if case .savingDescriptor = old, case .askName = new {
            showingWalletReady = true
            try? await Task.sleep(for: services.readyScreenDuration)
            showingWalletReady = false
        }
        // A wallet made just now gets its test money once; the relay refuses a second grant, and refuses on a real network.
        if case .savingDescriptor = old, case .askName = new { requestTestMoney() }
        if case .ready = new {
            loadOwnTag()
            refreshBalance()
            refreshHiys()
            startHiyPolling()
            Task { await runPendingLink() }
        }
    }

    // MARK: Navigation

    public func select(_ conversation: Conversation) {
        selectedConversationID = conversation.id
        threadOpen = true
        path.removeAll()
    }

    /// Back from a thread to the list of chats (the dropdown's home).
    public func closeThread() { threadOpen = false }

    /// Opens the person chooser for a hiy, or for an ask.
    public func choosePayee(asking: Bool = false) {
        payeeMode = asking ? .ask : .hiy
        push(.choosePayee)
    }

    public func push(_ route: Route) { path.append(route) }

    public func pop() {
        if path.last == .choosePayee { payeeMode = .hiy }
        if !path.isEmpty { path.removeLast() }
    }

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
            refreshHiys()
            // "Hiys send when you're back": a hiy that failed only for lack of network goes again.
            if let flow = failedOffline, case .failed(let failure) = flow.step, failure.reason == .offline {
                failedOffline = nil
                flow.retry()
            }
        }
    }

    // MARK: Sending

    /// Starts a hiy to `person`. Fails closed: no wallet, or a wallet the relay contradicted, sends nothing.
    @discardableResult
    public func beginHiy(to person: Person, paying ask: Ask? = nil, payingBill: ShareToPay? = nil, mode: SendFlow.Mode = .hiy) -> Bool {
        guard machine.canSend, let from = address else {
            sendUnavailableReason = Copy.text("error.hiy.notReady")
            return false
        }
        sendUnavailableReason = nil
        payeeMode = .hiy
        let conversationID = conversationID(for: person)
        let flow = SendFlow(
            recipient: person, from: from, service: LazySendService(services: services, descriptor: descriptor), knownBalance: displayedBalance,
            mode: mode, payingAsk: ask, payingBill: payingBill, asks: asksRepository(), onAsked: { [weak self] in self?.askWasMade($0) },
            recorder: voiceRecorder(), voices: voiceRepository(), onVoiceUploaded: { [weak self] note, clip in self?.voiceUploaded(note, clip: clip) },
            onProgress: { [weak self] status in self?.hiyProgressed(person: person, conversationID: conversationID, status: status) })
        send = flow
        pendingConversationID = conversationID
        if path.last != .send { path.append(.send) }
        return true
    }

    var pendingConversationID = SampleData.me.id
    /// A `hiy://` link that arrived before the wallet was ready; it runs when the wallet is.
    var pendingLink: DeepLink?

    private func hiyProgressed(person: Person, conversationID: String, status: HiyCard.Status) {
        guard let flow = send, let card = flow.card(status: status) else { return }
        ensureConversation(conversationID, for: person)
        if status == .sending { saveFace(person) }
        if status == .sending { remember(person, key: flow.recipient.route?.usesEscrow == true ? flow.claimID.hex : flow.cardID) }
        var items = threads[conversationID] ?? []
        if let index = items.firstIndex(where: { $0.id == card.id }) {
            items[index] = .hiy(card)
        } else {
            items.append(.day(id: "day-\(card.id)", label: Copy.text("common.today")))
            items.append(.hiy(card))
        }
        threads[conversationID] = items
        switch status {
        case .waiting:
            // The money is locked in the escrow: the balance dropped now, and the list from the relay adds the history line.
            refreshBalance()
            refreshHiys()
            onHiySent?()
        case .sent:
            onHiySent?()
            if flow.payingAsk != nil { refreshAsks() }
            if flow.payingBill != nil { refreshHiyves() }
            localWalletHistory.insert(
                WalletEntry(id: "wallet-\(card.id)", day: Copy.text("common.today"), title: Copy.text("balance.history.to", ["name": person.name]), detail: card.reason,
                            amountText: "−\(card.amount.dollarsDisplay)", tintKey: person.tintKey), at: 0)
            refreshBalance()
        case .failed:
            if case .failed(let failure) = flow.step, failure.reason == .offline { failedOffline = flow }
        default: break
        }
    }

    /// Leaves the send screens ("Done" or closing a failed hiy).
    public func finishSend() {
        send?.removeVoice()
        let conversationID = pendingConversationID
        path.removeAll()
        if threads[conversationID] != nil, SampleData.conversations.contains(where: { $0.id == conversationID }) {
            selectedConversationID = conversationID
            threadOpen = true
            sampleDataOn = sampleDataOn || conversationID != SampleData.me.id
        }
        else if hiyConversations.contains(where: { $0.id == conversationID }) {
            selectedConversationID = conversationID
            threadOpen = true
        }
        send = nil
    }

    /// The failed card's Retry.
    public func retryFailedHiy() {
        if let flow = send, case .failed = flow.step { flow.retry(); return }
        if let flow = failedOffline { flow.retry() }
    }

    /// A hiy sent on this Mac that failed, for the thread's "1 hiy didn't send" footer.
    public func failedHiyCount(in conversationID: String) -> Int {
        (threads[conversationID] ?? []).filter { if case .hiy(let card) = $0, case .failed = card.status { return true } else { return false } }.count
    }

    // MARK: Sample interactions (local only)

    /// Plain notes go nowhere yet: they are stored on this Mac only. So only the sample conversations (sample data on, debug
    /// builds) have the box; a real conversation does not, until chat exists. Notes and voice notes on a hiy or an ask stay.
    public func showsNoteComposer(in conversationID: String) -> Bool { sampleConversations.contains { $0.id == conversationID } }

    public func sendNote(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, showsNoteComposer(in: selectedConversationID) else { return }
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
        let repository = hiysRepository()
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
            refreshHiys()
        }
    }

    private func findCard(_ id: String) -> (conversation: String, index: Int, card: HiyCard)? {
        for (conversationID, items) in threads {
            if let index = items.firstIndex(where: { $0.id == id }), case .hiy(let card) = items[index] { return (conversationID, index, card) }
        }
        return nil
    }

    private func setCard(_ conversationID: String, _ index: Int, status: HiyCard.Status) {
        guard var items = threads[conversationID], index < items.count, case .hiy(var card) = items[index] else { return }
        card.status = status
        items[index] = .hiy(card)
        threads[conversationID] = items
    }

    private func setIncoming(id: String, to status: HiyCard.Status) {
        guard let (conversationID, index, card) = findCard(id), card.status == .incoming else { return }
        setCard(conversationID, index, status: status)
        if status == .accepted {
            localWalletHistory.insert(
                WalletEntry(id: "wallet-\(id)", day: Copy.text("common.today"), title: Copy.text("balance.history.from", ["name": card.counterpart]), detail: card.reason + Copy.text("common.sample.suffix"),
                            amountText: "+\(card.amount.dollarsDisplay)", tintKey: "Tobi"), at: 0)
        }
    }

    // MARK: Hiys from the relay

    func hiysRepository() -> (any HiysRepository)? {
        if repository == nil, let descriptor { repository = services.makeHiys(descriptor) }
        return repository
    }

    /// Asks the relay for the wallet's hiys and updates the threads, the wallet history and, when a hiy changed
    /// hands, the balance. A failed read (offline) leaves everything as it was.
    public func refreshHiys() {
        guard let account = address, hiysTask == nil, let repository = hiysRepository() else { return }
        hiysTask = Task {
            let hiys = try? await repository.hiys(for: account)
            let direct = try? await repository.directHiys(for: account)
            hiysTask = nil
            if let hiys { applyHiys(hiys, now: services.now()) }
            if let direct {
                await nameStrangers(in: direct)
                applyDirectHiys(direct, now: services.now())
            }
            refreshAsks()
            refreshHiyves()
            refreshPictures()
        }
    }

    public func waitForHiys() async { await hiysTask?.value }

    private func startHiyPolling() {
        guard pollTask == nil, let interval = services.hiyPollInterval else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let self else { return }
                if self.isOnline { self.refreshHiys() }
            }
        }
    }

    public func stopHiyPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    /// Shows `hiys` in the threads: one card per hiy, in the conversation of the person on the other side. Cards the
    /// user is acting on (accepting, declining) are left alone until that finishes.
    public func applyHiys(_ hiys: [Hiy], now: Date) {
        var balanceChanged = false
        var arrivals: [Arrival] = []
        for hiy in hiys.reversed() {
            let person = person(for: hiy)
            if hiysLoaded, hiy.direction == .received, seenStates[hiy.claimID] == nil {
                arrivals.append(Arrival(kind: .hiy, name: person.name, amount: hiy.amount.dollarsDisplay, reason: hiy.reason))
            }
            let conversationID = conversationID(for: person)
            ensureConversation(conversationID, for: person)
            let cardID = HiyCard.id(for: hiy.claimID)
            let status = hiy.cardStatus(now: now)
            let card = HiyCard(
                id: cardID, direction: hiy.direction == .sent ? .sent : .received, counterpart: person.name, amount: hiy.amount,
                reason: hiy.reason, status: status, isSample: false, claimID: hiy.claimID,
                heldForNonUser: hiy.direction == .sent && hiy.counterpart == nil, createdAt: hiy.createdAt, counterpartTag: person.tag)
            var items = threads[conversationID] ?? []
            if let index = items.firstIndex(where: { $0.id == cardID }) {
                if case .hiy(let existing) = items[index], case .working = existing.status { continue }
                items[index] = .hiy(card)
            } else {
                items.append(.day(id: "day-\(cardID)", label: DayLabel.text(for: hiy.createdAt, now: now)))
                items.append(.hiy(card))
            }
            threads[conversationID] = items
            if let seen = seenStates[hiy.claimID], seen != hiy.state { balanceChanged = true }
            seenStates[hiy.claimID] = hiy.state
        }
        hiyWalletHistory = hiys.flatMap { walletEntries(for: $0, now: now) }
        hiysLoaded = true
        for arrival in arrivals { onArrival?(arrival) }
        if balanceChanged { refreshBalance() }
    }

    /// Shows the hiys that went straight to or from this wallet. A card this Mac already has (the one it sent) is left alone;
    /// the rest are added in the conversation of the person on the other side. A hiy that arrives after the first
    /// read changes the balance, so the balance is read again.
    public func applyDirectHiys(_ list: [DirectHiy], now: Date) {
        var arrivals: [Arrival] = []
        var entries: [WalletEntry] = []
        // The name this Mac remembered when it sent to a wallet is the name of every hiy with that wallet, sent or received,
        // whichever the relay lists first. Without this a hiy received from someone this Mac paid opens a second chat.
        var named: [StellarAddress: Person] = [:]
        for hiy in list where notes[hiy.id] != nil { named[hiy.counterpart] = person(forAddress: hiy.counterpart, key: hiy.id) }
        for hiy in list.reversed() {
            let person = named[hiy.counterpart] ?? person(forAddress: hiy.counterpart, key: hiy.id)
            let conversationID = conversationID(for: person)
            ensureConversation(conversationID, for: person)
            var items = threads[conversationID] ?? []
            if !items.contains(where: { $0.id == hiy.id }) {
                let card = HiyCard(
                    id: hiy.id, direction: hiy.direction == .sent ? .sent : .received, counterpart: person.name, amount: hiy.amount,
                    reason: hiy.reason, status: hiy.cardStatus, isSample: false, claimID: nil, heldForNonUser: false,
                    createdAt: hiy.createdAt, counterpartTag: person.tag, txHash: hiy.txHash, voice: hiy.voice)
                items.append(.day(id: "day-\(hiy.id)", label: DayLabel.text(for: hiy.createdAt, now: now)))
                items.append(.hiy(card))
                threads[conversationID] = items
            }
            if hiy.direction == .received, hiy.settled, directLoaded, !seenDirect.contains(hiy.id) {
                arrivals.append(Arrival(kind: .hiy, name: person.name, amount: hiy.amount.dollarsDisplay, reason: hiy.reason))
            }
            // Only a settled hiy counts as seen, so one first listed as pending still arrives when it settles.
            if hiy.settled { seenDirect.insert(hiy.id) }
            if hiy.settled {
                let amount = hiy.amount.dollarsDisplay
                let day = DayLabel.text(for: hiy.createdAt, now: now)
                entries.append(hiy.direction == .sent
                    ? WalletEntry(id: "wallet-\(hiy.id)", day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: hiy.reason, amountText: "−\(amount)", tintKey: person.tintKey)
                    : WalletEntry(id: "wallet-\(hiy.id)", day: day, title: Copy.text("balance.history.from", ["name": person.name]), detail: hiy.reason, amountText: "+\(amount)", tintKey: person.tintKey))
            }
        }
        directLoaded = true
        directWalletHistory = entries.reversed()
        applyFriendbot(now: now)
        if !arrivals.isEmpty {
            for arrival in arrivals { onArrival?(arrival) }
            refreshBalance()
        }
    }

    /// Names the wallets in `list` that this Mac has no name for by the tag the relay holds for them ("@zoobz", not "CDY73…4LMN"),
    /// and remembers each as a face, so it is also found in the person chooser. A wallet with no tag, or a lookup that fails
    /// (offline), keeps the short address and is asked again on a later read.
    func nameStrangers(in list: [DirectHiy]) async {
        guard let directory = directory() else { return }
        for hiy in list where hiy.counterpart.kind == .contract && !tagChecked.contains(hiy.counterpart) {
            let wallet = hiy.counterpart
            guard notes[hiy.id] == nil, samplePeople.first(where: { $0.address == wallet }) == nil, knownPerson(at: wallet) == nil else { continue }
            do {
                if let tag = try await directory.tag(of: wallet) {
                    saveFace(Person(id: wallet.string, name: "@\(tag)", tintKey: "Cash", address: wallet, isOnHiy: true, tag: tag))
                }
                tagChecked.insert(wallet)
            } catch { continue }
        }
    }

    private func walletEntries(for hiy: Hiy, now: Date) -> [WalletEntry] {
        let person = person(for: hiy)
        let day = DayLabel.text(for: hiy.createdAt, now: now)
        let id = "wallet-\(hiy.claimID.hex)"
        let amount = hiy.amount.dollarsDisplay
        switch (hiy.direction, hiy.state) {
        case (.sent, .open):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: Copy.text("balance.history.waiting", ["reason": hiy.reason]), amountText: "−\(amount)", tintKey: person.tintKey)]
        case (.sent, .accepted):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: hiy.reason, amountText: "−\(amount)", tintKey: person.tintKey)]
        case (.sent, .declined), (.sent, .refunded):
            // Out and back: both lines, so the history adds up to the balance.
            let back = hiy.state == .declined ? Copy.text("balance.history.declinedBy", ["name": person.name]) : Copy.text("balance.history.notClaimed")
            return [
                WalletEntry(id: "\(id)-back", day: day, title: Copy.text("balance.history.backFrom", ["name": person.name]), detail: back, amountText: "+\(amount)", tintKey: person.tintKey),
                WalletEntry(id: id, day: day, title: Copy.text("balance.history.to", ["name": person.name]), detail: hiy.reason, amountText: "−\(amount)", tintKey: person.tintKey),
            ]
        case (.received, .accepted):
            return [WalletEntry(id: id, day: day, title: Copy.text("balance.history.from", ["name": person.name]), detail: hiy.reason, amountText: "+\(amount)", tintKey: person.tintKey)]
        case (.received, _):
            return []
        }
    }

    // MARK: People and conversations behind hiys

    func conversationID(for person: Person) -> String { sampleConversations.first { $0.person == person }?.id ?? person.id }

    /// Adds the conversation of a person who is not in the sample set, once.
    func ensureConversation(_ conversationID: String, for person: Person) {
        guard !sampleConversations.contains(where: { $0.id == conversationID }), !hiyConversations.contains(where: { $0.id == conversationID }) else { return }
        hiyConversations.append(Conversation(id: conversationID, title: person.name, subtitle: Copy.text("home.thread.subtitle.person"), kind: .face, tintKey: person.tintKey, person: person))
        keepSelectionValid()
    }

    /// The selection starts as the sample "Me" thread, which does not exist while sample data is off. When the first real
    /// conversation appears (a hiy received on a new wallet) it becomes the selection, so the thread on screen is the one
    /// the header names. A selection that is real is left alone.
    func keepSelectionValid() {
        guard !conversations.contains(where: { $0.id == selectedConversationID }), let first = conversations.first else { return }
        selectedConversationID = first.id
    }

    private func remember(_ person: Person, key: String) {
        notes[key] = RecipientNote(personID: person.id, name: person.name, tintKey: person.tintKey, phone: person.phone)
        services.hiyNotes.save(notes)
    }

    /// The person on the other side of a hiy: a sample person with that address, the name remembered when it was sent,
    /// or just the address.
    /// The person behind a direct hiy: a sample person with that address, the name remembered when it was sent, or the address.
    func person(forAddress counterpart: StellarAddress, key: String) -> Person {
        if let sample = samplePeople.first(where: { $0.address == counterpart }) { return sample }
        if let note = notes[key] {
            if let sample = samplePeople.first(where: { $0.id == note.personID }) { return sample }
            return Person(id: note.personID, name: note.name, tintKey: note.tintKey, address: counterpart, phone: note.phone, isOnHiy: true)
        }
        return knownPerson(at: counterpart) ?? .known(address: counterpart)
    }

    /// Someone this Mac already has a name for at this wallet: a conversation that exists, or a remembered face. A hiy
    /// received from a wallet this Mac sent to lands in that person's chat, not in a second chat named by the wallet.
    func knownPerson(at counterpart: StellarAddress) -> Person? {
        if let existing = hiyConversations.lazy.compactMap(\.person).first(where: { $0.address == counterpart && $0.name != Person.known(address: counterpart).name }) { return existing }
        if let face = faces.first(where: { $0.address == counterpart.string }) { return face.person() }
        return nil
    }

    private func person(for hiy: Hiy) -> Person {
        if let counterpart = hiy.counterpart, let sample = samplePeople.first(where: { $0.address == counterpart }) { return sample }
        if let note = notes[hiy.claimID.hex] {
            if let sample = samplePeople.first(where: { $0.id == note.personID }) { return sample }
            return Person(id: note.personID, name: note.name, tintKey: note.tintKey, address: hiy.counterpart, phone: note.phone, isOnHiy: hiy.counterpart != nil)
        }
        if let counterpart = hiy.counterpart { return .known(address: counterpart) }
        // One conversation for every phone hiy this Mac has no note for (sent from another device).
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
/// when a hiy is actually confirmed.
struct LazySendService: SendService {
    let services: MacServices
    let descriptor: WalletDescriptor?

    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        guard let descriptor else { throw SendFailure(reason: .other, message: Copy.text("error.hiy.notReadyShort")) }
        let service: any SendService
        do { service = try await services.makeSendService(descriptor) } catch {
            throw SendFailure(reason: .signingFailed, message: Copy.text("error.hiy.passkeyOpen"))
        }
        return try await service.send(hiy, idempotencyKey: idempotencyKey)
    }
}
