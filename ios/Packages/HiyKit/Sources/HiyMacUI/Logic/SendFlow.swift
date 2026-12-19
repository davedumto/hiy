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
    }

    public let recipient: Person
    public private(set) var step: Step = .amount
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

    private let from: StellarAddress
    private let service: any SendService
    /// Called when the hiy's state changes, so the thread's card follows it.
    private let onProgress: @MainActor (HiyCard.Status) -> Void
    private var task: Task<Void, Never>?

    public init(
        recipient: Person, from: StellarAddress, service: any SendService, knownBalance: USDCAmount?,
        onProgress: @escaping @MainActor (HiyCard.Status) -> Void = { _ in }
    ) {
        self.recipient = recipient
        self.from = from
        self.service = service
        self.knownBalance = knownBalance
        self.onProgress = onProgress
    }

    public var trimmedReason: String { reason.trimmingCharacters(in: .whitespacesAndNewlines) }

    // MARK: Validation

    /// The first thing wrong with the hiy as typed, or nil when it can be reviewed.
    public var problemBeforeReview: Problem? {
        guard let amount = entry.amount else { return .noAmount }
        if recipient.route == nil { return .noAddress }
        if recipient.address == from { return .sendingToYourself }
        if let knownBalance, amount > knownBalance { return .notEnoughMoney }
        if trimmedReason.isEmpty { return .reasonRequired }
        return nil
    }

    // MARK: Navigation

    public func amountNext() {
        guard entry.amount != nil, step == .amount else { return }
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
        guard let amount = entry.amount else { return nil }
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
        guard step == .review || isFailed, task == nil, problemBeforeReview == nil, let amount = entry.amount, let route = recipient.route else { return }
        let hiy = OutgoingHiy(from: from, route: route, amount: amount, reason: trimmedReason, claimID: claimID)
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
        onProgress(status)
    }

    /// Waits for the send in progress (tests, and a clean shutdown).
    public func waitUntilSettled() async { await task?.value }
}
