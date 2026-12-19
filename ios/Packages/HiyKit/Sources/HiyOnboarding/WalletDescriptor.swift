import CryptoKit
import Foundation
import HiyCore

public enum WalletDescriptorError: Error, Equatable, Sendable {
    /// Written by a version of the app this one does not understand. It is never overwritten (D-032).
    case unsupportedVersion(Int)
    case emptyCredentialID
    case publicKeyLength(Int)
    case publicKeyNotOnCurve
    case addressNotContract
    case malformed(String)
}

/// Everything Hiy needs to know about a wallet without asking anyone (D-032): which passkey it belongs to,
/// that passkey's public key (it cannot be read back from the passkey later), and the address the client
/// itself derived from the two (D-033).
///
/// It lives in a synchronizable Keychain item, so it travels with the passkey to a new iPhone. The format
/// is therefore a contract between app versions: `version` changes if and only if a field changes, and a
/// newer version is refused, never rewritten.
public struct WalletDescriptor: Equatable, Sendable {
    public static let currentVersion = 1

    public let version: Int
    public let credentialID: Data
    /// `0x04 || x || y`.
    public let publicKey65: Data
    public let cAddress: StellarAddress
    /// The network's name (for example `testnet`), so a descriptor is never read as another network's.
    public let network: String
    /// Whole seconds since 1970 (UTC).
    public let createdAt: Date

    public init(credentialID: Data, publicKey65: Data, cAddress: StellarAddress, network: String, createdAt: Date) throws {
        try self.init(
            version: Self.currentVersion, credentialID: credentialID, publicKey65: publicKey65,
            cAddress: cAddress, network: network, createdAt: createdAt)
    }

    private init(version: Int, credentialID: Data, publicKey65: Data, cAddress: StellarAddress, network: String, createdAt: Date) throws {
        guard version == Self.currentVersion else { throw WalletDescriptorError.unsupportedVersion(version) }
        guard !credentialID.isEmpty else { throw WalletDescriptorError.emptyCredentialID }
        guard publicKey65.count == 65, publicKey65.first == 0x04 else { throw WalletDescriptorError.publicKeyLength(publicKey65.count) }
        guard (try? P256.Signing.PublicKey(x963Representation: publicKey65)) != nil else { throw WalletDescriptorError.publicKeyNotOnCurve }
        guard cAddress.kind == .contract else { throw WalletDescriptorError.addressNotContract }
        self.version = version
        self.credentialID = credentialID
        self.publicKey65 = publicKey65
        self.cAddress = cAddress
        self.network = network
        self.createdAt = Date(timeIntervalSince1970: createdAt.timeIntervalSince1970.rounded(.down))
    }

    // MARK: Storage format

    private struct Stored: Codable {
        let version: Int
        let credentialId: String
        let publicKey: String
        let cAddress: String
        let network: String
        let createdAt: Int64
    }

    /// JSON with sorted keys, hex for bytes, whole seconds for the date.
    public func encoded() throws -> Data {
        let stored = Stored(
            version: version, credentialId: credentialID.hexString, publicKey: publicKey65.hexString,
            cAddress: cAddress.string, network: network, createdAt: Int64(createdAt.timeIntervalSince1970))
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(stored)
    }

    public static func decode(_ data: Data) throws -> WalletDescriptor {
        // Read the version first: a newer app's descriptor may have fields this one cannot decode.
        struct Probe: Decodable { let version: Int }
        let version: Int
        do { version = try JSONDecoder().decode(Probe.self, from: data).version } catch {
            throw WalletDescriptorError.malformed("no readable version")
        }
        guard version == currentVersion else { throw WalletDescriptorError.unsupportedVersion(version) }
        do {
            let stored = try JSONDecoder().decode(Stored.self, from: data)
            return try WalletDescriptor(
                version: stored.version,
                credentialID: try Data(hexString: stored.credentialId),
                publicKey65: try Data(hexString: stored.publicKey),
                cAddress: try StellarAddress(stored.cAddress, expecting: .contract),
                network: stored.network,
                createdAt: Date(timeIntervalSince1970: TimeInterval(stored.createdAt)))
        } catch let error as WalletDescriptorError {
            throw error
        } catch {
            throw WalletDescriptorError.malformed(String(describing: error))
        }
    }
}
