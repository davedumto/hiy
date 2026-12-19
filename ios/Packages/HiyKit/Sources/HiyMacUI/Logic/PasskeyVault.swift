import Foundation
import HiyCore
import HiyOnboarding
import HiyPasskey

/// Where this Mac's wallet key lives.
public enum PasskeyKind: Sendable, Equatable {
    /// A Secure Enclave key behind Touch ID (D-047). Bound to this Mac, not synced.
    case secureEnclave
    /// A key in a file in the app's folder (D-035). Wallets made before D-047 keep using it.
    case software
}

/// What the Mac app needs from a key store: find the wallet's key at launch, make one for a new wallet, and sign.
public protocol PasskeyVault: CredentialProbe, PasskeyRegistrar {
    nonisolated var kind: PasskeyKind { get }
    /// The signer for the stored credential. Throws `VaultError.noKey` when there is none.
    func currentSigner() async throws -> any PasskeySigner
}

/// Writes a key file so that it is never readable by others, even briefly.
enum PrivateFile {
    /// Creates `url` with mode 0600 from the start (through a temp file in the same folder) and replaces any old one atomically.
    static func write(_ data: Data, to url: URL) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let temp = directory.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
        guard FileManager.default.createFile(atPath: temp.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw VaultError.unreadable("cannot write the key file")
        }
        _ = try FileManager.default.replaceItemAt(url, withItemAt: temp)
    }
}

/// Picks the key store for this Mac (D-047), by what is already on disk first, so an existing wallet never loses its key:
///
///     secure-enclave-passkey.json exists  -> Secure Enclave
///     software-passkey.json exists        -> software (a wallet made before Touch ID)
///     neither                             -> Secure Enclave when this Mac has one, else software
public enum MacPasskeyVault {
    public static func choose(
        directory: URL, enclaveAvailable: Bool, factory: any HardwareKeyFactory
    ) -> any PasskeyVault {
        let fileManager = FileManager.default
        let hasEnclaveKey = fileManager.fileExists(atPath: directory.appendingPathComponent(SecureEnclavePasskeyVault.fileName).path)
        let hasSoftwareKey = fileManager.fileExists(atPath: directory.appendingPathComponent(SoftwarePasskeyVault.fileName).path)
        if hasEnclaveKey || (!hasSoftwareKey && enclaveAvailable) {
            return SecureEnclavePasskeyVault(directory: directory, factory: factory)
        }
        return SoftwarePasskeyVault(directory: directory)
    }
}
