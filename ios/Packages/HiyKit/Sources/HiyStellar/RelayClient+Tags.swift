import Foundation
import HiyCore

// The client side of the tag directory and the testnet faucet (D-064).

/// A tag and the wallet that has it.
public struct TagRecord: Sendable, Equatable, Decodable {
    public let tag: String
    public let address: StellarAddress

    private enum CodingKeys: String, CodingKey { case tag, address }

    public init(tag: String, address: StellarAddress) {
        self.tag = tag
        self.address = address
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tag = try c.decode(String.self, forKey: .tag)
        do { address = try StellarAddress(try c.decode(String.self, forKey: .address), expecting: .contract) } catch let error as DecodingError { throw error } catch {
            throw DecodingError.dataCorruptedError(forKey: .address, in: c, debugDescription: "not a wallet address")
        }
    }
}

/// What the faucet sent.
public struct FaucetGrant: Sendable, Equatable, Decodable {
    public let amount: USDCAmount
    public let txHash: String
}

public enum TagRules {
    public static let minimumLength = 3
    public static let maximumLength = 20

    /// What a person typed, as a tag: no `@`, lower case. `nil` when it cannot be a tag (3 to 20 of a-z, 0-9, `_`).
    public static func normalized(_ input: String) -> String? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let tag = (text.hasPrefix("@") ? String(text.dropFirst()) : text).lowercased()
        guard (minimumLength...maximumLength).contains(tag.count),
              tag.unicodeScalars.allSatisfy({ ($0.value >= 97 && $0.value <= 122) || ($0.value >= 48 && $0.value <= 57) || $0 == "_" })
        else { return nil }
        return tag
    }
}

private struct TagBody: Encodable {
    let tag: String
    let signed: SignedFields

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(tag, forKey: .tag)
        try c.encode(signed.address, forKey: .address)
        try c.encode(signed.publicKey, forKey: .publicKey)
        try c.encode(signed.credentialId, forKey: .credentialId)
        try c.encode(signed.nonce, forKey: .nonce)
        try c.encode(signed.expiresAt, forKey: .expiresAt)
        try c.encode(signed.assertion, forKey: .assertion)
    }

    private enum Keys: String, CodingKey { case tag, address, publicKey, credentialId, nonce, expiresAt, assertion }
}

private struct OwnTag: Decodable { let tag: String? }
private struct FaucetBody: Encodable { let account: String }

extension RelayClient {
    /// `GET /v1/tags/:tag`: the wallet that has exactly this tag, or `nil`. The relay answers an exact name only.
    public func lookupTag(_ tag: String) async throws -> TagRecord? {
        guard let name = TagRules.normalized(tag) else { return nil }
        do {
            return try await send(request(method: "GET", path: "/v1/tags/\(name)", body: nil))
        } catch RelayError.server(404, _, _, _) {
            return nil
        }
    }

    /// `GET /v1/tags?address=`: the tag this wallet has, or `nil`.
    public func tag(of account: StellarAddress) async throws -> String? {
        let own: OwnTag = try await send(request(method: "GET", path: "/v1/tags", body: nil, query: [URLQueryItem(name: "address", value: account.string)]))
        return own.tag
    }

    /// `POST /v1/tags/reserve`, signed by the wallet (`SignedAction.tagReserve`, subject: the tag).
    public func reserveTag(_ tag: String, signed: SignedFields) async throws -> TagRecord {
        try await post("/v1/tags/reserve", TagBody(tag: tag, signed: signed))
    }

    /// `POST /v1/tags/change`, signed by the wallet (`SignedAction.tagChange`, subject: the tag).
    public func changeTag(_ tag: String, signed: SignedFields) async throws -> TagRecord {
        try await post("/v1/tags/change", TagBody(tag: tag, signed: signed))
    }

    /// `POST /v1/faucet`: 20 test USDC for a new wallet. Testnet only; the relay refuses on a production network.
    public func requestFaucet(account: StellarAddress) async throws -> FaucetGrant {
        try await post("/v1/faucet", FaucetBody(account: account.string))
    }
}
