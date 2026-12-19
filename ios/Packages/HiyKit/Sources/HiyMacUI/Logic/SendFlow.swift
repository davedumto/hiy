import Foundation
import HiyCore
import HiyStellar
import Observation

/// One hiy from "who" to "done": the state behind the amount, reason, review and result screens.
/// It owns no network code; `SendService` does the sending, and the flow only decides what the screens show.
@MainActor @Observable
public final class SendFlow {
    public enum Step: Equatable, Sendable {
        case amount
        case reason
        case review
        case sending
        case sent(SendReceipt)
        case failed(SendFailure)
    }

    /// The voice note on the sheet: nothing, being recorded while the button is held, ready to send, or why it could not be recorded.
    public enum Recording: Equatable, Sendable {
        case none
        case recording
        case ready(VoiceClip)
        case failed(VoiceFailure)
    }

    public enum Problem: Equatable, Sendable {
        case noAmount
        case reasonRequired
        case notEnoughMoney
        case noAddress
        case sendingToYourself
        /// The person is not on Hiy yet, so there is nobody to ask.
        case cannotAsk
    }

    /// What the sheet does with the amount: send it, or ask for it (D-077).
    public enum Mode: Equatable, Sendable { case hiy, ask }

    public let recipient: Person
    public private(set) var step: Step = .amount
    public var mode: Mode = .hiy
    public var entry = AmountEntry()
    public var reason = ""
    /// Stable for the life of the flow: it names the hiy's card in the thread. The idempotency key may change on a retry; this never does.
    public let hiyID = UUID().uuidString
    /// The escrow claim this hiy becomes, when it goes through the escrow. Chosen once, so a retry cannot lock the money twice.
    public let claimID = ClaimID.random()
    /// When the flow began: the time on the card.
    public let createdAt = Date()
    public private(set) var idempotencyKey = RelayClient.newIdempotencyKey()
    /// What the wallet holds, when known. `nil` (unknown, offline) never blocks a send: the network decides.
    public var knownBalance: USDCAmount?
    /// Paying an ask: the amount is the ask's and cannot be changed, and the relay links the hiy to the ask.
    public let payingAsk: Ask?
    /// Paying a share of a bill: the amount is the share's and cannot be changed, and the relay links the hiy to the bill (D-091).
    public let payingBill: ShareToPay?
    /// The ask made in `.ask` mode, once the relay has it.
    public private(set) var madeAsk: Ask?
    public private(set) var recording: Recording = .none
    /// The voice note once the relay has it. It stays across a retry, so a retry never uploads it twice.
    public private(set) var uploadedVoice: VoiceNote?

    private let from: StellarAddress
    private let service: any SendService
    private let asks: any AsksRepository
    private let recorder: any VoiceRecorder
    private let voices: any VoiceRepository
    private let onVoiceUploaded: @MainActor (VoiceNote, VoiceClip) -> Void
    private var holding = false
    private var recorderStarted = false
    private var recordTask: Task<Void, Never>?
    private let onAsked: @MainActor (Ask) -> Void
    /// Called when the hiy's state changes, so the thread's card follows it.
    private let onProgress: @MainActor (HiyCard.Status) -> Void
    private var task: Task<Void, Never>?

    public init(
        recipient: Person, from: StellarAddress, service: any SendService, knownBalance: USDCAmount?,
        mode: Mode = .hiy, payingAsk: Ask? = nil, payingBill: ShareToPay? = nil, asks: any AsksRepository = NoAsks(), onAsked: @escaping @MainActor (Ask) -> Void = { _ in },
        recorder: any VoiceRecorder = AVVoiceRecorder(), voices: any VoiceRepository = NoVoice(),
        onVoiceUploaded: @escaping @MainActor (VoiceNote, VoiceClip) -> Void = { _, _ in },
        onProgress: @escaping @MainActor (HiyCard.Status) -> Void = { _ in }
    ) {
        self.mode = mode
        self.payingAsk = payingAsk
        self.payingBill = payingBill
        self.asks = asks
        self.onAsked = onAsked
        self.recorder = recorder
        self.voices = voices
        self.onVoiceUploaded = onVoiceUploaded
        self.recipient = recipient
        self.from = from
        self.service = service
        self.knownBalance = knownBalance
        self.onProgress = onProgress
    }

