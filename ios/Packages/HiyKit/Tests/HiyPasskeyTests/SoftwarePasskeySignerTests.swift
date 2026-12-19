import CryptoKit
import HiyTestSupport
import XCTest
@testable import HiyCore
@testable import HiyPasskey

/// The software signer must build authenticatorData and clientDataJSON exactly like the relay's e2e
/// script. The golden vector (`docs/vectors/auth-digest.json`) records what that script produced.
final class SoftwarePasskeySignerTests: XCTestCase {
    private var vector: AuthDigestVector!
    private let credentialID = Data([0xa2, 0x0b, 0xe0, 0x16, 0x6d, 0x84, 0xb3, 0x3c, 0xc6, 0xdf, 0xc9, 0xb8, 0xa1, 0x5d, 0xb7, 0xd0])

    override func setUpWithError() throws { vector = try AuthDigestVector() }

    private func vectorSigner(
        flags: AuthenticatorFlags = [.userPresent, .userVerified],
        signCount: UInt32 = 0
    ) throws -> SoftwarePasskeySigner {
        try SoftwarePasskeySigner(
            credentialID: credentialID,
            rpID: try vector.string("inputs.relyingParty.rpId"),
            origin: try vector.string("inputs.relyingParty.origin"),
            flags: flags,
            signCount: signCount
        )
    }

    private func vectorChallenge() throws -> Data { try Data(hexString: try vector.string("steps.4_authDigest")) }

    // MARK: Byte-for-byte against the vector

    func testAuthenticatorDataEqualsVectorStep6() async throws {
        let assertion = try await vectorSigner().sign(challenge: try vectorChallenge())
        XCTAssertEqual(assertion.authenticatorData.hexString, try vector.string("steps.6_authenticatorData"))
    }

    func testClientDataJSONEqualsVectorStep7() async throws {
        let assertion = try await vectorSigner().sign(challenge: try vectorChallenge())
        XCTAssertEqual(String(decoding: assertion.clientDataJSON, as: UTF8.self), try vector.string("steps.7_clientDataJSON"))
    }

    func testChallengeInClientDataIsBase64URLOfTheDigest() async throws {
        let assertion = try await vectorSigner().sign(challenge: try vectorChallenge())
        let client = try XCTUnwrap(WebAuthnVerifier.parseClientData(assertion.clientDataJSON))
        XCTAssertEqual(client.challenge, try vector.string("steps.5_challenge"))
        XCTAssertEqual(client.type, "webauthn.get")
    }

    // MARK: The signature

    func testSignatureVerifiesAgainstTheSignersPublicKey() async throws {
        let signer = try vectorSigner()
        let assertion = try await signer.sign(challenge: try vectorChallenge())
        XCTAssertEqual(assertion.signature.count, 64)
        XCTAssertTrue(try P256Signature.isLowS(raw: assertion.signature))
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: signer.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
    }

    func testSignatureDoesNotVerifyForAnotherKeyOrAnotherChallenge() async throws {
        let signer = try vectorSigner()
        let other = try vectorSigner()
        let assertion = try await signer.sign(challenge: try vectorChallenge())
        XCTAssertFalse(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: other.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
        let tampered = Data(String(decoding: assertion.clientDataJSON, as: UTF8.self).replacingOccurrences(of: "origin", with: "0rigin").utf8)
        XCTAssertFalse(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: signer.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: tampered))
    }

    func testEverySignatureIsLowSAndValidOverManyRuns() async throws {
        // CryptoKit does not normalize s, so about half of the raw signatures have a high s. Run enough
        // signatures that the flipping branch is exercised, and check none escapes.
        let signer = try vectorSigner()
        let challenge = try vectorChallenge()
        for round in 0..<200 {
            let assertion = try await signer.sign(challenge: challenge)
            XCTAssertTrue(try P256Signature.isLowS(raw: assertion.signature), "round \(round)")
            XCTAssertTrue(WebAuthnVerifier.isValid(
                rawSignature: assertion.signature, publicKey65: signer.publicKey65,
                authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON), "round \(round)")
        }
    }

    /// Records, in the test log, whether this CryptoKit signs deterministically. The tests above do not
    /// depend on the answer: the vector's private key was never recorded, so the signature cannot be
    /// reproduced either way, and the signature is verified instead.
    func testReportsWhetherCryptoKitECDSAIsDeterministic() async throws {
        let signer = try vectorSigner()
        let first = try await signer.sign(challenge: try vectorChallenge())
        let second = try await signer.sign(challenge: try vectorChallenge())
        print("CRYPTOKIT-ECDSA deterministic: \(first.signature == second.signature)")
        XCTAssertEqual(first.authenticatorData, second.authenticatorData)
        XCTAssertEqual(first.clientDataJSON, second.clientDataJSON)
    }

