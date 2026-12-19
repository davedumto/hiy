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
    /// The ask made in `.ask` mode, once the relay has it.
    public private(set) var madeAsk: Ask?

    private let from: StellarAddress
    private let service: any SendService
    private let asks: any AsksRepository
    private let onAsked: @MainActor (Ask) -> Void
    /// Called when the hiy's state changes, so the thread's card follows it.
    private let onProgress: @MainActor (HiyCard.Status) -> Void
    private var task: Task<Void, Never>?

    public init(
        recipient: Person, from: StellarAddress, service: any SendService, knownBalance: USDCAmount?,
        mode: Mode = .hiy, payingAsk: Ask? = nil, asks: any AsksRepository = NoAsks(), onAsked: @escaping @MainActor (Ask) -> Void = { _ in },
        onProgress: @escaping @MainActor (HiyCard.Status) -> Void = { _ in }
    ) {
        self.mode = mode
        self.payingAsk = payingAsk
        self.asks = asks
        self.onAsked = onAsked
        self.recipient = recipient
        self.from = from
        self.service = service
        self.knownBalance = knownBalance
        self.onProgress = onProgress
    }

    public var trimmedReason: String { reason.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The amount: the ask's when one is being paid, else what was typed.
    public var amount: USDCAmount? { payingAsk?.amount ?? entry.amount }
    /// `$12.00`, for the sheet and the cards.
    public var amountDisplay: String { payingAsk?.amount.dollarsDisplay ?? entry.display }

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
            counterpartAddress: recipient.address, txHash: receiptHash)
    }

    private var receiptHash: String? { if case .sent(let receipt) = step { return receipt.txHash } else { return nil } }

    /// The thread's id for this hiy. For an escrow hiy it is the claim's and for a direct one it is made from the idempotency
    /// key, so the card the relay reports later is this same card.
    public var cardID: String { (recipient.route?.usesEscrow ?? false) ? HiyCard.id(for: claimID) : DirectHiy.cardID(forKey: idempotencyKey) }

    /// Sends the reviewed hiy. Does nothing unless the flow is on review (or a failed attempt being retried).
    public func confirm() {
        guard step == .review || isFailed, task == nil, problemBeforeReview == nil, let amount, let route = recipient.route else { return }
        if mode == .ask { confirmAsk(amount: amount, route: route); return }
        let hiy = OutgoingHiy(from: from, route: route, amount: amount, reason: trimmedReason, claimID: claimID, askID: payingAsk?.id)
        step = .sending
        onProgress(.sending)
        let key = idempotencyKey
        task = Task { [service] in
            let outcome: Result<SendReceipt, SendFailure>
            do throws(SendFailure) {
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
