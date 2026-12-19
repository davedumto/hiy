import CryptoKit
import HiyCore
import XCTest
@testable import HiyPasskey

/// A `HardwareKey` that is a software key, and records what it was asked. Stands in for the Secure Enclave.
final class SoftwareHardwareKey: HardwareKey, @unchecked Sendable {
    let privateKey = P256.Signing.PrivateKey()
    var publicKey65: Data { privateKey.publicKey.x963Representation }
    private(set) var reasons: [String] = []
    private(set) var messages: [Data] = []
    var failure: (any Error)?

    func signDER(_ message: Data, reason: String) async throws -> Data {
        reasons.append(reason)
        messages.append(message)
        if let failure { throw failure }
        return try privateKey.signature(for: message).derRepresentation
    }
}

final class EnclavePasskeySignerTests: XCTestCase {
    private let credentialID = Data([1, 2, 3, 4])
    private let rpID = "rp.hiy.invalid"
    private let origin = "https://rp.hiy.invalid"
    private let challenge = Data((0..<32).map(UInt8.init))

    private func signer(_ key: SoftwareHardwareKey) throws -> EnclavePasskeySigner {
        try EnclavePasskeySigner(key: key, credentialID: credentialID, rpID: rpID, origin: origin)
    }

    func testTheAssertionIsValidForTheKeysPublicKey() async throws {
        let key = SoftwareHardwareKey()
        let assertion = try await signer(key).sign(challenge: challenge)
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: key.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
        XCTAssertEqual(assertion.credentialID, credentialID)
    }

    func testItBuildsTheSameDataAsTheSoftwareSigner() async throws {
        let key = SoftwareHardwareKey()
        let enclave = try await signer(key).sign(challenge: challenge)
        let software = try await SoftwarePasskeySigner(privateKey: key.privateKey, credentialID: credentialID, rpID: rpID, origin: origin)
            .sign(challenge: challenge)
        XCTAssertEqual(enclave.authenticatorData, software.authenticatorData)
        XCTAssertEqual(enclave.clientDataJSON, software.clientDataJSON)
    }

    func testTheOnChainVerifierWouldAcceptIt() async throws {
        let assertion = try await signer(SoftwareHardwareKey()).sign(challenge: challenge)
        XCTAssertEqual(
            OZVerifierRules.violations(authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON, challengeDigest: challenge), [],
            "user present and user verified are set, and the challenge is the digest")
    }

    func testTheSignatureIsLowS() async throws {
        for _ in 0..<20 {
            let assertion = try await signer(SoftwareHardwareKey()).sign(challenge: challenge)
            XCTAssertTrue(try P256Signature.isLowS(raw: assertion.signature), "the verifier rejects a high-S signature")
        }
    }

    func testTheTouchIDSheetSaysWhatItIsFor() async throws {
        let key = SoftwareHardwareKey()
        _ = try await signer(key).sign(challenge: challenge)
        XCTAssertEqual(key.reasons, [EnclavePasskeySigner.approvalReason])
        XCTAssertFalse(EnclavePasskeySigner.approvalReason.isEmpty)
    }

    func testOnlyAThirtyTwoByteDigestIsSigned() async throws {
        let key = SoftwareHardwareKey()
        for bad in [0, 31, 33, 64] {
            do {
                _ = try await signer(key).sign(challenge: Data(count: bad))
                XCTFail("signed a \(bad)-byte challenge")
            } catch { XCTAssertEqual(error as? SoftwarePasskeyError, .challengeLength(bad)) }
        }
        XCTAssertTrue(key.messages.isEmpty, "the key (and Touch ID) is never asked for a bad challenge")
    }

    func testACancelledTouchIDPassesThroughAndSignsNothing() async throws {
        let key = SoftwareHardwareKey()
        struct Cancelled: Error, Equatable {}
        key.failure = Cancelled()
        do {
            _ = try await signer(key).sign(challenge: challenge)
            XCTFail("a cancelled prompt produced a signature")
        } catch { XCTAssertEqual(error as? Cancelled, Cancelled()) }
    }

    func testAnUnembeddableRPIDOrOriginIsRefused() throws {
        let key = SoftwareHardwareKey()
        XCTAssertThrowsError(try EnclavePasskeySigner(key: key, credentialID: credentialID, rpID: "a\"b", origin: origin))
        XCTAssertThrowsError(try EnclavePasskeySigner(key: key, credentialID: credentialID, rpID: rpID, origin: ""))
    }
}
