import CryptoKit
import Foundation
import HiyCore
import HiyOnboarding
import HiyPasskey

public enum VaultError: Error, Equatable, Sendable {
    case unreadable(String)
    case noKey
}

/// The Mac test passkey (D-035): a P-256 key kept in a file in the app's own container, with mode 0600.
/// It stands in for the Apple passkey until RP_ID and a paid team's Associated Domains exist. Nothing here is
/// protected by the Secure Enclave or by Touch ID, so it holds testnet money only. It is the registrar, the
/// probe and the signer source for the onboarding machine and the send flow.
///
/// The key survives a relaunch, unlike `SoftwareCredentialStore`, because a wallet whose key is lost on quit
/// could never send again. The probe answers `found` only when a descriptor exists as well: a key whose
/// wallet was never saved (the app quit mid-setup) is not a wallet, and creating a new one is correct.
public actor SoftwarePasskeyVault: CredentialProbe, PasskeyRegistrar {
    private struct Stored: Codable {
        let credentialId: String
        let privateKey: String
    }

    private let keyURL: URL
    private let descriptorURL: URL
    private let rpID: String
    private let origin: String
    private var signer: SoftwarePasskeySigner?

    /// - Parameters:
    ///   - directory: holds `software-passkey.json` and the descriptor file.
    public init(directory: URL, descriptorFileName: String = "wallet-descriptor.json", rpID: String = "rp.hiy.invalid", origin: String = "https://rp.hiy.invalid") {
        keyURL = directory.appendingPathComponent("software-passkey.json")
        descriptorURL = directory.appendingPathComponent(descriptorFileName)
        self.rpID = rpID
        self.origin = origin
    }

    // MARK: CredentialProbe

    public func findExisting() async -> ProbeResult {
        guard FileManager.default.fileExists(atPath: descriptorURL.path) else { return .none }
        do {
            let signer = try loadSigner()
            return .found(credentialID: signer.credentialID)
        } catch VaultError.noKey {
            return .none
        } catch {
            return .error(String(describing: error))
        }
    }

    // MARK: PasskeyRegistrar

    public func register() async throws(RegistrationFailure) -> PasskeyRegistration {
        var id = Data(count: 16)
        let status = id.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        guard status == errSecSuccess else { throw .other("no secure random bytes") }
        let key = P256.Signing.PrivateKey()
        let created: SoftwarePasskeySigner
        do {
            created = try SoftwarePasskeySigner(privateKey: key, credentialID: id, rpID: rpID, origin: origin)
            try persist(Stored(credentialId: id.hexString, privateKey: key.rawRepresentation.hexString))
        } catch {
            throw .other(String(describing: error))
        }
        signer = created
        return PasskeyRegistration(credentialID: created.credentialID, publicKey65: created.publicKey65)
    }

    // MARK: Signing

    /// The signer for the stored credential, for the send flow. Throws `noKey` when none exists.
    public func passkeySigner() throws -> SoftwarePasskeySigner { try loadSigner() }

    // MARK: Storage

    private func loadSigner() throws -> SoftwarePasskeySigner {
        if let signer { return signer }
        guard FileManager.default.fileExists(atPath: keyURL.path) else { throw VaultError.noKey }
        do {
            let stored = try JSONDecoder().decode(Stored.self, from: Data(contentsOf: keyURL))
            let id = try Data(hexString: stored.credentialId)
            let raw = try Data(hexString: stored.privateKey)
            guard !id.isEmpty else { throw VaultError.unreadable("empty credential id") }
            let loaded = try SoftwarePasskeySigner(
                privateKey: try P256.Signing.PrivateKey(rawRepresentation: raw), credentialID: id, rpID: rpID, origin: origin)
            signer = loaded
            return loaded
        } catch let error as VaultError {
            throw error
        } catch {
            throw VaultError.unreadable(String(describing: error))
        }
    }

    private func persist(_ stored: Stored) throws {
        let directory = keyURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(stored)
        // Create with 0600 from the start, so the key is never readable by others, even briefly.
        let temp = directory.appendingPathComponent(".software-passkey.\(UUID().uuidString).tmp")
        guard FileManager.default.createFile(atPath: temp.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw VaultError.unreadable("cannot write the key file")
        }
        _ = try FileManager.default.replaceItemAt(keyURL, withItemAt: temp)
    }
}