    public var trimmedReason: String { reason.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The amount: the ask's when one is being paid, else what was typed.
    public var amount: USDCAmount? { payingAsk?.amount ?? payingBill?.amount ?? entry.amount }
    /// True when what is being paid was decided by an ask or a bill: the keypad is not shown.
    public var hasFixedAmount: Bool { payingAsk != nil || payingBill != nil }
    /// `$12.00`, for the sheet and the cards.
    public var amountDisplay: String { (payingAsk?.amount ?? payingBill?.amount)?.dollarsDisplay ?? entry.display }

    // MARK: Validation

    /// The first thing wrong with the hiy as typed, or nil when it can be reviewed.
    public var problemBeforeReview: Problem? {
        guard let amount else { return .noAmount }
        if recipient.route == nil { return .noAddress }
        if recipient.address == from { return .sendingToYourself }
        // Only a wallet on Hiy can be asked: a phone number or a pasted account has no session to see it with.
        if mode == .ask, recipient.address.map({ $0.kind != .contract }) ?? true || !recipient.isOnHiy { return .cannotAsk }
        if mode == .hiy, let knownBalance, amount > knownBalance { return .notEnoughMoney }
        if trimmedReason.isEmpty { return .reasonRequired }
        return nil
    }

    // MARK: Navigation

    public func amountNext() {
        guard amount != nil, step == .amount else { return }
        step = .reason
    }

    public func reasonNext() {
        guard step == .reason, problemBeforeReview == nil else { return }
        step = .review
    }

    /// The one-sheet path: from whatever is typed to sending, passing each check on the way. Does nothing while something is missing.
    public func submit() {
        if step == .amount { amountNext() }
        if step == .reason { reasonNext() }
        confirm()
    }

    public func back() {
        switch step {
        case .reason: step = .amount
        case .review: step = .reason
        case .failed: step = .review
        default: break
        }
    }

    // MARK: Sending

    /// The card the thread shows for this hiy.
    public func card(status: HiyCard.Status) -> HiyCard? {
        guard let amount else { return nil }
        let escrow = recipient.route?.usesEscrow ?? false
        return HiyCard(
            id: cardID, direction: .sent, counterpart: recipient.name, amount: amount, reason: trimmedReason,
            status: status, isSample: false, claimID: escrow ? claimID : nil, createdAt: createdAt,
            counterpartTag: recipient.tag, txHash: receiptHash, voice: uploadedVoice)
    }

    private var receiptHash: String? { if case .sent(let receipt) = step { return receipt.txHash } else { return nil } }

    /// The thread's id for this hiy. For an escrow hiy it is the claim's and for a direct one it is made from the idempotency
    /// key, so the card the relay reports later is this same card.
    public var cardID: String { (recipient.route?.usesEscrow ?? false) ? HiyCard.id(for: claimID) : DirectHiy.cardID(forKey: idempotencyKey) }

    /// Sends the reviewed hiy. Does nothing unless the flow is on review (or a failed attempt being retried).
    public func confirm() {
        guard step == .review || isFailed, task == nil, problemBeforeReview == nil, let amount, let route = recipient.route else { return }
        if mode == .ask { confirmAsk(amount: amount, route: route); return }
        step = .sending
        onProgress(.sending)
        let key = idempotencyKey
        task = Task { [service] in
            let outcome: Result<SendReceipt, SendFailure>
            do throws(SendFailure) {
                try await uploadVoiceIfNeeded(to: route)
                let hiy = OutgoingHiy(from: from, route: route, amount: amount, reason: trimmedReason, claimID: claimID, askID: payingAsk?.id, voiceID: uploadedVoice?.id, billID: payingBill?.billID)
                outcome = .success(try await service.send(hiy, idempotencyKey: key))
            } catch {
                outcome = .failure(error)
            }
            switch outcome {
            case .success(let receipt): self.finish(.sent(receipt), card: receipt.expiresAt.map { .waiting(expiresAt: $0) } ?? .sent)
            case .failure(let failure): self.finish(.failed(failure), card: .failed(failure.message))
            }
        }
    }

    // MARK: Voice note

    /// A voice note goes to a person on Hiy, with a hiy. Someone reached by phone number has no account to hear it with.
    public var canAttachVoice: Bool {
        guard mode == .hiy, case .hiyAccount = recipient.route else { return false }
        return true
    }

    public var voiceClip: VoiceClip? { if case .ready(let clip) = recording { clip } else { nil } }

    /// The button went down: start recording. Letting go before the recorder is ready (the first time, it asks for the
    /// microphone) still ends the recording, as soon as it has started.
    public func beginRecording() {
        guard canAttachVoice, !holding, step == .amount || step == .reason || step == .review else { return }
        holding = true
        recorderStarted = false
        recording = .recording
        recordTask = Task { [weak self] in
            guard let self else { return }
            do throws(VoiceFailure) {
                try await recorder.start { [weak self] in self?.endRecording() }
                recorderStarted = true
                if !holding { await finishRecording() }
            } catch {
                holding = false
                recording = error == .denied || error == .recordFailed ? .failed(error) : .none
            }
        }
    }

    /// The button came up, or the 60 seconds ran out.
    public func endRecording() {
        guard holding else { return }
        holding = false
        guard recorderStarted else { return }
        recordTask = Task { await finishRecording() }
    }

    private func finishRecording() async {
        recorderStarted = false
        do throws(VoiceFailure) {
            recording = .ready(try await recorder.stop())
        } catch {
            recording = error == .tooShort ? .failed(.tooShort) : .failed(error)
        }
    }

    public func removeVoice() {
        if holding { holding = false; recorder.cancel() }
        recording = .none
        uploadedVoice = nil
    }

    /// Waits for a recording in progress to settle (tests).
    public func waitForRecorder() async { await recordTask?.value }

    private func uploadVoiceIfNeeded(to route: HiyRoute) async throws(SendFailure) {
        guard uploadedVoice == nil, case .ready(let clip) = recording, case .hiyAccount(let to) = route else { return }
        do throws(VoiceFailure) {
            let note = try await voices.upload(clip, to: to)
            uploadedVoice = note
            onVoiceUploaded(note, clip)
        } catch {
            throw SendFailure(reason: error == .offline ? .offline : .other, message: error.message)
        }
    }

    /// Asking instead of sending: one relay call under a session, no money moves, so there is no card to follow and no chime.
    private func confirmAsk(amount: USDCAmount, route: HiyRoute) {
        guard case .hiyAccount(let payer) = route else { return }
        step = .sending
        let key = idempotencyKey
        let reason = trimmedReason
        task = Task { [asks, from] in
            do throws(AskFailure) {
                let ask = try await asks.create(to: payer, amount: amount, reason: reason, idempotencyKey: key, as: from)
                self.madeAsk = ask
                self.onAsked(ask)
                self.finish(.sent(SendReceipt(txHash: "", confirmed: true)), card: .sent)
            } catch {
                self.finish(.failed(SendFailure(reason: error.cancelled ? .signingFailed : .other, message: error.message)), card: .failed(error.message))
            }
        }
    }

    /// Sending the same hiy again. A closed transfer gets a new key; every other failure keeps the key.
    public func retry() {
        guard case .failed(let failure) = step else { return }
        if failure.needsNewIdempotencyKey { idempotencyKey = RelayClient.newIdempotencyKey() }
        step = .review
        confirm()
    }

    private var isFailed: Bool { if case .failed = step { return true } else { return false } }

    private func finish(_ step: Step, card status: HiyCard.Status) {
        self.step = step
        task = nil
        // An ask moves no money and has no card of its own to follow: the thread shows it once the relay has it.
        if mode == .hiy { onProgress(status) }
    }

    /// Waits for the send in progress (tests, and a clean shutdown).
    public func waitUntilSettled() async { await task?.value }
}
