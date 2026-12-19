#if os(iOS) || os(macOS)
import AuthenticationServices
import Foundation

public enum PlatformPasskeyError: Error, Equatable, Sendable {
    case challengeLength(Int)
    /// A second request while one is still on screen.
    case busy
    case cancelled
    case failed(code: Int, description: String)
    case unexpectedCredential
    /// The user picked, or the OS returned, a different credential than the account's signer.
    case credentialMismatch
    /// The assertion would be rejected on chain before the signature is even checked.
    case verifierWouldReject([String])
}

/// The real passkey: the Secure Enclave signs after Face ID / Touch ID (`userVerification: required`,
/// which the on-chain verifier insists on).
///
/// Compiles for iOS only. It has not been run: that needs an RP_ID we control and a signed build on
/// a device (Part D, docs/spikes/B-passkey-ios.md). The pure parts it relies on (DER to low-S raw
/// signature, the OZ verifier rules) are unit-tested.
@MainActor
public final class PlatformPasskeySigner: NSObject, PasskeySigner {
    public let rpID: String
    public let credentialID: Data
    private let presentationAnchor: @MainActor () -> ASPresentationAnchor
    private var pending: CheckedContinuation<WebAuthnAssertion, any Error>?
    private var pendingChallenge: Data?
    private var controller: ASAuthorizationController?

    public init(rpID: String, credentialID: Data, presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.rpID = rpID
        self.credentialID = credentialID
        self.presentationAnchor = presentationAnchor
    }

    public nonisolated func sign(challenge: Data) async throws -> WebAuthnAssertion {
        try await perform(challenge: challenge)
    }

    private func perform(challenge: Data) async throws -> WebAuthnAssertion {
        guard challenge.count == 32 else { throw PlatformPasskeyError.challengeLength(challenge.count) }
        guard pending == nil else { throw PlatformPasskeyError.busy }

        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.allowedCredentials = [ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credentialID)]
        request.userVerificationPreference = .required

        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        pendingChallenge = challenge

        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            controller.performRequests()
        }
    }

    private func finish(with result: Result<WebAuthnAssertion, any Error>) {
        let continuation = pending
        pending = nil
        pendingChallenge = nil
        controller = nil
        continuation?.resume(with: result)
    }

    private func assertion(from credential: any ASAuthorizationCredential, challenge: Data) throws -> WebAuthnAssertion {
        guard let platform = credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
            throw PlatformPasskeyError.unexpectedCredential
        }
        guard platform.credentialID == credentialID else { throw PlatformPasskeyError.credentialMismatch }
        let problems = OZVerifierRules.violations(
            authenticatorData: platform.rawAuthenticatorData,
            clientDataJSON: platform.rawClientDataJSON,
            challengeDigest: challenge
        )
        guard problems.isEmpty else { throw PlatformPasskeyError.verifierWouldReject(problems) }
        return try WebAuthnAssertion(
            credentialID: platform.credentialID,
            authenticatorData: platform.rawAuthenticatorData,
            clientDataJSON: platform.rawClientDataJSON,
            signature: try P256Signature.rawLowS(fromDER: platform.signature)
        )
    }
}

extension PlatformPasskeySigner: ASAuthorizationControllerDelegate {
    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let challenge = pendingChallenge else { return }
        finish(with: Result { try assertion(from: authorization.credential, challenge: challenge) })
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        let nsError = error as NSError
        if nsError.domain == ASAuthorizationError.errorDomain, nsError.code == ASAuthorizationError.canceled.rawValue {
            finish(with: .failure(PlatformPasskeyError.cancelled))
        } else {
            finish(with: .failure(PlatformPasskeyError.failed(code: nsError.code, description: nsError.localizedDescription)))
        }
    }
}

extension PlatformPasskeySigner: ASAuthorizationControllerPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        presentationAnchor()
    }
}
#endif
