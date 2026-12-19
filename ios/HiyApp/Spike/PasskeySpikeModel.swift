import AuthenticationServices
import CryptoKit
import HiyCore
import HiyPasskey
import SwiftUI

/// What a registration produced, kept so the Sign button can verify its assertion locally.
/// Both fields are public data; nothing secret is stored.
private struct StoredCredential: Codable {
    let credentialID: String // base64url
    let publicKeyHex: String // 65 bytes, 0x04 || x || y
}

private enum SpikeError: Error, CustomStringConvertible {
    case missing(String)
    case mismatch(String)

    var description: String {
        switch self {
        case .missing(let what): return "missing \(what)"
        case .mismatch(let what): return "mismatch: \(what)"
        }
    }
}

/// Spike B: passkey registration and assertion, printing the exact values the Soroban side needs.
@MainActor
final class PasskeySpikeModel: NSObject, ObservableObject {
    @Published private(set) var log = ""
    @Published private(set) var isBusy = false

    private enum InFlight {
        case register(challenge: Data)
        case sign(challenge: Data)
    }

    private static let storageKey = "spikeB.credential"
    /// The fixed 32-byte challenge for the sign step (SHA-256 of a constant string).
    static let fixedChallenge = Data(SHA256.hash(data: Data("hiy-spike-b-fixed-challenge".utf8)))

