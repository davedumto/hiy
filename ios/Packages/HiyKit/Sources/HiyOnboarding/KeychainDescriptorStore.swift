import Foundation
import Security

/// The three Keychain calls the descriptor store makes. The real one calls `Security`; tests use
/// `InMemoryKeychainBackend`, which records the attributes it is given.
public protocol KeychainBackend: Sendable {
    func add(_ attributes: [String: Any]) -> OSStatus
    func copyData(matching query: [String: Any]) -> (status: OSStatus, data: Data?)
}

public struct SystemKeychain: KeychainBackend {
    public init() {}

    public func add(_ attributes: [String: Any]) -> OSStatus {
        SecItemAdd(attributes as CFDictionary, nil)
    }

    public func copyData(matching query: [String: Any]) -> (status: OSStatus, data: Data?) {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result as? Data)
    }
}

/// The wallet descriptor as one synchronizable Keychain generic-password item (D-032):
/// `kSecAttrSynchronizable = true`, so it follows the Apple ID's iCloud Keychain, and
/// `kSecAttrAccessibleAfterFirstUnlock`, so a launch after a restart can read it before the phone is unlocked again.
///
/// Nothing in the item is secret: it holds a credential id, a public key and an address.
///
/// UNVERIFIED on a device: the attributes are asserted in tests through `KeychainBackend`, but whether the
/// item really syncs to a second device was not run (it needs signed builds on two devices).
public struct KeychainDescriptorStore: DescriptorStore {
    public static let service = "app.hiy.wallet-descriptor"
    public static let account = "wallet"

    private let backend: any KeychainBackend

    public init(backend: any KeychainBackend = SystemKeychain()) {
        self.backend = backend
    }

    private var identity: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: Self.account,
        ]
    }

    public func load() async throws -> WalletDescriptor? {
        var query = identity
        // Match the item whether or not it has finished syncing to this device's local copy.
        query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, data) = backend.copyData(matching: query)
        switch status {
        case errSecSuccess:
            guard let data else { throw DescriptorStoreError.corrupt("the item has no data") }
            return try decode(data)
        case errSecItemNotFound:
            return nil
        default:
            throw DescriptorStoreError.keychain(status)
        }
    }

    public func save(_ descriptor: WalletDescriptor) async throws {
        // Never overwrite: a descriptor that exists, even one this version cannot read, is somebody's wallet.
        if (try? await peek()) == true { throw DescriptorStoreError.alreadyExists }
        var attributes = identity
        attributes[kSecAttrSynchronizable as String] = true
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        attributes[kSecValueData as String] = try descriptor.encoded()
        let status = backend.add(attributes)
        switch status {
        case errSecSuccess: return
        case errSecDuplicateItem: throw DescriptorStoreError.alreadyExists
        default: throw DescriptorStoreError.keychain(status)
        }
    }

    /// True when an item exists, whatever it contains.
    private func peek() async throws -> Bool {
        var query = identity
        query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, _) = backend.copyData(matching: query)
        switch status {
        case errSecSuccess: return true
        case errSecItemNotFound: return false
        default: throw DescriptorStoreError.keychain(status)
        }
    }

    private func decode(_ data: Data) throws -> WalletDescriptor {
        do {
            return try WalletDescriptor.decode(data)
        } catch WalletDescriptorError.unsupportedVersion(let version) {
            throw DescriptorStoreError.unsupportedVersion(version)
        } catch {
            throw DescriptorStoreError.corrupt(String(describing: error))
        }
    }
}
