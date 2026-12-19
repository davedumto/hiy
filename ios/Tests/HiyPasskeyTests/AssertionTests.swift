import CryptoKit
import XCTest
@testable import HiyPasskey

final class WebAuthnAssertionTests: XCTestCase {
    private let challenge = Data(SHA256.hash(data: Data("hiy-test-challenge".utf8)))

    private func rawLowS(_ assertion: Fixtures.SignedAssertion) throws -> Data {
        try P256Signature.rawLowS(fromDER: assertion.derSignature)
    }

    func testValidAssertionVerifiesAfterConversion() throws {
        for _ in 0..<50 {
            let assertion = try Fixtures.signAssertion(challenge: challenge)
            XCTAssertTrue(WebAuthnAssertion.isValid(
                rawSignature: try rawLowS(assertion), publicKey65: assertion.publicKey65,
                authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON
            ))
        }
    }

    func testTamperingBreaksVerification() throws {
        let assertion = try Fixtures.signAssertion(challenge: challenge)
        let raw = try rawLowS(assertion)

        var authData = assertion.authenticatorData
        authData[authData.startIndex + 33] ^= 0x01
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw, publicKey65: assertion.publicKey65, authenticatorData: authData, clientDataJSON: assertion.clientDataJSON))

        var client = assertion.clientDataJSON
        client[client.startIndex + 2] ^= 0x01
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw, publicKey65: assertion.publicKey65, authenticatorData: assertion.authenticatorData, clientDataJSON: client))

        var badSignature = raw
        badSignature[badSignature.startIndex + 10] ^= 0x01
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: badSignature, publicKey65: assertion.publicKey65, authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))

        let otherKey = P256.Signing.PrivateKey().publicKey.x963Representation
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw, publicKey65: otherKey, authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
    }

    func testRejectsMalformedInputsWithoutCrashing() throws {
        let assertion = try Fixtures.signAssertion(challenge: challenge)
        let raw = try rawLowS(assertion)
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw.dropLast(), publicKey65: assertion.publicKey65, authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw, publicKey65: Data(count: 65), authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
        XCTAssertFalse(WebAuthnAssertion.isValid(rawSignature: raw, publicKey65: Data(), authenticatorData: Data(), clientDataJSON: Data()))
    }

    func testParseClientDataIgnoresExtraFields() {
        let json = Fixtures.clientDataJSON(challenge: challenge, extra: ",\"crossOrigin\":false")
        XCTAssertEqual(WebAuthnAssertion.parseClientData(json), ClientData(type: "webauthn.get", challenge: Base64URL.encode(challenge)))
        XCTAssertNil(WebAuthnAssertion.parseClientData(Data("not json".utf8)))
        XCTAssertNil(WebAuthnAssertion.parseClientData(Data("{\"type\":\"webauthn.get\"}".utf8)))
    }
}

final class OZVerifierRulesTests: XCTestCase {
    private let digest = Data(SHA256.hash(data: Data("preimage".utf8)))

    private func violations(
        flags: UInt8 = 0x1D, type: String = "webauthn.get", challenge: Data? = nil,
        authData: Data? = nil, clientData: Data? = nil, digest overrideDigest: Data? = nil
    ) -> [String] {
        OZVerifierRules.violations(
            authenticatorData: authData ?? Fixtures.authenticatorData(flags: flags),
            clientDataJSON: clientData ?? Fixtures.clientDataJSON(type: type, challenge: challenge ?? digest),
            challengeDigest: overrideDigest ?? digest
        )
    }

    func testAcceptsAWellFormedAssertion() {
        XCTAssertEqual(violations(), [])
    }

    func testRejectsMissingUserVerified() {
        let problems = violations(flags: 0x01)
        XCTAssertEqual(problems.count, 1)
        XCTAssertTrue(problems[0].contains("VerifiedBitNotSet"))
    }

    func testRejectsMissingUserPresent() {
        XCTAssertTrue(violations(flags: 0x04).joined().contains("PresentBitNotSet"))
    }

