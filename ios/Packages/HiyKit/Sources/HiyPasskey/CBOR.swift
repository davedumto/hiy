import Foundation

/// Minimal CBOR (RFC 8949) decoder. Only what a WebAuthn attestation object needs:
/// unsigned and negative integers, byte and text strings, arrays, maps, true/false/null/undefined.
/// Tags are skipped (their content is returned). Rejected, with an explicit error:
/// indefinite lengths, floating point, other simple values, integers below Int64.min.
///
/// Why hand-written instead of an SPM package: this is a narrow decoder on the signing path of a
/// wallet, every length is checked against the remaining input before any allocation, and the
/// hostile-input cases are covered by tests. The tradeoff (we maintain it) is in
/// docs/spikes/B-passkey-ios.md.
public enum CBORError: Error, Equatable, Sendable {
    case truncated
    case unsupported(String)
    case nestingTooDeep
    case integerOutOfRange
    case invalidUTF8
    case trailingBytes(Int)
}

struct CBORPair: Equatable {
    let key: CBORValue
    let value: CBORValue
}

enum CBORValue: Equatable {
    case unsigned(UInt64)
    /// The actual (negative) value, e.g. `-7`, not the raw CBOR argument.
    case negative(Int64)
    case bytes(Data)
    case text(String)
    case array([CBORValue])
    /// Pairs in wire order. Keys are not required to be hashable or unique.
    case map([CBORPair])
    case bool(Bool)
    case null
    case undefined
}

extension CBORValue {
    /// Value for a text key, if this is a map containing it.
    func mapValue(forTextKey key: String) -> CBORValue? {
        guard case .map(let pairs) = self else { return nil }
        return pairs.first { $0.key == .text(key) }?.value
    }

    /// Value for an integer key, if this is a map containing it. COSE keys use integer labels.
    func mapValue(forIntegerKey key: Int64) -> CBORValue? {
        guard case .map(let pairs) = self else { return nil }
        return pairs.first { $0.key.integerValue == key }?.value
    }

    var integerValue: Int64? {
        switch self {
        case .unsigned(let value): return value <= UInt64(Int64.max) ? Int64(value) : nil
        case .negative(let value): return value
        default: return nil
        }
    }
}

struct CBORDecoder {
    static let maxDepth = 16

    private let bytes: [UInt8]
    private var offset = 0

    private init(_ data: Data) {
        bytes = [UInt8](data)
    }

    /// Decodes the first item and reports how many bytes it used. Needed because a COSE key
    /// sits in the middle of authenticator data, with optional extension data after it.
    static func decodeFirst(_ data: Data) throws -> (value: CBORValue, consumed: Int) {
        var decoder = CBORDecoder(data)
        let value = try decoder.readItem(depth: 0)
        return (value, decoder.offset)
    }

    /// Decodes exactly one item and rejects trailing bytes.
    static func decode(_ data: Data) throws -> CBORValue {
        let (value, consumed) = try decodeFirst(data)
        let rest = data.count - consumed
        guard rest == 0 else { throw CBORError.trailingBytes(rest) }
        return value
    }

    private var remaining: Int { bytes.count - offset }

    private mutating func readByte() throws -> UInt8 {
        guard offset < bytes.count else { throw CBORError.truncated }
        defer { offset += 1 }
        return bytes[offset]
    }

    private mutating func readUInt(byteCount: Int) throws -> UInt64 {
        guard remaining >= byteCount else { throw CBORError.truncated }
        var value: UInt64 = 0
        for _ in 0..<byteCount {
            value = value << 8 | UInt64(bytes[offset])
            offset += 1
        }
        return value
    }

    private mutating func readArgument(info: UInt8) throws -> UInt64 {
        switch info {
        case 0...23: return UInt64(info)
        case 24: return try readUInt(byteCount: 1)
        case 25: return try readUInt(byteCount: 2)
        case 26: return try readUInt(byteCount: 4)
        case 27: return try readUInt(byteCount: 8)
        case 28...30: throw CBORError.unsupported("reserved additional information \(info)")
        default: throw CBORError.unsupported("indefinite length")
        }
    }

    /// Reads `length` bytes. The length is checked against the input before anything is allocated.
    private mutating func readData(length: UInt64) throws -> Data {
        guard length <= UInt64(remaining) else { throw CBORError.truncated }
        let count = Int(length)
        defer { offset += count }
        return Data(bytes[offset..<offset + count])
    }

    private mutating func readItem(depth: Int) throws -> CBORValue {
        guard depth <= Self.maxDepth else { throw CBORError.nestingTooDeep }
        let initial = try readByte()
        let major = initial >> 5
        let info = initial & 0x1f

        if major == 7 { return try simpleValue(info: info) }
        let argument = try readArgument(info: info)

        switch major {
        case 0:
            return .unsigned(argument)
        case 1:
            guard argument <= UInt64(Int64.max) else { throw CBORError.integerOutOfRange }
            return .negative(-1 - Int64(argument))
        case 2:
            return .bytes(try readData(length: argument))
        case 3:
            guard let text = String(data: try readData(length: argument), encoding: .utf8) else {
                throw CBORError.invalidUTF8
            }
            return .text(text)
        case 4:
            // Every element needs at least one byte, so a count above `remaining` cannot be valid.
            guard argument <= UInt64(remaining) else { throw CBORError.truncated }
            var items: [CBORValue] = []
            for _ in 0..<argument { items.append(try readItem(depth: depth + 1)) }
            return .array(items)
        case 5:
            // Every pair needs at least two bytes.
            guard argument <= UInt64(remaining / 2) else { throw CBORError.truncated }
            var pairs: [CBORPair] = []
            for _ in 0..<argument {
                let key = try readItem(depth: depth + 1)
                let value = try readItem(depth: depth + 1)
                pairs.append(CBORPair(key: key, value: value))
            }
            return .map(pairs)
        default:
            // Major type 6 (tag): ignore the tag number, return the tagged item.
            return try readItem(depth: depth + 1)
        }
    }

    private func simpleValue(info: UInt8) throws -> CBORValue {
        switch info {
        case 20: return .bool(false)
        case 21: return .bool(true)
        case 22: return .null
        case 23: return .undefined
        case 25, 26, 27: throw CBORError.unsupported("floating point")
        case 31: throw CBORError.unsupported("break / indefinite length")
        default: throw CBORError.unsupported("simple value \(info)")
        }
    }
}
