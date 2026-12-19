import CryptoKit
import Foundation
import HiyCore

public enum SoftwarePasskeyError: Error, Equatable, Sendable {
    case challengeLength(Int)
    /// rpID or origin that cannot be embedded verbatim in the hand-built clientDataJSON.
    case unsupportedCharacters(field: String)
}

/// A passkey kept in memory, for unit tests and for the simulator (which has no Secure Enclave
/// passkeys). It builds authenticatorData and clientDataJSON exactly like the relay's e2e script
/// (`relay/src/smartAccount.ts`: `buildAuthenticatorData`, `buildClientDataJson`), so a transaction
/// signed by it takes the same path through the chain as one signed by a real device.
///
/// Never used in a release build of the app: nothing here is protected by hardware.
public struct SoftwarePasskeySigner: PasskeySigner {
    public let credentialID: Data
    public let rpID: String
    public let origin: String
    public let flags: AuthenticatorFlags
    public let signCount: UInt32
    private let privateKey: P256.Signing.PrivateKey

    /// - Parameters:
    ///   - flags: UP | UV by default. The on-chain verifier rejects an assertion without both.
    ///   - signCount: fixed, not incremented: the verifier ignores the counter.
    public init(
        privateKey: P256.Signing.PrivateKey = P256.Signing.PrivateKey(),
        credentialID: Data,
        rpID: String,
        origin: String,
        flags: AuthenticatorFlags = [.userPresent, .userVerified],
        signCount: UInt32 = 0
    ) throws {
        try Self.requireEmbeddable(rpID, field: "rpID")
        try Self.requireEmbeddable(origin, field: "origin")
        self.privateKey = privateKey
        self.credentialID = credentialID
        self.rpID = rpID
        self.origin = origin
        self.flags = flags
        self.signCount = signCount
    }

    /// `0x04 || x || y`, the first part of the signer's `key_data`.
    public var publicKey65: Data { privateKey.publicKey.x963Representation }

    public func sign(challenge: Data) async throws -> WebAuthnAssertion {
        try signSynchronously(challenge: challenge)
    }

    /// The same as `sign`, for callers that are not async (test helpers).
    public func signSynchronously(challenge: Data) throws -> WebAuthnAssertion {
        guard challenge.count == 32 else { throw SoftwarePasskeyError.challengeLength(challenge.count) }
        let authenticatorData = Self.authenticatorData(rpID: rpID, flags: flags, signCount: signCount)
        let clientDataJSON = Data(Self.clientDataJSON(challenge: challenge, origin: origin).utf8)

        // WebAuthn ES256: ECDSA-SHA256 over authenticatorData || SHA256(clientDataJSON). CryptoKit hashes
        // the message it is given, so pass the concatenation and not its digest.
        let message = authenticatorData + Data(SHA256.hash(data: clientDataJSON))
        let der = try privateKey.signature(for: message).derRepresentation
        return try WebAuthnAssertion(
            credentialID: credentialID,
            authenticatorData: authenticatorData,
            clientDataJSON: clientDataJSON,
            signature: try P256Signature.rawLowS(fromDER: der)
        )
    }

    /// `SHA256(rpID) || flags || signCount (big-endian u32)`: 37 bytes.
    static func authenticatorData(rpID: String, flags: AuthenticatorFlags, signCount: UInt32) -> Data {
        var data = Data(SHA256.hash(data: Data(rpID.utf8)))
        data.append(flags.rawValue)
        withUnsafeBytes(of: signCount.bigEndian) { data.append(contentsOf: $0) }
        return data
    }

    /// `{"type":"webauthn.get","challenge":"<base64url>","origin":"<origin>"}`: key order and
    /// spacing identical to `JSON.stringify({ type, challenge, origin })` in the e2e script.
    static func clientDataJSON(challenge: Data, origin: String) -> String {
        "{\"type\":\"webauthn.get\",\"challenge\":\"\(Base64URL.encode(challenge))\",\"origin\":\"\(origin)\"}"
    }

    /// The JSON is assembled by hand to match the e2e script byte for byte, so the strings that go
    /// into it must need no escaping: printable ASCII without a quote or a backslash.
    private static func requireEmbeddable(_ value: String, field: String) throws {
        let ok = !value.isEmpty && value.utf8.allSatisfy { $0 >= 0x20 && $0 < 0x7f && $0 != 0x22 && $0 != 0x5c }
        guard ok else { throw SoftwarePasskeyError.unsupportedCharacters(field: field) }
    }
}
