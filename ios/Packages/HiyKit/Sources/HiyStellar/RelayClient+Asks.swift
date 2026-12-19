import Foundation
import HiyCore

// The client side of sessions and asks (D-077, D-078): docs/relay-v1.md, "Sessions and asks".

/// A signed-in session: one Touch ID signature, kept for up to 24 hours. It covers asks and nothing that moves money.
public struct RelaySession: Sendable, Equatable, Decodable {
    public let token: String
    /// Unix seconds.
    public let expiresAt: UInt64
    public init(token: String, expiresAt: UInt64) {
        self.token = token
        self.expiresAt = expiresAt
    }
}

public enum AskState: String, Sendable, Equatable, Decodable {
    case open
    case paid
    case declined
    case cancelled
}

/// One ask as the relay lists it: `asker` wants `amount` from `payer`.
public struct AskRecord: Sendable, Equatable, Decodable {
    public let id: String
    public let asker: StellarAddress
    public let payer: StellarAddress
    public let amount: USDCAmount
    public let reason: String
    public let state: AskState
    /// Unix seconds.
    public let createdAt: UInt64
    public let updatedAt: UInt64
    public let paidTxHash: String?

    public init(
        id: String, asker: StellarAddress, payer: StellarAddress, amount: USDCAmount, reason: String, state: AskState,
        createdAt: UInt64, updatedAt: UInt64, paidTxHash: String?
    ) {
        self.id = id
        self.asker = asker
        self.payer = payer
        self.amount = amount
        self.reason = reason
        self.state = state
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.paidTxHash = paidTxHash
    }

    private enum CodingKeys: String, CodingKey { case id, asker, payer, amount, reason, state, createdAt, updatedAt, paidTxHash }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func address(_ key: CodingKeys) throws -> StellarAddress {
            do { return try StellarAddress(try c.decode(String.self, forKey: key)) } catch let error as DecodingError { throw error } catch {
                throw DecodingError.dataCorruptedError(forKey: key, in: c, debugDescription: "not a valid address")
            }
        }
        let id = try c.decode(String.self, forKey: .id)
        guard RelayClient.isAskID(id) else { throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "not an ask id") }
        self.id = id
        asker = try address(.asker)
        payer = try address(.payer)
        amount = try c.decode(USDCAmount.self, forKey: .amount)
        reason = try c.decode(String.self, forKey: .reason)
        state = try c.decode(AskState.self, forKey: .state)
        createdAt = try c.decode(UInt64.self, forKey: .createdAt)
        updatedAt = try c.decode(UInt64.self, forKey: .updatedAt)
        let hash = try c.decodeIfPresent(String.self, forKey: .paidTxHash)
        if let hash, !RelayClient.isTransactionHash(hash) { throw DecodingError.dataCorruptedError(forKey: .paidTxHash, in: c, debugDescription: "not a transaction hash") }
        paidTxHash = hash
    }
}

private struct AsksResponse: Decodable { let asks: [AskRecord] }
private struct EmptyBody: Encodable {}
private struct EmptyResponse: Decodable {}
private struct CreateAskBody: Encodable {
    let to: String
    let amount: String
    let reason: String?
    let idempotencyKey: String
}
private struct SessionBody: Encodable {
    let signed: SignedFields
    func encode(to encoder: any Encoder) throws { try signed.encode(to: encoder) }
}

extension RelayClient {
    /// An ask id is 16 random bytes in lower-case hex.
    static func isAskID(_ text: String) -> Bool {
        text.utf8.count == 32 && text.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    private func authorized(_ method: String, _ path: String, token: String, body: (any Encodable)? = nil, query: [URLQueryItem] = []) throws -> URLRequest {
        var request = self.request(method: method, path: path, body: try body.map { try JSONEncoder().encode(AnyEncodable($0)) }, query: query)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    /// `POST /v1/session`, signed by the wallet (`SignedAction.sessionOpen`, subject `session`).
    public func openSession(signed: SignedFields) async throws -> RelaySession {
        try await post("/v1/session", SessionBody(signed: signed))
    }

    /// `DELETE /v1/session`: signs this token out.
    public func closeSession(token: String) async throws {
        let _: EmptyResponse = try await send(authorized("DELETE", "/v1/session", token: token))
    }

    /// `POST /v1/asks`: idempotent on the key.
    public func createAsk(token: String, to payer: StellarAddress, amount: USDCAmount, reason: String?, idempotencyKey: String) async throws -> AskRecord {
        try Self.validate(idempotencyKey: idempotencyKey)
        let note = reason.flatMap { $0.isEmpty ? nil : $0 }
        return try await send(authorized("POST", "/v1/asks", token: token, body: CreateAskBody(to: payer.string, amount: amount.baseUnitsString, reason: note, idempotencyKey: idempotencyKey)))
    }

    /// `GET /v1/asks?since=`: the asks this wallet made or was asked, changed at or after `since` (Unix seconds).
    public func listAsks(token: String, since: UInt64 = 0) async throws -> [AskRecord] {
        let response: AsksResponse = try await send(authorized("GET", "/v1/asks", token: token, query: since == 0 ? [] : [URLQueryItem(name: "since", value: String(since))]))
        return response.asks
    }

    /// `POST /v1/asks/:id/cancel`: the asker, while it is open.
    public func cancelAsk(token: String, id: String) async throws -> AskRecord {
        try await send(authorized("POST", "/v1/asks/\(try validAskID(id))/cancel", token: token, body: EmptyBody()))
    }

    /// `POST /v1/asks/:id/decline`: the payer, while it is open.
    public func declineAsk(token: String, id: String) async throws -> AskRecord {
        try await send(authorized("POST", "/v1/asks/\(try validAskID(id))/decline", token: token, body: EmptyBody()))
    }

    private func validAskID(_ id: String) throws -> String {
        guard Self.isAskID(id) else { throw RelayError.invalidResponse("not an ask id") }
        return id
    }
}

private struct AnyEncodable: Encodable {
    let value: any Encodable
    init(_ value: any Encodable) { self.value = value }
    func encode(to encoder: any Encoder) throws { try value.encode(to: encoder) }
}
