#if os(iOS) || os(macOS)
import AuthenticationServices
import CryptoKit
import Foundation
import HiyCore
import HiyPasskey
import LocalAuthentication

/// Whether this device has a passcode, from the one place the system says so: `LAContext` reports
/// `passcodeNotSet` when it cannot start device-owner authentication for that reason.
enum DevicePasscode {
    static func isSet() -> Bool {
        var error: NSError?
        let context = LAContext()
        if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) { return true }
        return (error as? LAError)?.code != .passcodeNotSet
    }
}

private func randomBytes(_ count: Int) -> Data? {
    var bytes = [UInt8](repeating: 0, count: count)
    guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
    return Data(bytes)
}

/// Creates the wallet's passkey with the system (Face ID, the Secure Enclave, iCloud Keychain sync).
///
/// Compiles for iOS only. It has NOT been run: that needs an `RP_ID` with an apple-app-site-association
/// file and a signed build on a device (Part D, skipped: RP_ID and TEAM_ID were blank). What is tested is
/// the pure part: `PasskeyErrorClassifier` and `AttestationObject` parsing.
///
/// Each registration uses a fresh random user handle. Creating a passkey with the same user handle for
/// the same relying party can replace the earlier passkey, which here would orphan a wallet.
@MainActor
public final class PlatformPasskeyRegistrar: NSObject, PasskeyRegistrar {
    public let rpID: String
    private let accountName: String
    private let presentationAnchor: @MainActor () -> ASPresentationAnchor
    private var pending: CheckedContinuation<PasskeyRegistration, any Error>?
    private var controller: ASAuthorizationController?

    public init(rpID: String, accountName: String = Copy.text("onboarding.passkey.name"), presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.rpID = rpID
        self.accountName = accountName
        self.presentationAnchor = presentationAnchor
    }

    public nonisolated func register() async throws(RegistrationFailure) -> PasskeyRegistration {
        do {
            return try await perform()
        } catch let failure as RegistrationFailure {
            throw failure
        } catch {
            throw .other(String(describing: error))
        }
    }

    private func perform() async throws -> PasskeyRegistration {
        guard pending == nil else { throw RegistrationFailure.other("a registration is already on screen") }
        guard let challenge = randomBytes(32), let userID = randomBytes(32) else { throw RegistrationFailure.other("no secure random bytes") }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
        let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: accountName, userID: userID)
        // The on-chain verifier rejects assertions without the User Verified flag.
        request.userVerificationPreference = .required

        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            // Per the SDK header, on a registration request this option means "only present if the device is
            // currently set up to fulfil it", so a device that cannot create passkeys fails without UI.
            controller.performRequests(options: .preferImmediatelyAvailableCredentials)
        }
    }

    private func finish(_ result: Result<PasskeyRegistration, any Error>) {
        let continuation = pending
        pending = nil
        controller = nil
        continuation?.resume(with: result)
    }

    private func registration(from credential: any ASAuthorizationCredential) throws -> PasskeyRegistration {
        guard let platform = credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let raw = platform.rawAttestationObject
        else { throw RegistrationFailure.other("the system returned no attestation") }
        let attested = try AttestationObject(parsing: raw).registeredCredential()
        guard attested.credentialID == platform.credentialID else {
            throw RegistrationFailure.other("the credential id in the attestation differs from the response's")
        }
        return PasskeyRegistration(credentialID: attested.credentialID, publicKey65: attested.publicKey.uncompressed65)
    }
}

extension PlatformPasskeyRegistrar: ASAuthorizationControllerDelegate {
    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        finish(Result { try registration(from: authorization.credential) })
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        let nsError = error as NSError
        let failure = PasskeyErrorClassifier.classifyRegistration(
            inAuthorizationDomain: nsError.domain == ASAuthorizationError.errorDomain,
            code: nsError.code,
            detail: nsError.localizedDescription,
            isPasscodeSet: DevicePasscode.isSet)
        finish(.failure(failure))
    }
}

extension PlatformPasskeyRegistrar: ASAuthorizationControllerPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { presentationAnchor() }
}

/// Looks for an existing Hiy passkey for this Apple ID with an assertion request that may only be shown if a
/// credential is immediately available on this device. The signature is ignored: only the credential id matters here.
///
/// Compiles for iOS only; NOT run (see `PlatformPasskeyRegistrar`). What this does when the user has no
/// passkey is UNVERIFIED: the SDK header does not say which error the system returns, so both `notInteractive`
/// and `canceled` are handled (`PasskeyErrorClassifier.classifyProbe`).
@MainActor
public final class PlatformCredentialProbe: NSObject, CredentialProbe {
    public let rpID: String
    private let presentationAnchor: @MainActor () -> ASPresentationAnchor
    private var pending: CheckedContinuation<ProbeResult, Never>?
    private var controller: ASAuthorizationController?

    public init(rpID: String, presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.rpID = rpID
        self.presentationAnchor = presentationAnchor
    }

    public nonisolated func findExisting() async -> ProbeResult {
        await perform()
    }

    private func perform() async -> ProbeResult {
        guard pending == nil else { return .error("a check is already on screen") }
        guard let challenge = randomBytes(32) else { return .error("no secure random bytes") }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        return await withCheckedContinuation { continuation in
            pending = continuation
            controller.performRequests(options: .preferImmediatelyAvailableCredentials)
        }
    }

    private func finish(_ result: ProbeResult) {
        let continuation = pending
        pending = nil
        controller = nil
        continuation?.resume(returning: result)
    }
}

extension PlatformCredentialProbe: ASAuthorizationControllerDelegate {
    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let assertion = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
              !assertion.credentialID.isEmpty
        else { return finish(.error("the system returned something other than a passkey assertion")) }
        finish(.found(credentialID: assertion.credentialID))
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        let nsError = error as NSError
        finish(PasskeyErrorClassifier.classifyProbe(
            inAuthorizationDomain: nsError.domain == ASAuthorizationError.errorDomain,
            code: nsError.code,
            detail: nsError.localizedDescription))
    }
}

extension PlatformCredentialProbe: ASAuthorizationControllerPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { presentationAnchor() }
}
#endif
