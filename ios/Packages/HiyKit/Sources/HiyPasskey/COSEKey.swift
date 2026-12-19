import CryptoKit
import Foundation

public enum COSEError: Error, Equatable, Sendable {
    case notAMap
    case missingField(Int64)
    case unexpectedValue(field: Int64)
    case coordinateLength(field: Int64, length: Int)
    case pointNotOnCurve
}

/// A COSE_Key for ES256 (kty 2, alg -7, crv 1), the only key type Hiy accepts.
/// Labels: 1 = kty, 3 = alg, -1 = crv, -2 = x, -3 = y (RFC 9053).
public struct COSEP256Key: Equatable, Sendable {
    public let x: Data
    public let y: Data

    /// `0x04 || x || y`: the 65-byte SEC1 uncompressed point. This is the prefix of the
    /// `key_data` an OZ WebAuthn signer needs (docs/spikes/C-oz-smart-account.md, section 2).
    public var uncompressed65: Data { Data([0x04]) + x + y }

    init(cbor: CBORValue) throws {
        guard case .map = cbor else { throw COSEError.notAMap }
        try Self.require(cbor, label: 1, equals: 2)
        try Self.require(cbor, label: 3, equals: -7)
        try Self.require(cbor, label: -1, equals: 1)
        x = try Self.coordinate(cbor, label: -2)
        y = try Self.coordinate(cbor, label: -3)
        // A 32-byte x and y can still be off the curve; ask CryptoKit to validate the point.
        guard (try? P256.Signing.PublicKey(x963Representation: uncompressed65)) != nil else {
            throw COSEError.pointNotOnCurve
        }
    }

    private static func require(_ map: CBORValue, label: Int64, equals expected: Int64) throws {
        guard let value = map.mapValue(forIntegerKey: label) else { throw COSEError.missingField(label) }
        guard value.integerValue == expected else { throw COSEError.unexpectedValue(field: label) }
    }

    private static func coordinate(_ map: CBORValue, label: Int64) throws -> Data {
        guard let value = map.mapValue(forIntegerKey: label) else { throw COSEError.missingField(label) }
        guard case .bytes(let data) = value else { throw COSEError.unexpectedValue(field: label) }
        guard data.count == 32 else { throw COSEError.coordinateLength(field: label, length: data.count) }
        return data
    }
}
