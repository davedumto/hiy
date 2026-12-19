import Foundation
import HiyCore

/// A person this Mac has hiy'd, remembered on this Mac only (W16). It is how a returning face is found again, and how a
/// change of wallet behind a tag is noticed. Nothing here leaves the device.
public struct Face: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public var name: String
    public var tintKey: String
    public var tag: String?
    /// The wallet last used for this face, as text. A face found by phone has none until the person joins.
    public var address: String?
    public var phone: String?

    public init(id: String, name: String, tintKey: String, tag: String? = nil, address: String? = nil, phone: String? = nil) {
        self.id = id
        self.name = name
        self.tintKey = tintKey
        self.tag = tag
        self.address = address
        self.phone = phone
    }

    /// The person this face stands for. A face with a wallet is on Hiy.
    public func person() -> Person {
        let wallet = address.flatMap { try? StellarAddress($0, expecting: .contract) }
        return Person(id: id, name: name, tintKey: tintKey, address: wallet, phone: phone, isOnHiy: wallet != nil, tag: tag)
    }
}

public protocol FacesStore: Sendable {
    func load() -> [Face]
    func save(_ faces: [Face])
}

public final class MemoryFaces: FacesStore, @unchecked Sendable {
    private let lock = NSLock()
    private var faces: [Face]
    public init(_ faces: [Face] = []) { self.faces = faces }
    public func load() -> [Face] { lock.withLock { faces } }
    public func save(_ faces: [Face]) { lock.withLock { self.faces = faces } }
}

/// A JSON file in the app's container. One that cannot be read is empty: faces are a convenience.
public struct FileFaces: FacesStore {
    private let url: URL
    public init(url: URL) { self.url = url }

    public func load() -> [Face] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([Face].self, from: data)) ?? []
    }

    public func save(_ faces: [Face]) {
        guard let data = try? JSONEncoder().encode(faces) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
    }
}
