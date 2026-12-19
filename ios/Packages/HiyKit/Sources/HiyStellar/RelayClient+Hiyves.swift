import Foundation
import HiyCore

// The client side of hiyves and bills (D-091): docs/relay-v1.md, "Hiyves and bills".

public struct HiyveMemberRecord: Sendable, Equatable, Decodable {
    public let address: StellarAddress
    /// Unix seconds.
    public let joinedAt: UInt64

    private enum CodingKeys: String, CodingKey { case address, joinedAt }

    public init(address: StellarAddress, joinedAt: UInt64) {
        self.address = address
        self.joinedAt = joinedAt
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        address = try RelayWire.address(c, .address)
        joinedAt = try c.decode(UInt64.self, forKey: .joinedAt)
    }
}

/// One hiyve as the relay lists it.
public struct HiyveRecord: Sendable, Equatable, Decodable {
    public let id: String
    public let name: String
    public let creator: StellarAddress
    public let createdAt: UInt64
    public let members: [HiyveMemberRecord]

    private enum CodingKeys: String, CodingKey { case id, name, creator, createdAt, members }

    public init(id: String, name: String, creator: StellarAddress, createdAt: UInt64, members: [HiyveMemberRecord]) {
        self.id = id
        self.name = name
        self.creator = creator
        self.createdAt = createdAt
        self.members = members
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = try c.decode(String.self, forKey: .id)
        guard RelayClient.isHexID(id) else { throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "not a hiyve id") }
        self.id = id
        name = try c.decode(String.self, forKey: .name)
        creator = try RelayWire.address(c, .creator)
        createdAt = try c.decode(UInt64.self, forKey: .createdAt)
        members = try c.decode([HiyveMemberRecord].self, forKey: .members)
    }
}

public enum BillState: String, Sendable, Equatable, Decodable {
    case open
    case settled
}

public enum ShareState: String, Sendable, Equatable, Decodable {
    case unpaid
    case paid
}

public struct BillShareRecord: Sendable, Equatable, Decodable {
    public let address: StellarAddress
    public let amount: USDCAmount
    public let state: ShareState
    public let paidTxHash: String?

    private enum CodingKeys: String, CodingKey { case address, amount, state, paidTxHash }

    public init(address: StellarAddress, amount: USDCAmount, state: ShareState, paidTxHash: String?) {
        self.address = address
        self.amount = amount
        self.state = state
        self.paidTxHash = paidTxHash
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        address = try RelayWire.address(c, .address)
        amount = try c.decode(USDCAmount.self, forKey: .amount)
        state = try c.decode(ShareState.self, forKey: .state)
        let hash = try c.decodeIfPresent(String.self, forKey: .paidTxHash)
        if let hash, !RelayClient.isTransactionHash(hash) { throw DecodingError.dataCorruptedError(forKey: .paidTxHash, in: c, debugDescription: "not a transaction hash") }
        paidTxHash = hash
    }
}

public struct BillRecord: Sendable, Equatable, Decodable {
    public let id: String
    public let hiyveID: String
    public let creator: StellarAddress
    public let title: String
    public let total: USDCAmount
    public let state: BillState
    public let createdAt: UInt64
    public let settledAt: UInt64?
    public let shares: [BillShareRecord]

    private enum CodingKeys: String, CodingKey { case id, hiyveId, creator, title, total, state, createdAt, settledAt, shares }

    public init(id: String, hiyveID: String, creator: StellarAddress, title: String, total: USDCAmount, state: BillState, createdAt: UInt64, settledAt: UInt64?, shares: [BillShareRecord]) {
        self.id = id
        self.hiyveID = hiyveID
        self.creator = creator
        self.title = title
        self.total = total
        self.state = state
        self.createdAt = createdAt
        self.settledAt = settledAt
        self.shares = shares
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = try c.decode(String.self, forKey: .id)
        let hiyveID = try c.decode(String.self, forKey: .hiyveId)
        guard RelayClient.isHexID(id) else { throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "not a bill id") }
        guard RelayClient.isHexID(hiyveID) else { throw DecodingError.dataCorruptedError(forKey: .hiyveId, in: c, debugDescription: "not a hiyve id") }
        self.id = id
        self.hiyveID = hiyveID
        creator = try RelayWire.address(c, .creator)
        title = try c.decode(String.self, forKey: .title)
        total = try c.decode(USDCAmount.self, forKey: .total)
        state = try c.decode(BillState.self, forKey: .state)
        createdAt = try c.decode(UInt64.self, forKey: .createdAt)
        settledAt = try c.decodeIfPresent(UInt64.self, forKey: .settledAt)
        shares = try c.decode([BillShareRecord].self, forKey: .shares)
    }
}

enum RelayWire {
    /// A contract address from the wire, or a decoding error that names the field.
    static func address<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) throws -> StellarAddress {
        do { return try StellarAddress(try c.decode(String.self, forKey: key)) } catch let error as DecodingError { throw error } catch {
            throw DecodingError.dataCorruptedError(forKey: key, in: c, debugDescription: "not a valid address")
        }
    }
}

private struct HiyvesResponse: Decodable { let hiyves: [HiyveRecord] }
private struct BillsResponse: Decodable { let bills: [BillRecord] }
private struct CreateHiyveBody: Encodable {
    let name: String?
    let members: [String]
    let idempotencyKey: String
}
private struct CreateBillBody: Encodable {
    let title: String
    let total: String
    let idempotencyKey: String
    let owing: [String]?
    let includeMe: Bool?
}

extension RelayClient {
    /// A hiyve or bill id is 16 random bytes in lower-case hex, the same shape as an ask id.
    static func isHexID(_ text: String) -> Bool { isAskID(text) }

    private func validHexID(_ id: String) throws -> String {
        guard Self.isHexID(id) else { throw RelayError.invalidResponse("not an id") }
        return id
    }

    /// `POST /v1/hiyves`: idempotent on the key. The caller is a member too; `members` are the others.
    public func createHiyve(token: String, name: String?, members: [StellarAddress], idempotencyKey: String) async throws -> HiyveRecord {
        try Self.validate(idempotencyKey: idempotencyKey)
        let label = name.flatMap { $0.isEmpty ? nil : $0 }
        return try await send(authorized("POST", "/v1/hiyves", token: token, body: CreateHiyveBody(name: label, members: members.map(\.string), idempotencyKey: idempotencyKey)))
    }

    /// `GET /v1/hiyves`: the hiyves this wallet is in.
    public func listHiyves(token: String) async throws -> [HiyveRecord] {
        let response: HiyvesResponse = try await send(authorized("GET", "/v1/hiyves", token: token))
        return response.hiyves
    }

    /// `POST /v1/hiyves/:id/bills`: a bill the caller already paid, divided evenly. `owing` nil means everyone else in the hiyve.
    public func createBill(
        token: String, hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress]?, includeMe: Bool, idempotencyKey: String
    ) async throws -> BillRecord {
        try Self.validate(idempotencyKey: idempotencyKey)
        let body = CreateBillBody(title: title, total: total.baseUnitsString, idempotencyKey: idempotencyKey, owing: owing?.map(\.string), includeMe: includeMe)
        return try await send(authorized("POST", "/v1/hiyves/\(try validHexID(hiyveID))/bills", token: token, body: body))
    }

    /// `GET /v1/hiyves/:id/bills`: newest first.
    public func listBills(token: String, hiyveID: String) async throws -> [BillRecord] {
        let response: BillsResponse = try await send(authorized("GET", "/v1/hiyves/\(try validHexID(hiyveID))/bills", token: token))
        return response.bills
    }
}
