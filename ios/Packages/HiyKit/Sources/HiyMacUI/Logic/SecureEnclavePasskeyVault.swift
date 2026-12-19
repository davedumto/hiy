import Foundation
import HiyCore
import HiyOnboarding
import HiyPasskey

/// The Mac wallet key in the Secure Enclave, behind Touch ID (D-047). The same job as `SoftwarePasskeyVault` (probe,
/// registrar, signer source), with the same rule: the probe answers `found` only when a descriptor exists too, so a key whose
/// wallet was never saved is not a wallet.
///
/// What is stored is the Enclave's key handle, an encrypted blob that only this Mac's chip can open. Losing the file or
/// the Mac loses the wallet's key: there is no iCloud copy. Testnet money only.
public actor SecureEnclavePasskeyVault: PasskeyVault {
    public static let fileName = "secure-enclave-passkey.json"

    private struct Stored: Codable {
        let credentialId: String
        let keyBlob: String
    }

    public nonisolated let kind = PasskeyKind.secureEnclave
    private let keyURL: URL
    private let descriptorURL: URL
    private let factory: any HardwareKeyFactory
    private let rpID: String
    private let origin: String
    private var signer: EnclavePasskeySigner?

    public init(
        directory: URL, descriptorFileName: String = "wallet-descriptor.json", factory: any HardwareKeyFactory,
        rpID: String = "rp.hiy.invalid", origin: String = "https://rp.hiy.invalid"
    ) {
        keyURL = directory.appendingPathComponent(Self.fileName)
        descriptorURL = directory.appendingPathComponent(descriptorFileName)
        self.factory = factory
        self.rpID = rpID
        self.origin = origin
    }

    // MARK: CredentialProbe

    public func findExisting() async -> ProbeResult {
        guard FileManager.default.fileExists(atPath: descriptorURL.path) else { return .none }
        do {
            return .found(credentialID: try loadSigner().credentialID)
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
        let created: EnclavePasskeySigner
        do {
            let (blob, key) = try factory.create()
            created = try EnclavePasskeySigner(key: key, credentialID: id, rpID: rpID, origin: origin)
            try PrivateFile.write(try JSONEncoder().encode(Stored(credentialId: id.hexString, keyBlob: blob.hexString)), to: keyURL)
        } catch {
            throw .other(String(describing: error))
        }
        signer = created
        return PasskeyRegistration(credentialID: created.credentialID, publicKey65: created.publicKey65)
    }

    // MARK: Signing

    public func currentSigner() async throws -> any PasskeySigner { try loadSigner() }

    private func loadSigner() throws -> EnclavePasskeySigner {
        if let signer { return signer }
        guard FileManager.default.fileExists(atPath: keyURL.path) else { throw VaultError.noKey }
        do {
            let stored = try JSONDecoder().decode(Stored.self, from: Data(contentsOf: keyURL))
            let id = try Data(hexString: stored.credentialId)
            guard !id.isEmpty else { throw VaultError.unreadable("empty credential id") }
            let key = try factory.open(blob: try Data(hexString: stored.keyBlob))
            let loaded = try EnclavePasskeySigner(key: key, credentialID: id, rpID: rpID, origin: origin)
            signer = loaded
            return loaded
        } catch let error as VaultError {
            throw error
        } catch {
            throw VaultError.unreadable(String(describing: error))
        }
    }
}
