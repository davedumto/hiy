import CryptoKit
import Foundation
import HiyCore

/// The local sample data for everything that has no backend yet (D-034): conversations, threads, voice notes, pins,
/// hiyves and bills, and the wallet history before the first real payment. It is shown with a visible
/// "Sample data" label, and nothing in it is read from or written to the network.
///
/// The one exception is each person's address: a real, valid testnet contract address derived from the
/// person's id. Nobody holds a key for it. A payment to it is a real testnet transfer that cannot be recovered.
public enum SampleData {
    public static let label = Copy.text("common.sample.label")
    public static let notice = Copy.text("common.sample.note")

    public static func address(for id: String) -> StellarAddress {
        // SHA-256 of a fixed string is 32 bytes: a valid contract id payload.
        // swiftlint:disable:next force_try
        try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("hiy-sample-person:\(id)".utf8))))
    }

    /// Tobi and Ama stand for people who are not on Hiy yet: a payment to them is locked in the escrow for 24 hours and
    /// refunded if nobody claims it (D-040), so sending to a sample person never loses money. The phone numbers are
    /// invented. Rin keeps an address nobody holds a key for and is paid with a plain transfer.
    public static let tobi = Person(id: "tobi", name: "Tobi", tintKey: "Tobi", address: address(for: "tobi"), phone: "+2348012340001")
    public static let ama = Person(id: "ama", name: "Ama", tintKey: "Ama", address: address(for: "ama"), phone: "+2348012340002")
    public static let rin = Person(id: "rin", name: "Rin", tintKey: "Bank", address: address(for: "rin"))

    public static let people = [tobi, ama, rin]

    public static let me = Conversation(
        id: "me", title: Copy.text("common.me"), subtitle: Copy.text("home.thread.subtitle.me"), kind: .face, tintKey: "Me / Kemi", person: nil)
    public static let flat4B = Conversation(
        id: "flat4b", title: "Flat 4B", subtitle: Copy.text("hiyve.sample.members", ["count": "4"]), kind: .hiyve, tintKey: "Flat 4B", person: nil)
    public static let sundayLunch = Conversation(
        id: "sunday", title: "Sunday lunch", subtitle: Copy.text("hiyve.sample.open", ["count": "3"]), kind: .hiyve, tintKey: "Sunday lunch", person: nil)
    public static let tobiConversation = Conversation(
        id: "tobi", title: "Tobi", subtitle: Copy.text("home.thread.subtitle.person"), kind: .face, tintKey: "Tobi", person: tobi)
    public static let amaConversation = Conversation(
        id: "ama", title: "Ama", subtitle: Copy.text("home.thread.subtitle.person"), kind: .face, tintKey: "Ama", person: ama)

    public static let conversations = [me, flat4B, sundayLunch, tobiConversation, amaConversation]

    /// Conversations a person can start for a payment, besides the hiyves.
    public static func conversation(for person: Person) -> Conversation? { conversations.first { $0.person == person } }

    /// How many conversations the user hosts, out of how many the plan allows (menu "1 of 3", sidebar "Hosting 1 of 3").
    public static let hostedHiyves = 1
    public static let hostedHiyveLimit = 3

    public static func amount(_ text: String) -> USDCAmount {
        // swiftlint:disable:next force_try
        try! USDCAmount(parsing: text)
    }

    /// The Me conversation with an incoming payment waiting (frame E1).
    public static func incomingCard() -> PaymentCard {
        PaymentCard(
            id: "sample-incoming-tobi", direction: .received, counterpart: "Tobi", amount: amount("12"),
            reason: "Taxi from the airport", status: .incoming, isSample: true)
    }

    public static func initialThreads() -> [String: [ThreadItem]] {
        [
            "me": [
                .payment(incomingCard()),
                .day(id: "me-d1", label: "Today 9:14"),
                .text(id: "me-t1", fromThem: false, text: "Rent is due on the 1st"),
            ],
            "tobi": [
                .day(id: "tobi-d1", label: "Mon 18:20"),
                .text(id: "tobi-t1", fromThem: true, text: "Thanks for the ride home"),
                .voice(id: "tobi-v1", fromThem: true, seconds: 12),
            ],
            "ama": [
                .day(id: "ama-d1", label: "Sun 12:02"),
                .text(id: "ama-t1", fromThem: true, text: "Are you coming on Sunday?"),
            ],
            "flat4b": [
                .day(id: "flat-d1", label: "Fri 20:05"),
                .text(id: "flat-t1", fromThem: true, text: "Internet bill is in"),
            ],
            "sunday": [],
        ]
    }

    public static func initialWalletHistory() -> [WalletEntry] {
        [
            WalletEntry(id: "w1", day: "Yesterday", title: Copy.text("balance.history.to", ["name": "Sunday lunch"]), detail: Copy.text("hiyve.card.share"), amountText: "−$48.00", tintKey: "Sunday lunch"),
            WalletEntry(id: "w2", day: "Yesterday", title: Copy.text("balance.actions.addMoney"), detail: Copy.text("balance.history.fromBank"), amountText: "+$100.00", tintKey: nil),
        ]
    }

    // MARK: Hiyve bill (frame F4)

    public struct HiyveShare: Identifiable, Equatable, Sendable {
        public enum State: Equatable, Sendable { case paid, joined, yourShare }
        public let id: String
        public let name: String
        public let tintKey: String
        public let amount: USDCAmount
        public var state: State
    }

    public struct Hiyve: Equatable, Sendable {
        public let title: String
        public let total: USDCAmount
        public var shares: [HiyveShare]

        public var settled: USDCAmount {
            // Integer sum of base units; the shares are small, so this cannot overflow Int64.
            let sum = shares.filter { $0.state == .paid }.reduce(Int64(0)) { $0 + $1.amount.baseUnits }
            return (try? USDCAmount(baseUnits: sum)) ?? .zero
        }

        /// 0...1, by base units (never a Double of money; this is only the width of a bar).
        public var progress: Double {
            guard total.baseUnits > 0 else { return 0 }
            return Double(settled.baseUnits) / Double(total.baseUnits)
        }

        public var yourShare: HiyveShare? { shares.first { $0.id == "you" } }
    }

    public static func sundayLunchHiyve() -> Hiyve {
        Hiyve(
            title: "Sunday lunch", total: amount("120"),
            shares: [
                HiyveShare(id: "tobi", name: "Tobi", tintKey: "Tobi", amount: amount("36"), state: .paid),
                HiyveShare(id: "ama", name: "Ama", tintKey: "Ama", amount: amount("36"), state: .joined),
                HiyveShare(id: "you", name: "You", tintKey: "Me / Kemi", amount: amount("48"), state: .yourShare),
            ])
    }
}
