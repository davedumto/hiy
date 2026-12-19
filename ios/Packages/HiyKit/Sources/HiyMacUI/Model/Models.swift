import Foundation
import HiyCore
import HiyStellar

/// Someone the user can pay. In this build every person is local sample data (D-034): the name and the
/// tint come from the design, and the address is a testnet-only contract address nobody holds a key for.
public struct Person: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    /// A key of `avatarTints` in the design tokens.
    public let tintKey: String
    public let address: StellarAddress?
    /// E.164. How a person who is not on Hiy yet is reached: the money waits in the escrow for them (D-039).
    public let phone: String?
    /// True when `address` is a Hiy account that can accept or decline with its own passkey.
    public let isOnHiy: Bool

    public var initial: String { name.first.map { String($0).uppercased() } ?? "?" }

    public init(id: String, name: String, tintKey: String, address: StellarAddress?, phone: String? = nil, isOnHiy: Bool = false) {
        self.id = id
        self.name = name
        self.tintKey = tintKey
        self.address = address
        self.phone = phone
        self.isOnHiy = isOnHiy
    }

    /// Someone only known by an account address, such as the sender of an incoming payment.
    public static func known(address: StellarAddress) -> Person {
        let text = address.string
        let short = text.count > 12 ? "\(text.prefix(5))…\(text.suffix(4))" : text
        return Person(id: text, name: short, tintKey: "Cash", address: address, isOnHiy: address.kind == .contract)
    }

    /// How a payment to this person goes out, or nil when there is nothing to send to.
    public var route: PaymentRoute? {
        if isOnHiy, let address, address.kind == .contract { return .hiyAccount(address) }
        if let phone { return .phone(phone) }
        if let address { return .address(address) }
        return nil
    }
}

/// Where a payment goes and how (D-041).
public enum PaymentRoute: Equatable, Hashable, Sendable {
    /// A Hiy account: the money is locked in the escrow for 24 hours and the person accepts or declines with their passkey.
    case hiyAccount(StellarAddress)
    /// Not on Hiy yet: locked for 24 hours, claimed with a code sent to this phone number.
    case phone(String)
    /// A pasted address: a plain USDC transfer, no accept step (open point in D-041).
    case address(StellarAddress)

    public var usesEscrow: Bool {
        if case .address = self { return false }
        return true
    }
}

public struct Conversation: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable { case face, hiyve }
    public let id: String
    public let title: String
    public let subtitle: String
    public let kind: Kind
    public let tintKey: String
    /// The person a one-to-one conversation pays. Nil for a hiyve.
    public let person: Person?

    public init(id: String, title: String, subtitle: String, kind: Kind, tintKey: String, person: Person?) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.kind = kind
        self.tintKey = tintKey
        self.person = person
    }
}

public struct PaymentCard: Identifiable, Equatable, Sendable {
    public enum Direction: Equatable, Sendable { case sent, received }

    public enum Status: Equatable, Sendable {
        case sending
        case sent
        /// The text is what the screen shows under "Didn't send".
        case failed(String)
        /// An incoming request or payment waiting for the user to accept or decline.
        case incoming
        /// An incoming payment whose accept or decline did not go through; both buttons are offered again.
        case incomingFailed(String)
        /// Accept or decline in progress. The text is "Accepting" or "Declining".
        case working(String)
        case accepted
        /// Declined, by this person or by the recipient. The money is back with the sender.
        case declined
        /// A payment locked in the escrow, waiting for the other person. Refunded automatically at `expiresAt`.
        case waiting(expiresAt: Date)
        /// The 24 hours are over and the refund is on its way.
        case refunding
        /// The 24 hours passed and the money is back with the sender.
        case notClaimed
        /// An incoming payment that was not accepted in time; the sender got it back.
        case expired
    }

    public let id: String
    /// The escrow claim behind this card, when there is one.
    public let claimID: ClaimID?
    public let direction: Direction
    public let counterpart: String
    public let amount: USDCAmount
    public let reason: String
    public var status: Status
    /// True when the card is part of the labelled local sample data and not a transfer on the network.
    public let isSample: Bool
    /// True when the money is held for someone who is not on Hiy yet, so the words are the claim's (a phone number, no account).
    public let heldForNonUser: Bool

    /// The card id of an escrow payment: the same in the sender's thread, the recipient's thread and the relay's list.
    public static func id(for claimID: ClaimID) -> String { "claim-\(claimID.hex)" }

    public init(
        id: String, direction: Direction, counterpart: String, amount: USDCAmount, reason: String, status: Status, isSample: Bool,
        claimID: ClaimID? = nil, heldForNonUser: Bool = false
    ) {
        self.id = id
        self.claimID = claimID
        self.direction = direction
        self.counterpart = counterpart
        self.amount = amount
        self.reason = reason
        self.status = status
        self.isSample = isSample
        self.heldForNonUser = heldForNonUser
    }
}

public enum ThreadItem: Identifiable, Equatable, Sendable {
    case day(id: String, label: String)
    case text(id: String, fromThem: Bool, text: String)
    case voice(id: String, fromThem: Bool, seconds: Int)
    case payment(PaymentCard)

    public var id: String {
        switch self {
        case .day(let id, _), .text(let id, _, _), .voice(let id, _, _): return id
        case .payment(let card): return card.id
        }
    }
}

/// A line in the wallet's history.
public struct WalletEntry: Identifiable, Equatable, Sendable {
    public let id: String
    public let day: String
    public let title: String
    public let detail: String
    public let amountText: String
    public let tintKey: String?

    public init(id: String, day: String, title: String, detail: String, amountText: String, tintKey: String?) {
        self.id = id
        self.day = day
        self.title = title
        self.detail = detail
        self.amountText = amountText
        self.tintKey = tintKey
    }
}
