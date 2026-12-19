import Foundation

public enum WebAuthnAssertionError: Error, Equatable, Sendable {
    case signatureLength(Int)
    /// `s` is above n/2. The Soroban host rejects such a signature, so it can never be submitted.
    case signatureNotLowS
    case emptyAuthenticatorData
    case emptyClientDataJSON
}

/// What a passkey returns for one signing request, in the exact form the OZ WebAuthn verifier takes.
///
/// Holding a value proves the invariants the chain needs: `signature` is 64 bytes of `r || s` with a
/// low `s`. (Whether it verifies is a separate question: `WebAuthnVerifier.isValid`.)
public struct WebAuthnAssertion: Sendable, Equatable {
    public let credentialID: Data
    /// rpIdHash (32) | flags (1) | signCount (4), as the authenticator produced it.
    public let authenticatorData: Data
    /// The exact bytes the authenticator hashed. Never re-serialized.
    public let clientDataJSON: Data
    /// 64-byte raw `r || s`, low-S.
    public let signature: Data

    public init(credentialID: Data, authenticatorData: Data, clientDataJSON: Data, signature: Data) throws {
        guard !authenticatorData.isEmpty else { throw WebAuthnAssertionError.emptyAuthenticatorData }
        guard !clientDataJSON.isEmpty else { throw WebAuthnAssertionError.emptyClientDataJSON }
        guard signature.count == 64 else { throw WebAuthnAssertionError.signatureLength(signature.count) }
        guard try P256Signature.isLowS(raw: signature) else { throw WebAuthnAssertionError.signatureNotLowS }
        self.credentialID = credentialID
        self.authenticatorData = authenticatorData
        self.clientDataJSON = clientDataJSON
        self.signature = signature
    }
}
