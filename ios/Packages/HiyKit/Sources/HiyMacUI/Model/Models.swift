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
    /// `kemi` for `@kemi`, when the person was found by tag.
    public let tag: String?

    public var initial: String { name.first.map { String($0).uppercased() } ?? "?" }

    public init(id: String, name: String, tintKey: String, address: StellarAddress?, phone: String? = nil, isOnHiy: Bool = false, tag: String? = nil) {
        self.tag = tag
        self.id = id
        self.name = name
        self.tintKey = tintKey
        self.address = address
        self.phone = phone
        self.isOnHiy = isOnHiy
    }

    /// Someone only known by an account address, such as the sender of an incoming hiy.
    public static func known(address: StellarAddress) -> Person {
        let text = address.string
        let short = text.count > 12 ? "\(text.prefix(5))…\(text.suffix(4))" : text
        return Person(id: text, name: short, tintKey: "Cash", address: address, isOnHiy: address.kind == .contract)
    }

    /// How a hiy to this person goes out, or nil when there is nothing to send to.
    public var route: HiyRoute? {
        if isOnHiy, let address, address.kind == .contract { return .hiyAccount(address) }
        if let phone { return .phone(phone) }
        if let address { return .address(address) }
        return nil
    }
}

/// Where a hiy goes and how (D-041).
public enum HiyRoute: Equatable, Hashable, Sendable {
    /// A Hiy account: one direct transfer, no escrow and nothing for the person to accept (W1, D-063).
    case hiyAccount(StellarAddress)
    /// Not on Hiy yet: locked for 24 hours, claimed with a code sent to this phone number.
    case phone(String)
    /// A pasted address: a plain USDC transfer, no accept step (open point in D-041).
    case address(StellarAddress)

    /// Only a phone number not on Hiy is held in the escrow.
    public var usesEscrow: Bool {
        if case .phone = self { return true }
        return false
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

public struct HiyCard: Identifiable, Equatable, Sendable {
    public enum Direction: Equatable, Sendable { case sent, received }

    public enum Status: Equatable, Sendable {
        case sending
        case sent
        /// The text is what the screen shows under "Didn't send".
        case failed(String)
        /// An incoming request or hiy waiting for the user to accept or decline.
        case incoming
        /// An incoming hiy whose accept or decline did not go through; both buttons are offered again.
        case incomingFailed(String)
        /// Accept or decline in progress. The text is "Accepting" or "Declining".
        case working(String)
        case accepted
        /// A hiy that came straight to this wallet: it needs nothing from the person (D-063).
        case received
        /// Declined, by this person or by the recipient. The money is back with the sender.
        case declined
        /// A hiy locked in the escrow, waiting for the other person. Refunded automatically at `expiresAt`.
        case waiting(expiresAt: Date)
        /// The 24 hours are over and the refund is on its way.
        case refunding
        /// The 24 hours passed and the money is back with the sender.
        case notClaimed
        /// An incoming hiy that was not accepted in time; the sender got it back.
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
    /// When the hiy was made. Shown as the time on the card.
    public let createdAt: Date?
    /// What the Details row shows: the other side's account and the transaction. Both optional.
    /// The other side's Hiy tag (`kemi`), when known. A wallet address is never shown to a person.
    public let counterpartTag: String?
    public let txHash: String?
    /// The voice note that came with the hiy, if any (D-079).
    public var voice: VoiceNote?

    /// The card id of an escrow hiy: the same in the sender's thread, the recipient's thread and the relay's list.
    public static func id(for claimID: ClaimID) -> String { "claim-\(claimID.hex)" }

    public init(
        id: String, direction: Direction, counterpart: String, amount: USDCAmount, reason: String, status: Status, isSample: Bool,
        claimID: ClaimID? = nil, heldForNonUser: Bool = false, createdAt: Date? = nil, counterpartTag: String? = nil, txHash: String? = nil, voice: VoiceNote? = nil
    ) {
        self.voice = voice
        self.createdAt = createdAt
        self.counterpartTag = counterpartTag
        self.txHash = txHash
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

/// An ask in a thread (D-077): "You asked Tobi", "Tobi asked you", and where it stands.
public struct AskCard: Identifiable, Equatable, Sendable {
    public let ask: Ask
    /// The other side's name as the thread shows it.
    public let counterpart: String
    /// Cancelling or declining is in progress.
    public var isWorking = false
    /// What went wrong the last time the person tried to cancel or decline it.
    public var failure: String?

    public var id: String { "ask-\(ask.id)" }

    public init(ask: Ask, counterpart: String, isWorking: Bool = false, failure: String? = nil) {
        self.ask = ask
        self.counterpart = counterpart
        self.isWorking = isWorking
        self.failure = failure
    }
}

/// One person of a hiyve as the thread draws them: a cell of the honeycomb.
public struct HiyveMember: Identifiable, Equatable, Sendable {
    public var id: String { address.string }
    public let address: StellarAddress
    public let name: String
    public let tintKey: String
    public let isMe: Bool

    public init(address: StellarAddress, name: String, tintKey: String, isMe: Bool) {
        self.address = address
        self.name = name
        self.tintKey = tintKey
        self.isMe = isMe
    }
}

/// The top of a hiyve's thread: who is in it.
public struct HiyveCard: Identifiable, Equatable, Sendable {
    public let hiyveID: String
    public let name: String
    public let members: [HiyveMember]
    public var id: String { "hiyve-card-\(hiyveID)" }

    public init(hiyveID: String, name: String, members: [HiyveMember]) {
        self.hiyveID = hiyveID
        self.name = name
        self.members = members
    }
}

/// A bill in a hiyve's thread (D-091): what it is, who has paid their share, and what this wallet can do.
public struct BillCard: Identifiable, Equatable, Sendable {
    public let bill: Bill
    public let members: [HiyveMember]
    /// This wallet's account, to tell which share is its own.
    public let me: StellarAddress
    public var id: String { "bill-\(bill.id)" }

    public init(bill: Bill, members: [HiyveMember], me: StellarAddress) {
        self.bill = bill
        self.members = members
        self.me = me
    }

    /// The share this wallet still owes, if any.
    public var myOwedShare: BillShare? { bill.owed(by: me) }
    public var iPaidTheBill: Bool { bill.creator == me }
    public func member(_ address: StellarAddress) -> HiyveMember? { members.first { $0.address == address } }
}

public enum ThreadItem: Identifiable, Equatable, Sendable {
    case day(id: String, label: String)
    case text(id: String, fromThem: Bool, text: String)
    case voice(id: String, fromThem: Bool, seconds: Int)
    case hiy(HiyCard)
    case ask(AskCard)
    case hiyve(HiyveCard)
    case bill(BillCard)

    public var id: String {
        switch self {
        case .day(let id, _), .text(let id, _, _), .voice(let id, _, _): return id
        case .hiy(let card): return card.id
        case .ask(let card): return card.id
        case .hiyve(let card): return card.id
        case .bill(let card): return card.id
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
