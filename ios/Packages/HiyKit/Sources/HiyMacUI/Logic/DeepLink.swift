import Foundation
import HiyStellar

/// What a `hiy://` link asks the app to do. A link only opens a screen: it never sends, asks, or signs anything. The person
/// still sees the amount sheet, reviews it and confirms with Touch ID.
///
///     hiy://open
///     hiy://send?to=@tag&amount=12.50&reason=Dinner     opens the amount sheet to hiy @tag, filled in
///     hiy://ask?from=@tag&amount=12.50&reason=Dinner    opens the amount sheet to ask @tag, filled in
///
/// Anything else (another scheme, an unknown action, a tag that cannot be a tag) is not a link of ours and is ignored.
/// An amount or a reason that is not usable is dropped, and the sheet opens without it.
public enum DeepLink: Equatable, Sendable {
    case open
    case hiy(tag: String, amount: String?, reason: String?)
    case ask(tag: String, amount: String?, reason: String?)

    public static let scheme = "hiy"
    public static let maximumReasonLength = 140

    public init?(_ url: URL) {
        guard url.scheme?.lowercased() == Self.scheme, let action = url.host?.lowercased() else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func first(_ name: String) -> String? { items.first { $0.name == name }?.value }
        let amount = first("amount").flatMap(Self.cleanAmount)
        let reason = first("reason").flatMap(Self.cleanReason)
        switch action {
        case "open": self = .open
        case "send":
            guard let tag = first("to").flatMap(TagRules.normalized) else { return nil }
            self = .hiy(tag: tag, amount: amount, reason: reason)
        case "ask":
            guard let tag = first("from").flatMap(TagRules.normalized) else { return nil }
            self = .ask(tag: tag, amount: amount, reason: reason)
        default: return nil
        }
    }

    /// Whole dollars with up to two decimals, more than zero, at most seven whole digits (what the amount sheet takes).
    static func cleanAmount(_ text: String) -> String? {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), (1...AmountEntry.maxWholeDigits).contains(parts[0].count),
              parts[0].allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        if parts.count == 2 {
            guard (1...AmountEntry.maxDecimals).contains(parts[1].count), parts[1].allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        }
        var entry = AmountEntry()
        for character in text { entry.press(character == "." ? .point : .digit(Int(String(character))!)) }
        return entry.amount == nil ? nil : entry.text
    }

    /// Plain text, no control characters, trimmed and cut to the length the sheet allows. Empty is nothing.
    static func cleanReason(_ text: String) -> String? {
        let cleaned = String(text.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }.map(Character.init))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? nil : String(cleaned.prefix(maximumReasonLength))
    }
}
