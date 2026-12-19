import Foundation

/// Something that holds a passkey and signs a challenge with it.
///
/// `challenge` is the raw 32-byte auth digest. An implementation puts its base64url form into
/// `clientDataJSON`, so the on-chain verifier can compare it with the digest it computes itself.
/// Two implementations: `PlatformPasskeySigner` (Secure Enclave, user verification required) and
/// `SoftwarePasskeySigner` (CryptoKit, for tests and the simulator).
public protocol PasskeySigner: Sendable {
    func sign(challenge: Data) async throws -> WebAuthnAssertion
}
