import Foundation
import HiyCore
import HiyStellar

/// A hiyve from this wallet's point of view (D-091): two to twelve Hiy accounts, this one among them.
public struct Hiyve: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let creator: StellarAddress
    public let members: [StellarAddress]
    public let createdAt: Date

    public init(id: String, name: String, creator: StellarAddress, members: [StellarAddress], createdAt: Date) {
        self.id = id
        self.name = name
        self.creator = creator
        self.members = members
        self.createdAt = createdAt
    }

    public init(_ record: HiyveRecord) {
        self.init(id: record.id, name: record.name, creator: record.creator, members: record.members.map(\.address), createdAt: Date(timeIntervalSince1970: TimeInterval(record.createdAt)))
    }

    /// The most people a hiyve holds, this wallet included (the relay enforces it too).
    public static let maxMembers = 12
    public static let maxNameLength = 40

    /// The colours a hiyve's avatar can have (keys of the design's avatar tints), chosen from its id so it never changes.
    public static let tintKeys = ["Flat 4B", "Sunday lunch"]
    public var tintKey: String {
        let sum = id.utf8.reduce(0) { ($0 &+ Int($1)) }
        return Self.tintKeys[sum % Self.tintKeys.count]
    }

    /// The conversation id of a hiyve in the app.
    public var conversationID: String { Self.conversationID(for: id) }
    public static func conversationID(for id: String) -> String { "hiyve-\(id)" }
}

/// One person's part of a bill.
public struct BillShare: Identifiable, Equatable, Sendable {
    public var id: String { address.string }
    public let address: StellarAddress
    public let amount: USDCAmount
    public let isPaid: Bool
    public let paidTxHash: String?

    public init(address: StellarAddress, amount: USDCAmount, isPaid: Bool, paidTxHash: String? = nil) {
        self.address = address
        self.amount = amount
        self.isPaid = isPaid
        self.paidTxHash = paidTxHash
    }
}

/// A bill: something its creator already paid, divided evenly. Everyone else pays the creator back with a hiy (D-091).
public struct Bill: Identifiable, Equatable, Sendable {
    public let id: String
    public let hiyveID: String
    public let creator: StellarAddress
    public let title: String
    public let total: USDCAmount
    public let isSettled: Bool
    public let createdAt: Date
    public let shares: [BillShare]

    public init(id: String, hiyveID: String, creator: StellarAddress, title: String, total: USDCAmount, isSettled: Bool, createdAt: Date, shares: [BillShare]) {
        self.id = id
        self.hiyveID = hiyveID
        self.creator = creator
        self.title = title
        self.total = total
        self.isSettled = isSettled
        self.createdAt = createdAt
        self.shares = shares
    }

    public init(_ record: BillRecord) {
        self.init(
            id: record.id, hiyveID: record.hiyveID, creator: record.creator, title: record.title, total: record.total, isSettled: record.state == .settled,
            createdAt: Date(timeIntervalSince1970: TimeInterval(record.createdAt)),
            shares: record.shares.map { BillShare(address: $0.address, amount: $0.amount, isPaid: $0.state == .paid, paidTxHash: $0.paidTxHash) })
    }

    public func share(of account: StellarAddress) -> BillShare? { shares.first { $0.address == account } }

    /// What has come in so far, by base units.
    public var collected: USDCAmount {
        let sum = shares.filter(\.isPaid).reduce(Int64(0)) { $0 + $1.amount.baseUnits }
        return (try? USDCAmount(baseUnits: sum)) ?? .zero
    }

    public var paidCount: Int { shares.filter(\.isPaid).count }

    /// The share this account still owes the creator, or nil when it owes nothing (it is the creator, has no share, or paid).
    public func owed(by account: StellarAddress) -> BillShare? {
        guard account != creator, !isSettled, let share = share(of: account), !share.isPaid else { return nil }
        return share
    }

    /// The even division of `total` among `payers`: the same as the relay's, so a preview is exactly what the bill will be.
    /// The remainder, fewer base units than there are people, goes one unit each to the first addresses in sorted order.
    public static func divide(_ total: USDCAmount, among payers: [StellarAddress]) -> [(address: StellarAddress, amount: USDCAmount)] {
        let sorted = Array(Set(payers)).sorted { $0.string < $1.string }
        guard !sorted.isEmpty else { return [] }
        let count = Int64(sorted.count)
        let base = total.baseUnits / count
        let extra = Int(total.baseUnits % count)
        return sorted.enumerated().compactMap { index, address in
            (try? USDCAmount(baseUnits: base + (index < extra ? 1 : 0))).map { (address, $0) }
        }
    }
}

/// A share being paid: what the send flow needs to know about the bill.
public struct ShareToPay: Equatable, Sendable {
    public let billID: String
    public let title: String
    public let amount: USDCAmount
    public init(billID: String, title: String, amount: USDCAmount) {
        self.billID = billID
        self.title = title
        self.amount = amount
    }
}

/// Why a hiyve action did not go through, in the words of the screen.
public struct HiyveFailure: Error, Equatable, Sendable {
    public let message: String
    public let cancelled: Bool
    public init(message: String, cancelled: Bool = false) {
        self.message = message
        self.cancelled = cancelled
    }
}

