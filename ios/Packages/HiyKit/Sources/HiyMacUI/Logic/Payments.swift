import Foundation
import HiyCore
import HiyStellar

/// A payment the user has confirmed, ready to send. `claimID` is chosen once per payment on the device, so a retry of
/// the same payment names the same escrow claim and the contract refuses a second one.
public struct OutgoingPayment: Equatable, Sendable {
    public let from: StellarAddress
    public let route: PaymentRoute
    public let amount: USDCAmount
    public let reason: String
    public let claimID: ClaimID

    public init(from: StellarAddress, route: PaymentRoute, amount: USDCAmount, reason: String, claimID: ClaimID) {
        self.from = from
        self.route = route
        self.amount = amount
        self.reason = reason
        self.claimID = claimID
    }
}

/// One escrowed payment from this wallet's point of view: sent by it or sent to it.
public struct Payment: Identifiable, Equatable, Sendable {
    public enum Direction: Equatable, Sendable { case sent, received }

    public var id: ClaimID { claimID }
    public let claimID: ClaimID
    public let direction: Direction
    /// The other side. `nil` for a payment sent to a phone number that has no account yet.
    public let counterpart: StellarAddress?
    public let amount: USDCAmount
    public let reason: String
    public let createdAt: Date
    public let expiresAt: Date
    public let state: ClaimState

    public init(
        claimID: ClaimID, direction: Direction, counterpart: StellarAddress?, amount: USDCAmount, reason: String,
        createdAt: Date, expiresAt: Date, state: ClaimState
    ) {
        self.claimID = claimID
        self.direction = direction
        self.counterpart = counterpart
        self.amount = amount
        self.reason = reason
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.state = state
    }

    /// The relay's record seen from `account`. A claim the account neither sent nor received is not its payment.
    public init?(_ record: ClaimRecord, as account: StellarAddress) {
        let direction: Direction
        let counterpart: StellarAddress?
        if record.sender == account {
            direction = .sent
            counterpart = record.recipient
        } else if record.recipient == account {
            direction = .received
            counterpart = record.sender
        } else {
            return nil
        }
        self.init(
            claimID: record.claimID, direction: direction, counterpart: counterpart, amount: record.amount, reason: record.reason,
            createdAt: Date(timeIntervalSince1970: TimeInterval(record.createdAt)), expiresAt: Date(timeIntervalSince1970: TimeInterval(record.expiresAt)),
            state: record.state)
    }

    /// What the thread's card shows. The contract's state decides; the clock only tells an open payment apart
    /// from one whose 24 hours are up and whose refund has not landed yet.
    public func cardStatus(now: Date) -> PaymentCard.Status {
        let overdue = now >= expiresAt
        switch (direction, state) {
        case (.sent, .open): return overdue ? .refunding : .waiting(expiresAt: expiresAt)
        case (.sent, .claimed): return .accepted
        case (.sent, .declined): return .declined
        case (.sent, .refunded): return .notClaimed
        case (.received, .open): return overdue ? .expired : .incoming
        case (.received, .claimed): return .accepted
        case (.received, .declined): return .declined
        case (.received, .refunded): return .expired
        }
    }
}

public enum SettleOp: Equatable, Sendable {
    case accept
    case decline
}

/// Everything the app knows about the wallet's escrowed payments, and the two things the recipient can do with
/// one. The screens use this and never the relay directly, so the sample data and the real data are one seam.
public protocol PaymentsRepository: Sendable {
    /// The wallet's payments, newest first. The relay follows the contract's state.
    func payments(for account: StellarAddress) async throws -> [Payment]
    /// Accepts (money to the wallet) or declines (money back to the sender) an incoming payment, signed by the wallet's passkey.
    func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure)
    /// Claims or declines a payment sent to this wallet's phone number, with the code the relay sent there.
    func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure)
}

/// What the app uses when there is no network service behind the payments (tests, previews): nothing is listed, nothing settles.
public struct NoPayments: PaymentsRepository {
    public init() {}
    public func payments(for account: StellarAddress) async throws -> [Payment] { [] }
    public func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure) {
        throw SendFailure(reason: .other, message: Copy.text("error.hiy.unavailable"))
    }
    public func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure) {
        throw SendFailure(reason: .other, message: Copy.text("error.hiy.unavailable"))
    }
}
