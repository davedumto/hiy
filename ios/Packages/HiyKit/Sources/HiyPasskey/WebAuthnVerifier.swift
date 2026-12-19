import CryptoKit
import Foundation
import HiyCore

/// The two fields of `clientDataJSON` that matter here. Unknown fields (origin, crossOrigin, ...)
/// are ignored, the same way the OZ verifier ignores them.
public struct ClientData: Decodable, Equatable, Sendable {
    public let type: String
    public let challenge: String
}

public enum WebAuthnVerifier {
    /// ES256 as WebAuthn defines it: the signature covers `authenticatorData || SHA256(clientDataJSON)`.
    /// `rawSignature` is 64-byte `r || s`; `publicKey65` is `0x04 || x || y`.
    public static func isValid(
        rawSignature: Data,
        publicKey65: Data,
        authenticatorData: Data,
        clientDataJSON: Data
    ) -> Bool {
        guard rawSignature.count == 64,
              let key = try? P256.Signing.PublicKey(x963Representation: publicKey65),
              let signature = try? P256.Signing.ECDSASignature(rawRepresentation: rawSignature)
        else { return false }
        var message = authenticatorData
        message.append(Data(SHA256.hash(data: clientDataJSON)))
        return key.isValidSignature(signature, for: message)
    }

    public static func parseClientData(_ json: Data) -> ClientData? {
        try? JSONDecoder().decode(ClientData.self, from: json)
    }
}

/// What the OpenZeppelin WebAuthn verifier would reject, ignoring the signature itself.
/// Mirrors `webauthn::verify` in stellar-contracts v0.8.0
/// (packages/accounts/src/verifiers/webauthn.rs:302-359). Lets a passkey assertion be checked on
/// the phone before any transaction is built.
public enum OZVerifierRules {
    public static let maxClientDataLength = 1024

    /// `challengeDigest` is the 32-byte value the verifier receives as its `signature_payload`.
    /// An empty result means the verifier would accept everything except possibly the signature.
    public static func violations(authenticatorData: Data, clientDataJSON: Data, challengeDigest: Data) -> [String] {
        var problems: [String] = []

        if clientDataJSON.count > maxClientDataLength {
            problems.append("clientDataJSON longer than \(maxClientDataLength) bytes (ClientDataTooLong)")
        }
        if let client = WebAuthnVerifier.parseClientData(clientDataJSON) {
            if client.type != "webauthn.get" {
                problems.append("type is \(client.type), expected webauthn.get (TypeFieldInvalid)")
            }
            if challengeDigest.count < 32 {
                problems.append("challenge digest shorter than 32 bytes (SignaturePayloadInvalid)")
            } else if client.challenge != Base64URL.encode(challengeDigest.prefix(32)) {
                problems.append("challenge is not base64url of the first 32 digest bytes (ChallengeInvalid)")
            }
        } else {
            problems.append("clientDataJSON is not valid JSON with type and challenge (JsonParseError)")
        }

        if authenticatorData.count < AuthenticatorData.minimumLength {
            problems.append("authenticatorData shorter than 37 bytes (AuthDataFormatInvalid)")
        } else {
            let flags = AuthenticatorFlags(rawValue: authenticatorData[authenticatorData.startIndex + 32])
            if !flags.contains(.userPresent) { problems.append("UP flag not set (PresentBitNotSet)") }
            if !flags.contains(.userVerified) { problems.append("UV flag not set (VerifiedBitNotSet)") }
            if !flags.contains(.backupEligible) && flags.contains(.backupState) {
                problems.append("BS set without BE (BackupEligibilityAndStateNotSet)")
            }
        }
        return problems
    }
}
