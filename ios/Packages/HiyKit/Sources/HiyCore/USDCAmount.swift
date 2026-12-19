import Foundation

public enum USDCAmountError: Error, Equatable, Sendable {
    case empty
    /// Anything but ASCII digits and at most one `.`: signs, spaces, separators, exponents.
    case invalidCharacter
    /// A leading or trailing `.`, or more than one.
    case malformed
    case tooManyDecimals
    case negative
    /// The amount does not fit Int64 base units (SPEC 8).
    case overflow
}

/// An amount of the canonical USDC: Int64 base units, 7 decimals (1 USDC = 10_000_000 base units).
/// Money never touches floating point. The value is never negative; a transfer additionally needs
/// a positive amount, which `TransferIntent` enforces.
public struct USDCAmount: Sendable, Hashable, Comparable, CustomStringConvertible {
    public static let decimals = 7
    public static let baseUnitsPerUSDC: Int64 = 10_000_000
    public static let zero = USDCAmount(unchecked: 0)

    public let baseUnits: Int64

    public init(baseUnits: Int64) throws {
        guard baseUnits >= 0 else { throw USDCAmountError.negative }
        self.baseUnits = baseUnits
    }

    private init(unchecked baseUnits: Int64) { self.baseUnits = baseUnits }

    /// A plain non-negative decimal: `12`, `12.5`, `0.0000001`. Up to 7 decimals. Same grammar as
    /// the relay's `parseUnits`: `digits [ "." 1-7 digits ]`. Only ASCII digits count.
    public init(parsing text: String) throws {
        let bytes = Array(text.utf8)
        guard !bytes.isEmpty else { throw USDCAmountError.empty }
        var wholeDigits = [UInt8]()
        var fractionDigits = [UInt8]()
        var seenDot = false
        for byte in bytes {
            switch byte {
            case UInt8(ascii: "0")...UInt8(ascii: "9"):
                if seenDot { fractionDigits.append(byte) } else { wholeDigits.append(byte) }
            case UInt8(ascii: "."):
                guard !seenDot else { throw USDCAmountError.malformed }
                seenDot = true
            default:
                throw USDCAmountError.invalidCharacter
            }
        }
        guard !wholeDigits.isEmpty else { throw USDCAmountError.malformed }
        if seenDot && fractionDigits.isEmpty { throw USDCAmountError.malformed }
        guard fractionDigits.count <= Self.decimals else { throw USDCAmountError.tooManyDecimals }

        // Right-pad the fraction to 7 digits, then everything is one integer: whole * 10^7 + fraction.
        let padded = fractionDigits + [UInt8](repeating: UInt8(ascii: "0"), count: Self.decimals - fractionDigits.count)
        let whole = try Self.accumulate(wholeDigits, into: 0)
        let (scaled, scaleOverflow) = whole.multipliedReportingOverflow(by: Self.baseUnitsPerUSDC)
        let fraction = try Self.accumulate(padded, into: 0)
        let (total, addOverflow) = scaled.addingReportingOverflow(fraction)
        guard !scaleOverflow, !addOverflow else { throw USDCAmountError.overflow }
        baseUnits = total
    }

    /// The wire form: base units as a plain integer string (`"25000000"`). No sign, no leading zeros.
    public init(baseUnitsString text: String) throws {
        let bytes = Array(text.utf8)
        guard !bytes.isEmpty else { throw USDCAmountError.empty }
        guard bytes.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }) else {
            throw USDCAmountError.invalidCharacter
        }
        guard bytes.count == 1 || bytes[0] != UInt8(ascii: "0") else { throw USDCAmountError.malformed }
        baseUnits = try Self.accumulate(bytes, into: 0)
    }

    private static func accumulate(_ digits: [UInt8], into start: Int64) throws -> Int64 {
        var value = start
        for digit in digits {
            let (shifted, shiftOverflow) = value.multipliedReportingOverflow(by: 10)
            let (next, addOverflow) = shifted.addingReportingOverflow(Int64(digit - UInt8(ascii: "0")))
            guard !shiftOverflow, !addOverflow else { throw USDCAmountError.overflow }
            value = next
        }
        return value
    }

    /// Base units as the wire string.
    public var baseUnitsString: String { String(baseUnits) }

    /// Canonical text with all 7 decimals, the same as the relay's `formatUnits`: `10.0000000`.
    public var description: String { formatted(minimumFractionDigits: Self.decimals) }

    /// Text with trailing zeros trimmed down to `minimumFractionDigits` (0...7): `12.5`, `12.50`.
    public func formatted(minimumFractionDigits: Int = 2) -> String {
        let minimum = min(max(minimumFractionDigits, 0), Self.decimals)
        let whole = baseUnits / Self.baseUnitsPerUSDC
        let fraction = baseUnits % Self.baseUnitsPerUSDC
        var digits = String(fraction)
        digits = String(repeating: "0", count: Self.decimals - digits.count) + digits
        while digits.count > minimum && digits.hasSuffix("0") { digits.removeLast() }
        return digits.isEmpty ? String(whole) : "\(whole).\(digits)"
    }

    public static func < (lhs: USDCAmount, rhs: USDCAmount) -> Bool { lhs.baseUnits < rhs.baseUnits }
}

extension USDCAmount: Codable {
    public init(from decoder: any Decoder) throws {
        try self.init(baseUnitsString: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(baseUnitsString)
    }
}
