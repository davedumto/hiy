import CryptoKit
import Foundation
import HiyPasskey

/// Passkeys kept in memory, for the simulator (no Secure Enclave passkeys there), tests and the debug build.
/// Nothing here is protected by hardware, and a release build of the app never uses it.
public actor SoftwareCredentialStore {
    private var signers: [Data: SoftwarePasskeySigner] = [:]
    private var order: [Data] = []

    public init() {}

    func add(_ signer: SoftwarePasskeySigner) {
        signers[signer.credentialID] = signer
        order.append(signer.credentialID)
    }

    public var credentialIDs: [Data] { order }

    /// The signer for a credential id, so a later send can be signed by it.
    public func signer(for credentialID: Data) -> SoftwarePasskeySigner? { signers[credentialID] }
}

/// Creates a software passkey: a fresh P-256 key and a random 16-byte credential id.
public struct SoftwarePasskeyRegistrar: PasskeyRegistrar {
    private let store: SoftwareCredentialStore
    private let rpID: String
    private let origin: String

    public init(store: SoftwareCredentialStore, rpID: String = "rp.hiy.invalid", origin: String = "https://rp.hiy.invalid") {
        self.store = store
        self.rpID = rpID
        self.origin = origin
    }

    public func register() async throws(RegistrationFailure) -> PasskeyRegistration {
        var id = Data(count: 16)
        let status = id.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        guard status == errSecSuccess else { throw .other("no secure random bytes") }
        let signer: SoftwarePasskeySigner
        do {
            signer = try SoftwarePasskeySigner(credentialID: id, rpID: rpID, origin: origin)
        } catch {
            throw .other(String(describing: error))
        }
        await store.add(signer)
        return PasskeyRegistration(credentialID: signer.credentialID, publicKey65: signer.publicKey65)
    }
}

/// Finds the first software passkey in the store, as the platform probe would find the Apple ID's passkey.
public struct SoftwareCredentialProbe: CredentialProbe {
    private let store: SoftwareCredentialStore

    public init(store: SoftwareCredentialStore) { self.store = store }

    public func findExisting() async -> ProbeResult {
        guard let first = await store.credentialIDs.first else { return .none }
        return .found(credentialID: first)
    }
}
