import Foundation

/// The wallet descriptor in one file, for the simulator and unsigned debug builds, where the synchronizable
/// Keychain item is not available. It does not sync between devices. Never used in a release build.
public struct FileDescriptorStore: DescriptorStore {
    private let url: URL

    public init(url: URL) { self.url = url }

    public func load() async throws -> WalletDescriptor? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data: Data
        do { data = try Data(contentsOf: url) } catch { throw DescriptorStoreError.corrupt(String(describing: error)) }
        do {
            return try WalletDescriptor.decode(data)
        } catch WalletDescriptorError.unsupportedVersion(let version) {
            throw DescriptorStoreError.unsupportedVersion(version)
        } catch {
            throw DescriptorStoreError.corrupt(String(describing: error))
        }
    }

    public func save(_ descriptor: WalletDescriptor) async throws {
        // Never overwrite, as in the Keychain store: an existing file is somebody's wallet.
        if FileManager.default.fileExists(atPath: url.path) { throw DescriptorStoreError.alreadyExists }
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try descriptor.encoded().write(to: url, options: .withoutOverwriting)
        } catch {
            throw DescriptorStoreError.corrupt("write failed: \(error)")
        }
    }
}
