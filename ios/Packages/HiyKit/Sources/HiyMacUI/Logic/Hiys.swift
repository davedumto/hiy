import Foundation
import HiyCore
import HiyStellar

/// A hiy the user has confirmed, ready to send. `claimID` is chosen once per hiy on the device, so a retry of
/// the same hiy names the same escrow claim and the contract refuses a second one.
public struct OutgoingHiy: Equatable, Sendable {
    public let from: StellarAddress
    public let route: HiyRoute
    public let amount: USDCAmount
    public let reason: String
    public let claimID: ClaimID
    /// The ask this hiy pays, when it does (D-077).
    public let askID: String?
    /// A voice note already uploaded for this recipient (D-079).
    public let voiceID: String?
    /// The bill whose share this hiy pays, when it does (D-091).
    public let billID: String?

    public init(from: StellarAddress, route: HiyRoute, amount: USDCAmount, reason: String, claimID: ClaimID, askID: String? = nil, voiceID: String? = nil, billID: String? = nil) {
        self.billID = billID
        self.askID = askID
        self.voiceID = voiceID
        self.from = from
        self.route = route
        self.amount = amount
        self.reason = reason
        self.claimID = claimID
    }
}

/// One escrowed hiy from this wallet's point of view: sent by it or sent to it.
public struct Hiy: Identifiable, Equatable, Sendable {
    public enum Direction: Equatable, Sendable { case sent, received }

    public var id: ClaimID { claimID }
    public let claimID: ClaimID
    public let direction: Direction
    /// The other side. `nil` for a hiy sent to a phone number that has no account yet.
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

    /// The relay's record seen from `account`. A claim the account neither sent nor received is not its hiy.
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

    /// What the thread's card shows. The contract's state decides; the clock only tells an open hiy apart
    /// from one whose 24 hours are up and whose refund has not landed yet.
    public func cardStatus(now: Date) -> HiyCard.Status {
        let overdue = now >= expiresAt
        switch (direction, state) {
        case (.sent, .open): return overdue ? .refunding : .waiting(expiresAt: expiresAt)
        case (.sent, .accepted): return .accepted
        case (.sent, .declined): return .declined
        case (.sent, .refunded): return .notClaimed
        case (.received, .open): return overdue ? .expired : .incoming
        case (.received, .accepted): return .accepted
        case (.received, .declined): return .declined
        case (.received, .refunded): return .expired
        }
    }
}

/// A hiy that went straight from one wallet to another (D-063): nothing to accept, nothing to take back.
public struct DirectHiy: Identifiable, Equatable, Sendable {
    /// The thread's card id. The sender's own card has the same one, so the relay's record never doubles it.
    public let id: String
    public let direction: Hiy.Direction
    public let counterpart: StellarAddress
    public let amount: USDCAmount
    public let reason: String
    public let createdAt: Date
    /// False while the transaction is still being confirmed.
    public let settled: Bool
    public let txHash: String?
    public let voice: VoiceNote?

    public init(id: String, direction: Hiy.Direction, counterpart: StellarAddress, amount: USDCAmount, reason: String, createdAt: Date, settled: Bool, txHash: String?, voice: VoiceNote? = nil) {
        self.voice = voice
        self.id = id
        self.direction = direction
        self.counterpart = counterpart
        self.amount = amount
        self.reason = reason
        self.createdAt = createdAt
        self.settled = settled
        self.txHash = txHash
    }

    public static func cardID(forKey key: String) -> String { "direct-\(key)" }

    /// The relay's record seen from `account`; nil when the account is neither side.
    public init?(_ record: DirectHiyRecord, as account: StellarAddress) {
        let direction: Hiy.Direction
        let counterpart: StellarAddress
        if record.from == account { direction = .sent; counterpart = record.to } else if record.to == account { direction = .received; counterpart = record.from } else { return nil }
        self.init(
            id: Self.cardID(forKey: record.idempotencyKey), direction: direction, counterpart: counterpart, amount: record.amount, reason: record.reason,
            createdAt: Date(timeIntervalSince1970: TimeInterval(record.createdAt) / 1000), settled: record.state == .success, txHash: record.txHash,
            voice: record.voice.map { VoiceNote(id: $0.id, durationMs: $0.durationMs) })
    }

    public var cardStatus: HiyCard.Status {
        switch direction {
        case .sent: return settled ? .sent : .sending
        case .received: return .received
        }
    }
}

public enum SettleOp: Equatable, Sendable {
    case accept
    case decline
}

/// Everything the app knows about the wallet's escrowed hiys, and the two things the recipient can do with
/// one. The screens use this and never the relay directly, so the sample data and the real data are one seam.
public protocol HiysRepository: Sendable {
    /// The wallet's hiys, newest first. The relay follows the contract's state.
    func hiys(for account: StellarAddress) async throws -> [Hiy]
    /// The hiys that went straight to or from the wallet, newest first (D-063).
    func directHiys(for account: StellarAddress) async throws -> [DirectHiy]
    /// Accepts (money to the wallet) or declines (money back to the sender) an incoming hiy, signed by the wallet's passkey.
    func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure)
    /// Claims or declines a hiy sent to this wallet's phone number, with the code the relay sent there.
    func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure)
}

extension HiysRepository {
    /// A repository with no direct hiys to list (a fake that only knows escrow hiys).
    public func directHiys(for account: StellarAddress) async throws -> [DirectHiy] { [] }
}

/// What the app uses when there is no network service behind the hiys (tests, previews): nothing is listed, nothing settles.
public struct NoHiys: HiysRepository {
    public init() {}
    public func hiys(for account: StellarAddress) async throws -> [Hiy] { [] }
    public func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure) {
        throw SendFailure(reason: .other, message: Copy.text("error.hiy.unavailable"))
    }
    public func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure) {
        throw SendFailure(reason: .other, message: Copy.text("error.hiy.unavailable"))
    }
}
