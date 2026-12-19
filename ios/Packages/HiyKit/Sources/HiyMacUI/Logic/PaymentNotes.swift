import Foundation

/// Who a payment was sent to, remembered on this Mac. The relay knows a payment to a phone number only as "a phone",
/// and never stores the number in what it lists (it would let anyone who asks learn who is owed money), so the name
/// the user picked is kept here, keyed by the payment's claim id.
public struct RecipientNote: Codable, Equatable, Sendable {
    public let personID: String
    public let name: String
    public let tintKey: String
    /// E.164, kept so a retry or a "waiting for Tobi" card can name the number. Stays on this device.
    public let phone: String?

    public init(personID: String, name: String, tintKey: String, phone: String?) {
        self.personID = personID
        self.name = name
        self.tintKey = tintKey
        self.phone = phone
    }
}

public protocol PaymentNotesStore: Sendable {
    func load() -> [String: RecipientNote]
    func save(_ notes: [String: RecipientNote])
}

/// Keeps nothing past the process. Tests and previews.
public final class MemoryPaymentNotes: PaymentNotesStore, @unchecked Sendable {
    private let lock = NSLock()
    private var notes: [String: RecipientNote]

    public init(_ notes: [String: RecipientNote] = [:]) { self.notes = notes }

    public func load() -> [String: RecipientNote] { lock.withLock { notes } }
    public func save(_ notes: [String: RecipientNote]) { lock.withLock { self.notes = notes } }
}

/// A JSON file in the app's own container. A file that cannot be read is treated as empty: the notes are a convenience,
/// and the payments themselves never depend on them.
public struct FilePaymentNotes: PaymentNotesStore {
    private let url: URL

    public init(url: URL) { self.url = url }

    public func load() -> [String: RecipientNote] {
        guard let data = try? Data(contentsOf: url) else { return [:] }
        return (try? JSONDecoder().decode([String: RecipientNote].self, from: data)) ?? [:]
    }

    public func save(_ notes: [String: RecipientNote]) {
        guard let data = try? JSONEncoder().encode(notes) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
    }
}