    private var inFlight: InFlight?
    private var controller: ASAuthorizationController?
    private var stored: StoredCredential? {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(stored), forKey: Self.storageKey) }
    }

    override init() {
        if let data = UserDefaults.standard.data(forKey: Self.storageKey) {
            stored = try? JSONDecoder().decode(StoredCredential.self, from: data)
        }
        super.init()
    }

    var configurationNote: String {
        if let rpID = PasskeyConfig.rpID { return "RP_ID: \(rpID)" }
        return "RP_ID is not configured. Set PasskeyConfig.rpID to a domain we control (see docs/spikes/B-passkey-ios.md)."
    }

    var canRegister: Bool { PasskeyConfig.rpID != nil && !isBusy }
    var canSign: Bool { PasskeyConfig.rpID != nil && stored != nil && !isBusy }

    // MARK: Actions

    func register() {
        guard let rpID = PasskeyConfig.rpID, canRegister else { return }
        do {
            let challenge = try Self.randomBytes(32)
            let userID = try Self.randomBytes(32)
            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
            let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: "hiy-spike-b", userID: userID)
            // The on-chain verifier rejects assertions without the User Verified flag.
            request.userVerificationPreference = .required
            start(request, as: .register(challenge: challenge), title: "REGISTER")
        } catch {
            append("ERROR: \(error)")
        }
    }

    func sign() {
        guard let rpID = PasskeyConfig.rpID, let stored, canSign else { return }
        guard let credentialID = try? Base64URL.decode(stored.credentialID) else {
            append("ERROR: stored credential ID is corrupt; register again")
            return
        }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
        let request = provider.createCredentialAssertionRequest(challenge: Self.fixedChallenge)
        request.allowedCredentials = [ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credentialID)]
        request.userVerificationPreference = .required
        start(request, as: .sign(challenge: Self.fixedChallenge), title: "SIGN")
    }

    func clearLog() { log = "" }

    // MARK: Plumbing

    private func start(_ request: ASAuthorizationRequest, as kind: InFlight, title: String) {
        append("--- \(title) ---")
        inFlight = kind
        isBusy = true
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        controller.performRequests()
    }

    private func finish() {
        inFlight = nil
        controller = nil
        isBusy = false
    }

    private func append(_ line: String) {
        log += line + "\n"
    }

    private static func randomBytes(_ count: Int) throws -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else {
            throw SpikeError.missing("secure random bytes")
        }
        return Data(bytes)
    }

    // MARK: Results

    private func report(_ registration: ASAuthorizationPlatformPublicKeyCredentialRegistration, challenge: Data) {
        do {
            guard let raw = registration.rawAttestationObject else { throw SpikeError.missing("rawAttestationObject") }
            let object = try AttestationObject(parsing: raw)
            let credential = try object.registeredCredential()
            guard credential.credentialID == registration.credentialID else {
                throw SpikeError.mismatch("credential ID in authData differs from the response's credentialID")
            }
            let client = WebAuthnVerifier.parseClientData(registration.rawClientDataJSON)
            let publicKey = credential.publicKey.uncompressed65
            let credentialID = Base64URL.encode(credential.credentialID)

            append("attestation format: \(object.format)")
            append("authenticator flags: 0x\(String(object.authenticatorData.flags.rawValue, radix: 16))")
            append("clientData type: \(client?.type ?? "unparseable")")
            append("clientData challenge matches: \(client?.challenge == Base64URL.encode(challenge))")
            append("credentialId (base64url, \(credential.credentialID.count) bytes): \(credentialID)")
            append("publicKey (\(publicKey.count) bytes, hex): \(publicKey.hexString)")

            stored = StoredCredential(credentialID: credentialID, publicKeyHex: publicKey.hexString)
        } catch {
            append("ERROR: \(error)")
        }
    }

    private func report(_ assertion: ASAuthorizationPlatformPublicKeyCredentialAssertion, challenge: Data) {
        do {
            let raw = try P256Signature.rawLowS(fromDER: assertion.signature)
            // Show whether Apple's signature already had a low s, so the normalization is visible.
            let derAsRaw = try P256.Signing.ECDSASignature(derRepresentation: assertion.signature).rawRepresentation
            let wasNormalized = derAsRaw != raw

            append("authenticatorData (hex): \(assertion.rawAuthenticatorData.hexString)")
            append("clientDataJSON: \(String(decoding: assertion.rawClientDataJSON, as: UTF8.self))")
            append("signature DER (\(assertion.signature.count) bytes): \(assertion.signature.hexString)")
            append("signature raw r||s (\(raw.count) bytes): \(raw.hexString)")
            append("low-S: \(try P256Signature.isLowS(raw: raw)) (s was flipped: \(wasNormalized))")

            if let stored {
                append("credentialId matches stored: \(Base64URL.encode(assertion.credentialID) == stored.credentialID)")
                let publicKey = try Data(hexString: stored.publicKeyHex)
                let valid = WebAuthnVerifier.isValid(
                    rawSignature: raw, publicKey65: publicKey,
                    authenticatorData: assertion.rawAuthenticatorData, clientDataJSON: assertion.rawClientDataJSON
                )
                append("LOCAL VERIFY (CryptoKit P256): \(valid ? "PASSED" : "FAILED")")
            } else {
                append("LOCAL VERIFY: skipped, no stored public key")
            }

            let problems = OZVerifierRules.violations(
                authenticatorData: assertion.rawAuthenticatorData,
                clientDataJSON: assertion.rawClientDataJSON,
                challengeDigest: challenge
            )
            append(problems.isEmpty ? "OZ verifier rules: none violated" : "OZ verifier rules violated: \(problems.joined(separator: "; "))")
        } catch {
            append("ERROR: \(error)")
        }
    }
}

extension PasskeySpikeModel: ASAuthorizationControllerDelegate {
    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        defer { finish() }
        switch (authorization.credential, inFlight) {
        case (let registration as ASAuthorizationPlatformPublicKeyCredentialRegistration, .register(let challenge)?):
            report(registration, challenge: challenge)
        case (let assertion as ASAuthorizationPlatformPublicKeyCredentialAssertion, .sign(let challenge)?):
            report(assertion, challenge: challenge)
        default:
            append("ERROR: unexpected credential type \(type(of: authorization.credential))")
        }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        defer { finish() }
        append("ERROR: \(error)")
    }
}

extension PasskeySpikeModel: ASAuthorizationControllerPresentationContextProviding {
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows }.flatMap { $0 }
        return windows.first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
}
