import CryptoKit
import Foundation
import HiyCore
#if canImport(LocalAuthentication)
import LocalAuthentication
#endif

/// A P-256 private key that signs only with the user's say-so. In the app it is a Secure Enclave key behind Touch ID
/// (`SecureEnclaveKey`); in tests it is a software key (`HiyTestSupport`-style doubles), so the signer above it runs
/// without hardware.
public protocol HardwareKey: Sendable {
    /// `0x04 || x || y`.
    var publicKey65: Data { get }
    /// ECDSA-SHA256 over `message`, DER encoded. May put Touch ID on screen and wait for the user; `reason` is the sentence
    /// shown there. Throws when the user cancels.
    func signDER(_ message: Data, reason: String) async throws -> Data
}

/// Creates and reopens `HardwareKey`s. `blob` is whatever the key needs to be found again (for the Secure Enclave, the
/// opaque encrypted key handle, useless on any other Mac).
public protocol HardwareKeyFactory: Sendable {
    func create() throws -> (blob: Data, key: any HardwareKey)
    func open(blob: Data) throws -> any HardwareKey
}

/// A passkey signer whose key is a `HardwareKey`. It builds the same authenticatorData and clientDataJSON as
/// `SoftwarePasskeySigner`, so a transaction signed here takes the same path through the chain (the on-chain verifier
/// checks neither origin nor rpIdHash, D-020).
///
/// The flags say user present and user verified. That is true here: the key's access control requires Touch ID or the
/// Mac's password for every signature.
public struct EnclavePasskeySigner: PasskeySigner {
    /// The sentence on the Touch ID sheet.
    public static let approvalReason = Copy.text("common.approvePrompt")

    public let credentialID: Data
    public let rpID: String
    public let origin: String
    private let key: any HardwareKey

    public init(key: any HardwareKey, credentialID: Data, rpID: String, origin: String) throws {
        try SoftwarePasskeySigner.requireEmbeddable(rpID, field: "rpID")
        try SoftwarePasskeySigner.requireEmbeddable(origin, field: "origin")
        self.key = key
        self.credentialID = credentialID
        self.rpID = rpID
        self.origin = origin
    }

    public var publicKey65: Data { key.publicKey65 }

    public func sign(challenge: Data) async throws -> WebAuthnAssertion {
        guard challenge.count == 32 else { throw SoftwarePasskeyError.challengeLength(challenge.count) }
        let authenticatorData = SoftwarePasskeySigner.authenticatorData(rpID: rpID, flags: [.userPresent, .userVerified], signCount: 0)
        let clientDataJSON = Data(SoftwarePasskeySigner.clientDataJSON(challenge: challenge, origin: origin).utf8)
        // WebAuthn ES256: ECDSA-SHA256 over authenticatorData || SHA256(clientDataJSON).
        let message = authenticatorData + Data(SHA256.hash(data: clientDataJSON))
        let der = try await key.signDER(message, reason: Self.approvalReason)
        return try WebAuthnAssertion(
            credentialID: credentialID,
            authenticatorData: authenticatorData,
            clientDataJSON: clientDataJSON,
            signature: try P256Signature.rawLowS(fromDER: der)
        )
    }
}

#if canImport(LocalAuthentication)
public enum SecureEnclaveKeyError: Error, Equatable, Sendable {
    case unavailable
    case accessControl(String)
}

/// A Secure Enclave P-256 key. The private half never leaves the chip; every signature needs Touch ID, or the Mac's
/// password as the fallback (`.userPresence`). It is bound to this Mac and does not sync to iCloud.
///
/// NOT RUN against the real Enclave in the unit tests: that needs a signed app and a person at the sensor. See
/// `SecureEnclaveKeyTests` for what is checked without one.
public struct SecureEnclaveKey: HardwareKey, HardwareKeyFactory {
    private let blob: Data?
    public let publicKey65: Data

    /// The factory form: holds no key yet.
    public init() {
        blob = nil
        publicKey65 = Data()
    }

    private init(blob: Data, publicKey65: Data) {
        self.blob = blob
        self.publicKey65 = publicKey65
    }

    public static var isAvailable: Bool { SecureEnclave.isAvailable }

    public func create() throws -> (blob: Data, key: any HardwareKey) {
        guard Self.isAvailable else { throw SecureEnclaveKeyError.unavailable }
        var error: Unmanaged<CFError>?
        guard let control = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error)
        else { throw SecureEnclaveKeyError.accessControl(String(describing: error?.takeRetainedValue())) }
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: control)
        let blob = key.dataRepresentation
        return (blob, SecureEnclaveKey(blob: blob, publicKey65: key.publicKey.x963Representation))
    }

    public func open(blob: Data) throws -> any HardwareKey {
        guard Self.isAvailable else { throw SecureEnclaveKeyError.unavailable }
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
        return SecureEnclaveKey(blob: blob, publicKey65: key.publicKey.x963Representation)
    }

    public func signDER(_ message: Data, reason: String) async throws -> Data {
        guard let blob else { throw SecureEnclaveKeyError.unavailable }
        // Signing blocks until the person has used the sensor, so it runs off the cooperative pool.
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result {
                    let context = LAContext()
                    context.localizedReason = reason
                    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
                    return try key.signature(for: message).derRepresentation
                })
            }
        }
    }
}
#endif
