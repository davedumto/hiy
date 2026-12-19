import Foundation

public enum SignatureError: Error, Equatable, Sendable {
    case malformedDER(String)
    case componentOutOfRange
    case wrongRawLength(Int)
}

/// Converts the DER ECDSA signature iOS returns into the 64-byte raw `r || s` form Soroban's
/// `secp256r1_verify` takes, with `s` normalized to the low half of the group order.
///
/// Low-S is required: the Soroban host rejects a high `s` with "ECDSA signature 's' part is not
/// normalized to low form" (docs/spikes/C-oz-smart-account.md, section 5). Apple does not normalize.
public enum P256Signature {
    /// P-256 group order n, big-endian.
    static let order: [UInt8] = [
        0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
        0xBC, 0xE6, 0xFA, 0xAD, 0xA7, 0x17, 0x9E, 0x84, 0xF3, 0xB9, 0xCA, 0xC2, 0xFC, 0x63, 0x25, 0x51,
    ]

    /// floor(n / 2), big-endian. An `s` greater than this is "high".
    static let halfOrder: [UInt8] = [
        0x7F, 0xFF, 0xFF, 0xFF, 0x80, 0x00, 0x00, 0x00, 0x7F, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
        0xDE, 0x73, 0x7D, 0x56, 0xD3, 0x8B, 0xCF, 0x42, 0x79, 0xDC, 0xE5, 0x61, 0x7E, 0x31, 0x92, 0xA8,
    ]

    /// DER -> 64-byte `r || s` with low-S. Strict: rejects trailing bytes, negative or zero
    /// integers, values at or above n, long-form lengths, and anything but exactly two INTEGERs.
    public static func rawLowS(fromDER der: Data) throws -> Data {
        var outer = DERReader(bytes: [UInt8](der))
        let sequence = try outer.readElement(tag: 0x30, name: "SEQUENCE")
        guard outer.isAtEnd else { throw SignatureError.malformedDER("trailing bytes after SEQUENCE") }

        var inner = DERReader(bytes: sequence)
        let r = try component(try inner.readElement(tag: 0x02, name: "INTEGER r"))
        var s = try component(try inner.readElement(tag: 0x02, name: "INTEGER s"))
        guard inner.isAtEnd else { throw SignatureError.malformedDER("trailing bytes inside SEQUENCE") }

        if compare(s, halfOrder) > 0 { s = subtractFromOrder(s) }
        return Data(r + s)
    }

    /// True if the 64-byte raw signature has `s <= n/2`.
    public static func isLowS(raw: Data) throws -> Bool {
        guard raw.count == 64 else { throw SignatureError.wrongRawLength(raw.count) }
        return compare([UInt8](raw.suffix(32)), halfOrder) <= 0
    }

    /// Big-endian magnitude -> exactly 32 bytes in [1, n-1].
    private static func component(_ content: [UInt8]) throws -> [UInt8] {
        guard let first = content.first else { throw SignatureError.malformedDER("empty INTEGER") }
        guard first & 0x80 == 0 else { throw SignatureError.malformedDER("negative INTEGER") }
        let trimmed = Array(content.drop { $0 == 0 })
        guard !trimmed.isEmpty, trimmed.count <= 32 else { throw SignatureError.componentOutOfRange }
        let padded = [UInt8](repeating: 0, count: 32 - trimmed.count) + trimmed
        guard compare(padded, order) < 0 else { throw SignatureError.componentOutOfRange }
        return padded
    }

    /// Lexicographic compare of two 32-byte big-endian numbers: -1, 0, or 1.
    static func compare(_ a: [UInt8], _ b: [UInt8]) -> Int {
        precondition(a.count == 32 && b.count == 32)
        for index in 0..<32 where a[index] != b[index] {
            return a[index] < b[index] ? -1 : 1
        }
        return 0
    }

    /// n - s for a 32-byte big-endian s in [1, n-1]. Schoolbook subtraction with borrow.
    private static func subtractFromOrder(_ s: [UInt8]) -> [UInt8] {
        var result = [UInt8](repeating: 0, count: 32)
        var borrow = 0
        for index in stride(from: 31, through: 0, by: -1) {
            var difference = Int(order[index]) - Int(s[index]) - borrow
            if difference < 0 {
                difference += 256
                borrow = 1
            } else {
                borrow = 0
            }
            result[index] = UInt8(difference)
        }
        return result
    }
}

/// Reads definite-length DER elements. Only short-form lengths (< 128) are accepted: a P-256
/// signature is at most 72 bytes, so a long-form length can never be valid.
private struct DERReader {
    let bytes: [UInt8]
    var offset = 0

    init(bytes: [UInt8]) { self.bytes = bytes }

    var isAtEnd: Bool { offset == bytes.count }

    mutating func readElement(tag: UInt8, name: String) throws -> [UInt8] {
        guard offset < bytes.count, bytes[offset] == tag else {
            throw SignatureError.malformedDER("expected \(name)")
        }
        offset += 1
        guard offset < bytes.count else { throw SignatureError.malformedDER("missing length for \(name)") }
        let length = Int(bytes[offset])
        offset += 1
        guard length < 0x80 else { throw SignatureError.malformedDER("long-form length for \(name)") }
        guard bytes.count - offset >= length else { throw SignatureError.malformedDER("\(name) overruns input") }
        defer { offset += length }
        return Array(bytes[offset..<offset + length])
    }
}
