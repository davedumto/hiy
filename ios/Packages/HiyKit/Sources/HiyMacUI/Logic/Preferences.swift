import Foundation

/// Small yes-or-no choices this Mac remembers: that the tag step was done or skipped, that the balance is hidden.
public protocol PreferencesStore: Sendable {
    func bool(_ key: String) -> Bool
    func set(_ value: Bool, for key: String)
}

public enum PrefKey {
    /// The tag step was finished or skipped: it is not offered again by itself.
    public static let tagStepDone = "tagStepDone"
    /// The balance is shown as four dots until the person taps it.
    public static let balanceHidden = "balanceHidden"
}

/// Keeps nothing past the process. Tests and previews.
public final class MemoryPreferences: PreferencesStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Bool]
    public init(_ values: [String: Bool] = [:]) { self.values = values }
    public func bool(_ key: String) -> Bool { lock.withLock { values[key] ?? false } }
    public func set(_ value: Bool, for key: String) { lock.withLock { values[key] = value } }
}

/// `UserDefaults` of the app, under one prefix.
public struct UserDefaultsPreferences: PreferencesStore {
    nonisolated(unsafe) private let defaults: UserDefaults
    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }
    public func bool(_ key: String) -> Bool { defaults.bool(forKey: "app.hiy.mac.\(key)") }
    public func set(_ value: Bool, for key: String) { defaults.set(value, forKey: "app.hiy.mac.\(key)") }
}