/// Hiyves and bills, as the Mac uses them. The screens use this and never the relay.
public protocol HiyvesRepository: Sendable {
    func hiyves() async throws -> [Hiyve]
    func bills(of hiyveID: String) async throws -> [Bill]
    func create(name: String, members: [StellarAddress], idempotencyKey: String) async throws(HiyveFailure) -> Hiyve
    func createBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String) async throws(HiyveFailure) -> Bill
}

/// What the app uses when there is no network service behind hiyves (tests, previews).
public struct NoHiyves: HiyvesRepository {
    public init() {}
    public func hiyves() async throws -> [Hiyve] { [] }
    public func bills(of hiyveID: String) async throws -> [Bill] { [] }
    public func create(name: String, members: [StellarAddress], idempotencyKey: String) async throws(HiyveFailure) -> Hiyve {
        throw HiyveFailure(message: Copy.text("error.hiy.unavailable"))
    }
    public func createBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String) async throws(HiyveFailure) -> Bill {
        throw HiyveFailure(message: Copy.text("error.hiy.unavailable"))
    }
}

/// The real hiyves: the relay, with a session opened by the wallet's own passkey (the same one asks use).
public struct RelayHiyves: HiyvesRepository {
    private let relay: RelayClient
    private let auth: SessionAuthorizer

    public init(relay: RelayClient, sessions: SessionKeeper) {
        self.relay = relay
        self.auth = SessionAuthorizer(sessions: sessions)
    }

    public func hiyves() async throws -> [Hiyve] {
        try await auth.run(userInitiated: false) { [relay] token in try await relay.listHiyves(token: token) }.map(Hiyve.init)
    }

    public func bills(of hiyveID: String) async throws -> [Bill] {
        try await auth.run(userInitiated: false) { [relay] token in try await relay.listBills(token: token, hiyveID: hiyveID) }.map(Bill.init)
    }

    public func create(name: String, members: [StellarAddress], idempotencyKey: String) async throws(HiyveFailure) -> Hiyve {
        do {
            return Hiyve(try await auth.run(userInitiated: true) { [relay] token in try await relay.createHiyve(token: token, name: name, members: members, idempotencyKey: idempotencyKey) })
        } catch { throw Self.failure(for: error) }
    }

    public func createBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String) async throws(HiyveFailure) -> Bill {
        do {
            return Bill(try await auth.run(userInitiated: true) { [relay] token in
                try await relay.createBill(token: token, hiyveID: hiyveID, title: title, total: total, owing: owing, includeMe: includeMe, idempotencyKey: idempotencyKey)
            })
        } catch { throw Self.failure(for: error) }
    }

    static func failure(for error: any Error) -> HiyveFailure {
        guard let relay = error as? RelayError else { return HiyveFailure(message: Copy.text("error.hiyve.cancelled"), cancelled: true) }
        switch relay {
        case .transport: return HiyveFailure(message: Copy.text("error.offline"))
        case .server(_, "not_found", _, _): return HiyveFailure(message: Copy.text("error.hiyve.notFound"))
        case .server(_, "rate_limited", _, _): return HiyveFailure(message: Copy.text("error.hiyve.tooMany"))
        default: return HiyveFailure(message: Copy.text("error.hiyve.failed"))
        }
    }
}

// MARK: Honeycomb

/// The shape of the honeycomb (2 to 12 cells): how many in each row, and where each cell's centre is. Pure, so it can be tested.
public enum HoneycombLayout {
    /// A pointy hexagon is this much as wide as it is tall (the square root of three over two), exactly, so neighbours touch with no gap.
    public static let widthOverHeight = 3.0.squareRoot() / 2

    /// People per row: a pair or a trio in one row, up to six in two rows of three, then rows of four. The rows are as even as they can be, the longer ones first.
    public static func rowCounts(_ n: Int) -> [Int] {
        guard n > 0 else { return [] }
        let perRow = n <= 3 ? n : (n <= 6 ? 3 : 4)
        let rows = (n + perRow - 1) / perRow
        let base = n / rows
        let extra = n % rows
        return (0..<rows).map { $0 < extra ? base + 1 : base }
    }

    /// The centre of every cell for pointy-topped hexagons `cell` wide, rows touching like a honeycomb, the whole thing centred on (0, 0).
    public static func centers(count: Int, cell: Double) -> [(x: Double, y: Double)] {
        let counts = rowCounts(count)
        let rowHeight = cell * widthOverHeight // a pointy hexagon is cell / widthOverHeight tall; rows sit three quarters of that apart
        var points: [(x: Double, y: Double)] = []
        for (row, c) in counts.enumerated() {
            // Rows of the same length alternate by half a cell; a shorter row sits in the gaps of the longer one.
            let rowWidth = Double(c - 1) * cell
            let widest = Double((counts.max() ?? c) - 1) * cell
            let shift = counts.allSatisfy({ $0 == c }) ? (row % 2 == 1 ? cell / 2 : 0) : 0
            let start = (widest - rowWidth) / 2 + shift
            for i in 0..<c { points.append((start + Double(i) * cell, Double(row) * rowHeight)) }
        }
        guard let minX = points.map(\.x).min(), let maxX = points.map(\.x).max(), let maxY = points.map(\.y).max() else { return [] }
        return points.map { ($0.x - (minX + maxX) / 2, $0.y - maxY / 2) }
    }
}
