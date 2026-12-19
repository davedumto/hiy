import Foundation

/// The optional display name, kept on this device only (it never leaves it in this version).
public struct UserDefaultsProfileStore: ProfileStore {
    public static let key = "app.hiy.displayName"

    nonisolated(unsafe) private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func loadDisplayName() -> String? { defaults.string(forKey: Self.key) }
    public func saveDisplayName(_ name: String) { defaults.set(name, forKey: Self.key) }
}
