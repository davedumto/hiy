import Foundation

public enum StellarAddressError: Error, Equatable, Sendable {
    case empty
    case wrongLength(Int)
    case invalidCharacter
    case invalidChecksum
    /// A valid strkey that is a secret seed. Deliberately carries no text: the string must never be
    /// echoed into a log or an error message.
    case secretSeed
    case unsupportedVersion(UInt8)
    case wrongKind(expected: StellarAddress.Kind, actual: StellarAddress.Kind)
    case payloadLength(Int)
}

/// A Stellar address Hiy can pay or hold: a `G...` account or a `C...` contract. Muxed (`M...`),
/// secret (`S...`) and every other strkey type are rejected.
public struct StellarAddress: Sendable, Hashable, CustomStringConvertible {
    public enum Kind: Sendable, Hashable {
        case account
        case contract
    }

    public let kind: Kind
    /// The 32 bytes behind the address: an ed25519 public key or a contract id.
    public let payload: Data

    /// Parses and validates `string`. If `expected` is given, the other kind is an error.
    public init(_ string: String, expecting expected: Kind? = nil) throws {
        let (version, payload) = try StrKey.decode(string)
        switch version {
        case StrKey.accountVersion: kind = .account
        case StrKey.contractVersion: kind = .contract
        case StrKey.secretSeedVersion: throw StellarAddressError.secretSeed
        default: throw StellarAddressError.unsupportedVersion(version)
        }
        if let expected, expected != kind {
            throw StellarAddressError.wrongKind(expected: expected, actual: kind)
        }
        self.payload = payload
    }

    public init(kind: Kind, payload: Data) throws {
        guard payload.count == StrKey.payloadLength else { throw StellarAddressError.payloadLength(payload.count) }
        self.kind = kind
        self.payload = payload
    }

    /// The `G...` or `C...` text.
    public var string: String {
        StrKey.encode(version: kind == .account ? StrKey.accountVersion : StrKey.contractVersion, payload: payload)
    }

    public var description: String { string }
}

extension StellarAddress: Codable {
    public init(from decoder: any Decoder) throws {
        try self.init(try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(string)
    }
}
