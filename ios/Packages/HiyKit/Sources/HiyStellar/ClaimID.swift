import Foundation
import HiyCore

public enum ClaimIDError: Error, Equatable, Sendable {
    /// Not exactly 64 characters.
    case wrongLength(Int)
    /// Not lowercase hex digits only (upper case, a prefix, spaces and separators are refused).
    case notLowercaseHex
    case wrongByteCount(Int)
}

/// The id of one escrow claim: 32 bytes chosen by the sender's app (docs/relay-v2-claims.md), the
/// contract's `BytesN<32>` key. On the wire it is 64 lowercase hex characters.
///
/// The app stores the id with the payment, so a retry of the same payment reuses it and the
/// contract's "claim exists" rule stops a repeat from locking the funds twice.
public struct ClaimID: Sendable, Hashable, Codable, CustomStringConvertible {
    public static let byteCount = 32

    public let data: Data

    public init(data: Data) throws {
        guard data.count == Self.byteCount else { throw ClaimIDError.wrongByteCount(data.count) }
        self.data = data
    }

    /// Strict: exactly 64 lowercase hex characters.
    public init(hex: String) throws {
        let bytes = Array(hex.utf8)
        guard bytes.count == Self.byteCount * 2 else { throw ClaimIDError.wrongLength(bytes.count) }
        let isLowerHex = bytes.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
        guard isLowerHex else { throw ClaimIDError.notLowercaseHex }
        data = try Data(hexString: hex)
    }

    /// 32 bytes from the system's cryptographically secure generator.
    public static func random() -> ClaimID {
        var generator = SystemRandomNumberGenerator()
        return random(using: &generator)
    }

    /// For tests: a deterministic generator gives a deterministic id.
    public static func random(using generator: inout some RandomNumberGenerator) -> ClaimID {
        let bytes = (0..<byteCount).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
        // The count is fixed above, so this cannot throw.
        return ClaimID(uncheckedData: Data(bytes))
    }

    private init(uncheckedData data: Data) { self.data = data }

    /// 64 lowercase hex characters.
    public var hex: String { data.hexString }

    public var description: String { hex }

    public init(from decoder: any Decoder) throws {
        try self.init(hex: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(hex)
    }
}