    func testRejectsBackupStateWithoutEligibility() {
        XCTAssertTrue(violations(flags: 0x15).joined().contains("BackupEligibilityAndStateNotSet")) // UP|UV|BS
        XCTAssertEqual(violations(flags: 0x1D), [])
        XCTAssertEqual(violations(flags: 0x0D), []) // BE without BS is fine
    }

    func testRejectsWrongType() {
        XCTAssertTrue(violations(type: "webauthn.create").joined().contains("TypeFieldInvalid"))
    }

    func testRejectsWrongChallenge() {
        XCTAssertTrue(violations(challenge: Data(repeating: 9, count: 32)).joined().contains("ChallengeInvalid"))
    }

    func testChallengeUsesOnlyTheFirst32DigestBytes() {
        let longer = digest + Data([1, 2, 3])
        XCTAssertEqual(violations(digest: longer), [])
    }

    func testRejectsShortDigest() {
        XCTAssertTrue(violations(digest: Data(count: 31)).joined().contains("SignaturePayloadInvalid"))
    }

    func testRejectsShortAuthenticatorData() {
        XCTAssertTrue(violations(authData: Data(count: 36)).joined().contains("AuthDataFormatInvalid"))
    }

    func testRejectsOversizedAndUnparseableClientData() {
        let huge = Fixtures.clientDataJSON(challenge: digest, extra: ",\"pad\":\"" + String(repeating: "a", count: 1100) + "\"")
        XCTAssertTrue(violations(clientData: huge).joined().contains("ClientDataTooLong"))
        XCTAssertTrue(violations(clientData: Data("nope".utf8)).joined().contains("JsonParseError"))
    }
}

final class EncodingTests: XCTestCase {
    func testHexRoundTrip() throws {
        let data = Data([0x00, 0x0f, 0xa5, 0xff])
        XCTAssertEqual(data.hexString, "000fa5ff")
        XCTAssertEqual(try Data(hexString: "000FA5ff"), data)
        XCTAssertEqual(try Data(hexString: ""), Data())
    }

    func testHexRejectsBadInput() {
        XCTAssertThrowsError(try Data(hexString: "abc")) { XCTAssertEqual($0 as? HexError, .oddLength) }
        XCTAssertThrowsError(try Data(hexString: "zz")) { XCTAssertEqual($0 as? HexError, .invalidCharacter) }
    }

    func testBase64URLKnownVectors() throws {
        // RFC 4648 section 10, URL-safe alphabet, no padding.
        XCTAssertEqual(Base64URL.encode(Data()), "")
        XCTAssertEqual(Base64URL.encode(Data("f".utf8)), "Zg")
        XCTAssertEqual(Base64URL.encode(Data("fo".utf8)), "Zm8")
        XCTAssertEqual(Base64URL.encode(Data("foo".utf8)), "Zm9v")
        XCTAssertEqual(Base64URL.encode(Data([0xfb, 0xff, 0xfe])), "-__-")
        XCTAssertEqual(try Base64URL.decode("-__-"), Data([0xfb, 0xff, 0xfe]))
    }

    func testBase64URLRoundTripsEveryLengthUpTo40() throws {
        for length in 0...40 {
            let data = Data((0..<length).map { UInt8(truncatingIfNeeded: $0 &* 37 &+ 11) })
            XCTAssertEqual(try Base64URL.decode(Base64URL.encode(data)), data, "length \(length)")
        }
    }

    func testBase64URLRejectsBadInput() {
        for (text, error) in [
            ("Zg==", Base64URLError.invalidCharacter),   // padding
            ("a+b/", .invalidCharacter),                 // standard alphabet
            ("Zm 9v", .invalidCharacter),                // whitespace
            ("Z", .invalidLength),                       // 1 mod 4
            ("Zh", .nonCanonical),                       // trailing bits set
        ] {
            XCTAssertThrowsError(try Base64URL.decode(text), text) { XCTAssertEqual($0 as? Base64URLError, error, text) }
        }
    }

    func testChallengeEncodingIs43CharactersForA32ByteDigest() {
        XCTAssertEqual(Base64URL.encode(Data(count: 32)).count, 43)
    }
}
