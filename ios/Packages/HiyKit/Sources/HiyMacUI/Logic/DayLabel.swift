import Foundation
import HiyCore

/// The small label above a day's items in a thread: "Today", "Yesterday", or the date.
enum DayLabel {
    static func text(for date: Date, now: Date, calendar: Calendar = .current) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return Copy.text("common.today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return Copy.text("common.yesterday") }
        return date.formatted(.dateTime.day().month(.abbreviated).locale(Locale(identifier: "en_GB")))
    }
}

/// "Refunds in 24h" under a payment that is waiting for the other person.
enum Countdown {
    /// Rounds up, so a payment that was just created says 24h and one with seconds left says 1m, never 0.
    static func refundsIn(_ expiresAt: Date, now: Date) -> String {
        let seconds = max(0, Int(expiresAt.timeIntervalSince(now).rounded(.up)))
        let minutes = (seconds + 59) / 60
        if minutes >= 60 {
            let hours = minutes / 60, rest = minutes % 60
            return rest == 0 ? "\(hours)h" : "\(hours)h \(rest)m"
        }
        return "\(max(1, minutes))m"
    }
}
