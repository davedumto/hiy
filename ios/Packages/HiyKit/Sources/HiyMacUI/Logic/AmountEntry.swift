import Foundation
import HiyCore

/// What the keypad has typed so far. Text only: the value is parsed by `USDCAmount(parsing:)`, so money
/// never passes through floating point. At most 7 whole digits and 2 decimals (cents), no leading zeros.
public struct AmountEntry: Equatable, Sendable {
    public enum Key: Equatable, Sendable {
        case digit(Int)
        case point
        case delete
    }

    public static let maxWholeDigits = 7
    public static let maxDecimals = 2

    /// `""`, `"12"`, `"12."`, `"12.5"`, `"0.05"`.
    public private(set) var text = ""

    public init() {}

    public mutating func press(_ key: Key) {
        switch key {
        case .digit(let digit):
            guard (0...9).contains(digit) else { return }
            appendDigit(Character(String(digit)))
        case .point:
            guard !text.contains(".") else { return }
            text = text.isEmpty ? "0." : text + "."
        case .delete:
            guard !text.isEmpty else { return }
            text.removeLast()
            if text == "0" { text = "" }
        }
    }

    private mutating func appendDigit(_ digit: Character) {
        if let dot = text.firstIndex(of: ".") {
            guard text.distance(from: dot, to: text.endIndex) - 1 < Self.maxDecimals else { return }
            text.append(digit)
        } else {
            if text == "0" {
                // No leading zeros: typing over a lone zero replaces it.
                text = digit == "0" ? "0" : String(digit)
            } else {
                guard text.count < Self.maxWholeDigits else { return }
                text.append(digit)
            }
        }
    }

    /// `$12.00`. Always two decimals; an empty entry reads `$0.00`.
    public var display: String {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        let whole = parts.first.map(String.init).flatMap { $0.isEmpty ? nil : $0 } ?? "0"
        let fraction = parts.count > 1 ? String(parts[1]) : ""
        return "$" + whole + "." + fraction.padding(toLength: 2, withPad: "0", startingAt: 0)
    }

    /// The typed amount, or nil while it is empty or zero (nothing can be sent for nothing).
    public var amount: USDCAmount? {
        guard !text.isEmpty else { return nil }
        let normalised = text.hasSuffix(".") ? String(text.dropLast()) : text
        guard let value = try? USDCAmount(parsing: normalised), value.baseUnits > 0 else { return nil }
        return value
    }
}

extension USDCAmount {
    /// `$12.00`, `$0.05`, `$1,234.50`: cents only, and rounded down so the screen never shows more than is held.
    /// Integer arithmetic only.
    public var dollarsDisplay: String {
        let cents = baseUnits / 100_000
        let whole = cents / 100
        let fraction = cents % 100
        let grouped = Self.grouped(whole)
        return "$\(grouped).\(fraction < 10 ? "0" : "")\(fraction)"
    }

    private static func grouped(_ value: Int64) -> String {
        let digits = Array(String(value))
        var out = ""
        for (index, digit) in digits.enumerated() {
            if index > 0, (digits.count - index) % 3 == 0 { out.append(",") }
            out.append(digit)
        }
        return out
    }
}
