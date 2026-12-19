import Foundation
import HiyCore

/// What the balance header shows, decided in one place from what the model knows (P8). The rules:
/// - the very first read shows a skeleton, never "$0.00";
/// - a read in progress keeps the last value and says "Updating...";
/// - a failed read keeps the last confirmed value and says when it was confirmed;
/// - a failed first read says so, and shows no amount.
public enum BalanceView: Equatable, Sendable {
    case skeleton
    case value(USDCAmount, updating: Bool)
    case stale(USDCAmount, asOf: Date)
    case unavailable

    public static func make(state: BalanceState, last: USDCAmount?, confirmedAt: Date?) -> BalanceView {
        switch state {
        case .unknown, .loading:
            guard let last else { return .skeleton }
            return .value(last, updating: state == .loading)
        case .loaded(let value):
            return .value(value, updating: false)
        case .failed:
            guard let last else { return .unavailable }
            guard let confirmedAt else { return .value(last, updating: false) }
            return .stale(last, asOf: confirmedAt)
        }
    }

    /// The amount, or nil while there is none to show.
    public var amount: USDCAmount? {
        switch self {
        case .value(let amount, _), .stale(let amount, _): return amount
        case .skeleton, .unavailable: return nil
        }
    }
}

/// How a balance moved when it was last read, so the header can animate a rise or a fall.
public enum BalanceMovement: Equatable, Sendable {
    case up(by: USDCAmount)
    case down(by: USDCAmount)

    public static func between(_ old: USDCAmount?, _ new: USDCAmount) -> BalanceMovement? {
        guard let old, old != new else { return nil }
        if new > old { return (try? USDCAmount(baseUnits: new.baseUnits - old.baseUnits)).map { .up(by: $0) } }
        return (try? USDCAmount(baseUnits: old.baseUnits - new.baseUnits)).map { .down(by: $0) }
    }
}

extension AppModel {
    /// True while a hiy or ask is being sent, which is when Touch ID is asked for. The system's sheet takes the keyboard
    /// and any click, so the dropdown must not treat that as the person leaving it.
    public var keepsPanelOpen: Bool { send?.step == .sending }

    /// Every pushed screen shows the card under its back bar, except the balance screen, which is the balance, and the
    /// amount sheet, which needs the room for its keypad and shows the balance as a small chip on its bar instead.
    public var routeShowsBalanceCard: Bool {
        guard let route = path.last else { return false }
        return route != .wallet && route != .send
    }
}

public enum BalanceFormat {
    /// `$1.23`, or four dots when the person chose to hide it. Confirmation sheets never call this with `hidden: true`.
    public static func amount(_ amount: USDCAmount, hidden: Bool) -> String {
        hidden ? Copy.text("balance.header.hidden") : amount.dollarsDisplay
    }

    /// "As of 14:05" in the person's own time format.
    public static func asOf(_ date: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.timeStyle = .short
        formatter.dateStyle = .none
        return Copy.text("balance.header.asOf", ["time": formatter.string(from: date)])
    }
}
