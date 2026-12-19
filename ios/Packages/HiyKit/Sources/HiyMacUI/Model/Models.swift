import Foundation
import HiyCore

/// Someone the user can pay. In this build every person is local sample data (D-034): the name and the
/// tint come from the design, and the address is a testnet-only contract address nobody holds a key for.
public struct Person: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    /// A key of `avatarTints` in the design tokens.
    public let tintKey: String
    public let address: StellarAddress?

    public var initial: String { name.first.map { String($0).uppercased() } ?? "?" }

    public init(id: String, name: String, tintKey: String, address: StellarAddress?) {
        self.id = id
        self.name = name
        self.tintKey = tintKey
        self.address = address
    }
}

public struct Channel: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable { case person, group }
    public let id: String
    public let title: String
    public let subtitle: String
    public let kind: Kind
    public let tintKey: String
    /// The person a one-to-one channel pays. Nil for a group.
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
        case accepted
        case declined
    }

    public let id: String
    public let direction: Direction
    public let counterpart: String
    public let amount: USDCAmount
    public let reason: String
    public var status: Status
    /// True when the card is part of the labelled local sample data and not a transfer on the network.
    public let isSample: Bool

    public init(id: String, direction: Direction, counterpart: String, amount: USDCAmount, reason: String, status: Status, isSample: Bool) {
        self.id = id
        self.direction = direction
        self.counterpart = counterpart
        self.amount = amount
        self.reason = reason
        self.status = status
        self.isSample = isSample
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