    // MARK: The recorded vector signature is consistent with the recorded key

    func testVectorSignatureVerifiesAgainstVectorPublicKey() throws {
        let raw = try Data(hexString: try vector.string("steps.9_rawSignatureRS"))
        XCTAssertTrue(try P256Signature.isLowS(raw: raw))
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: raw,
            publicKey65: try Data(hexString: try vector.string("inputs.publicKey65")),
            authenticatorData: try Data(hexString: try vector.string("steps.6_authenticatorData")),
            clientDataJSON: Data(try vector.string("steps.7_clientDataJSON").utf8)))
    }

    // MARK: Inputs

    func testAuthenticatorDataLayout() {
        let data = SoftwarePasskeySigner.authenticatorData(rpID: "example.com", flags: [.userPresent, .userVerified], signCount: 0x0102_0304)
        XCTAssertEqual(data.count, 37)
        XCTAssertEqual(Data(data.prefix(32)), Data(SHA256.hash(data: Data("example.com".utf8))))
        XCTAssertEqual(data[32], 0x05)
        XCTAssertEqual(Array(data.suffix(4)), [1, 2, 3, 4])
    }

    func testFlagsAreWrittenVerbatimAndTheVerifierRulesNoticeAMissingUV() async throws {
        let signer = try vectorSigner(flags: [.userPresent])
        let assertion = try await signer.sign(challenge: try vectorChallenge())
        XCTAssertEqual(assertion.authenticatorData[32], 0x01)
        let problems = OZVerifierRules.violations(
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON,
            challengeDigest: try vectorChallenge())
        XCTAssertEqual(problems.count, 1)
        XCTAssertTrue(problems[0].contains("VerifiedBitNotSet"))
    }

    func testTheDefaultAssertionBreaksNoVerifierRule() async throws {
        let assertion = try await vectorSigner().sign(challenge: try vectorChallenge())
        XCTAssertEqual(
            OZVerifierRules.violations(
                authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON,
                challengeDigest: try vectorChallenge()),
            [])
    }

    func testSignCountIsWrittenBigEndian() async throws {
        let assertion = try await vectorSigner(signCount: 258).sign(challenge: try vectorChallenge())
        XCTAssertEqual(Array(assertion.authenticatorData.suffix(4)), [0, 0, 1, 2])
    }

    func testRejectsAChallengeThatIsNot32Bytes() async throws {
        let signer = try vectorSigner()
        for length in [0, 1, 31, 33, 64] {
            do {
                _ = try await signer.sign(challenge: Data(count: length))
                XCTFail("length \(length) must be rejected")
            } catch {
                XCTAssertEqual(error as? SoftwarePasskeyError, .challengeLength(length))
            }
        }
    }

    func testRejectsRPIDAndOriginsThatNeedJSONEscaping() {
        for bad in ["", "a\"b", "a\\b", "é.example", "a\nb", "a\u{7f}b"] {
            XCTAssertThrowsError(try SoftwarePasskeySigner(credentialID: credentialID, rpID: bad, origin: "https://example.com")) {
                XCTAssertEqual($0 as? SoftwarePasskeyError, .unsupportedCharacters(field: "rpID"), bad)
            }
            XCTAssertThrowsError(try SoftwarePasskeySigner(credentialID: credentialID, rpID: "example.com", origin: bad)) {
                XCTAssertEqual($0 as? SoftwarePasskeyError, .unsupportedCharacters(field: "origin"), bad)
            }
        }
    }

    func testPublicKeyIsAnUncompressedP256Point() throws {
        let signer = try vectorSigner()
        XCTAssertEqual(signer.publicKey65.count, 65)
        XCTAssertEqual(signer.publicKey65[0], 0x04)
        XCTAssertNoThrow(try P256.Signing.PublicKey(x963Representation: signer.publicKey65))
        XCTAssertNotEqual(try vectorSigner().publicKey65, signer.publicKey65, "each default key is fresh")
    }

    func testAKnownPrivateKeyIsUsed() async throws {
        let key = P256.Signing.PrivateKey()
        let signer = try SoftwarePasskeySigner(privateKey: key, credentialID: credentialID, rpID: "example.com", origin: "https://example.com")
        XCTAssertEqual(signer.publicKey65, key.publicKey.x963Representation)
        let any: any PasskeySigner = signer
        let assertion = try await any.sign(challenge: Data(count: 32))
        XCTAssertEqual(assertion.credentialID, credentialID)
    }
}
