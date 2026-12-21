import Foundation

/// Small yes-or-no choices this Mac remembers: that the tag step was done or skipped, that the balance is hidden.
public protocol PreferencesStore: Sendable {
    func bool(_ key: String) -> Bool
    func set(_ value: Bool, for key: String)
    /// A short text this Mac remembers (the wallet's tag, so a relay that has lost it can be told again).
    func string(_ key: String) -> String?
    func setString(_ value: String?, for key: String)
}

public enum PrefKey {
    /// The tag step was finished or skipped: it is not offered again by itself.
    public static let tagStepDone = "tagStepDone"
    /// The balance is shown as four dots until the person taps it.
    public static let balanceHidden = "balanceHidden"
    /// The tag this wallet had when the relay last confirmed it. One per wallet: the key ends with the wallet's address.
    public static func rememberedTag(for address: String) -> String { "rememberedTag.\(address)" }
    /// The test money this wallet was given, as JSON. The relay keeps no record a Mac can list, so this Mac keeps its own.
    public static func friendbot(for address: String) -> String { "friendbot.\(address)" }
    /// This wallet shares its Mac account picture with the people it has dealt with. One per wallet.
    public static func sharePicture(for address: String) -> String { "sharePicture.\(address)" }
}

/// Keeps nothing past the process. Tests and previews.
public final class MemoryPreferences: PreferencesStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Bool]
    private var strings: [String: String] = [:]
    public init(_ values: [String: Bool] = [:], strings: [String: String] = [:]) { self.values = values; self.strings = strings }
    public func string(_ key: String) -> String? { lock.withLock { strings[key] } }
    public func setString(_ value: String?, for key: String) { lock.withLock { strings[key] = value } }
    public func bool(_ key: String) -> Bool { lock.withLock { values[key] ?? false } }
    public func set(_ value: Bool, for key: String) { lock.withLock { values[key] = value } }
}

/// `UserDefaults` of the app, under one prefix.
public struct UserDefaultsPreferences: PreferencesStore {
    nonisolated(unsafe) private let defaults: UserDefaults
    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }
    public func bool(_ key: String) -> Bool { defaults.bool(forKey: "app.hiy.mac.\(key)") }
    public func set(_ value: Bool, for key: String) { defaults.set(value, forKey: "app.hiy.mac.\(key)") }
    public func string(_ key: String) -> String? { defaults.string(forKey: "app.hiy.mac.\(key)") }
    public func setString(_ value: String?, for key: String) { defaults.set(value, forKey: "app.hiy.mac.\(key)") }
}
