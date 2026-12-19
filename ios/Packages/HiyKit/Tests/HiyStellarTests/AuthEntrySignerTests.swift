import CryptoKit
import HiyCore
import HiyPasskey
import XCTest
import stellarsdk
@testable import HiyStellar

private actor CallCounter {
    private(set) var count = 0
    func increment() { count += 1 }
}

private struct CountingPasskey: PasskeySigner {
    let inner: any PasskeySigner
    let counter: CallCounter
    func sign(challenge: Data) async throws -> WebAuthnAssertion {
        await counter.increment()
        return try await inner.sign(challenge: challenge)
    }
}

/// Signs `fixed` whatever it is asked to sign: a passkey answering the wrong question.
private struct FixedChallengePasskey: PasskeySigner {
    let inner: SoftwarePasskeySigner
    let fixed: Data
    func sign(challenge: Data) async throws -> WebAuthnAssertion { try await inner.sign(challenge: fixed) }
}

private struct FailingPasskey: PasskeySigner {
    struct Cancelled: Error, Equatable {}
    func sign(challenge: Data) async throws -> WebAuthnAssertion { throw Cancelled() }
}

final class AuthEntrySignerTests: XCTestCase {
    private var chain: VectorChain!
    private let testKey = P256.Signing.PrivateKey()
    private var software: SoftwarePasskeySigner!
    private var signer: WebAuthnSigner!
    private var counter: CallCounter!
    private var entrySigner: AuthEntrySigner!
    private var intent: TransferIntent!
    private var recordedXDR: String!

    private func softwarePasskey(
        key: P256.Signing.PrivateKey = P256.Signing.PrivateKey(), credentialID: Data? = nil,
        flags: AuthenticatorFlags = [.userPresent, .userVerified]
    ) throws -> SoftwarePasskeySigner {
        try SoftwarePasskeySigner(
            privateKey: key, credentialID: credentialID ?? chain.signer.credentialID, rpID: "rp.hiy.invalid",
            origin: "https://rp.hiy.invalid", flags: flags)
    }

    override func setUpWithError() throws {
        chain = try VectorChain()
        software = try softwarePasskey(key: testKey)
        signer = try WebAuthnSigner(verifier: chain.network.webauthnVerifier, publicKey65: software.publicKey65, credentialID: chain.signer.credentialID)
        counter = CallCounter()
        entrySigner = AuthEntrySigner(network: chain.network, signer: signer, passkey: CountingPasskey(inner: software, counter: counter))
        intent = try chain.intent()
        recordedXDR = try chain.vector.string("recordedAuthEntry.xdrRecordedBySimulation")
    }

    private func signerWith(_ passkey: any PasskeySigner) -> AuthEntrySigner {
        AuthEntrySigner(network: chain.network, signer: signer, passkey: CountingPasskey(inner: passkey, counter: counter))
    }

    // MARK: Happy path

    func testSignsTheVectorEntryAndProducesTheVectorChallenge() async throws {
        let signed = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)
        XCTAssertEqual(signed.digest.challenge, try chain.vector.string("steps.5_challenge"))
        XCTAssertEqual(signed.digest.digest, chain.digest.digest)
        XCTAssertEqual(signed.signatureExpirationLedger, chain.expiration)
        let count = await counter.count
        XCTAssertEqual(count, 1)
    }

    func testTheSignedEntryChangesOnlyTheSignatureAndTheExpiration() async throws {
        let signed = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration + 5)
        let entry = try SorobanAuthorizationEntryXDR(fromBase64: signed.entryXDR)
        guard case .addressV2(let credentials) = entry.credentials else { return XCTFail("not v2") }
        XCTAssertEqual(credentials.nonce, chain.credentials.nonce)
        XCTAssertEqual(try xdrBytes(credentials.address), try xdrBytes(chain.credentials.address))
        XCTAssertEqual(credentials.signatureExpirationLedger, chain.expiration + 5)
        XCTAssertEqual(try xdrBytes(entry.rootInvocation), try xdrBytes(chain.recordedEntry.rootInvocation))
        XCTAssertEqual(
            try xdrBytes(credentials.signature),
            try AuthPayload.xdr(signer: signer, assertion: signed.assertion))
    }

    func testTheSignedChallengeMatchesTheDigestOfTheSignedEntry() async throws {
        // What the chain will recompute from the submitted entry must be what the passkey signed.
        let expiration = chain.expiration + 9
        let signed = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: expiration)
        let entry = try SorobanAuthorizationEntryXDR(fromBase64: signed.entryXDR)
        let recomputed = try AuthDigest(entry: entry, signatureExpirationLedger: expiration, networkPassphrase: chain.network.passphrase)
        XCTAssertEqual(WebAuthnVerifier.parseClientData(signed.assertion.clientDataJSON)?.challenge, recomputed.challenge)
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: signed.assertion.signature, publicKey65: signer.publicKey65,
            authenticatorData: signed.assertion.authenticatorData, clientDataJSON: signed.assertion.clientDataJSON))
    }

    func testTheSignedEntryStillPassesTheGuard() async throws {
        let signed = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)
        XCTAssertNoThrow(try InvocationGuard(network: chain.network).verify(SorobanAuthorizationEntryXDR(fromBase64: signed.entryXDR), intent: intent))
    }

    // MARK: The passkey is never asked before the guard passes

    private func assertNoPasskeyCall(file: StaticString = #filePath, line: UInt = #line) async {
        let count = await counter.count
        XCTAssertEqual(count, 0, "the passkey must not be asked to sign", file: file, line: line)
    }

    func testAWrongAmountNeverReachesThePasskey() async throws {
        let other = try TransferIntent(from: intent.from, to: intent.to, amount: USDCAmount(baseUnits: 1))
        do {
            _ = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: other, signatureExpirationLedger: chain.expiration)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual((error as? InvocationGuardError)?.field, .amount)
        }
        await assertNoPasskeyCall()
    }

    func testAWrongRecipientNeverReachesThePasskey() async throws {
        let other = try TransferIntent(from: intent.from, to: StellarAddress(NetworkConfig.circleTestnetUSDCIssuer), amount: intent.amount)
        do {
            _ = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: other, signatureExpirationLedger: chain.expiration)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual((error as? InvocationGuardError)?.field, .to)
        }
        await assertNoPasskeyCall()
    }

    func testALegacyV1EntryNeverReachesThePasskey() async throws {
        var v1 = chain.recordedEntry
        v1.credentials = .address(chain.credentials)
        do {
            _ = try await entrySigner.sign(authEntryXDR: try xdrBytes(v1).base64, intent: intent, signatureExpirationLedger: chain.expiration)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual((error as? InvocationGuardError)?.field, .credentials)
        }
        await assertNoPasskeyCall()
    }

    func testAnEntryWithASubInvocationNeverReachesThePasskey() async throws {
        var withSub = chain.recordedEntry
        withSub.rootInvocation.subInvocations = [SorobanAuthorizedInvocationXDR(function: withSub.rootInvocation.function, subInvocations: [])]
        do {
            _ = try await entrySigner.sign(authEntryXDR: try xdrBytes(withSub).base64, intent: intent, signatureExpirationLedger: chain.expiration)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual((error as? InvocationGuardError)?.field, .subInvocations)
        }
        await assertNoPasskeyCall()
    }

    func testUndecodableEntriesNeverReachThePasskey() async throws {
        for bad in ["", "not base64!", "AAAA", String(recordedXDR.prefix(40))] {
            do {
                _ = try await entrySigner.sign(authEntryXDR: bad, intent: intent, signatureExpirationLedger: chain.expiration)
                XCTFail("must throw for \(bad)")
            } catch {
                guard case .invalidEntryXDR? = error as? AuthEntrySignerError else { return XCTFail("\(bad): \(error)") }
            }
        }
        await assertNoPasskeyCall()
    }

    // MARK: A bad answer from the passkey is never turned into a transaction

    func testRejectsAnotherCredential() async throws {
        let other = signerWith(try softwarePasskey(key: testKey, credentialID: Data([9, 9, 9])))
        await XCTAssertThrowsAsync(try await other.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)) {
            XCTAssertEqual($0 as? AuthEntrySignerError, .credentialMismatch)
        }
    }

    func testRejectsASignatureFromAnotherKey() async throws {
        let impostor = signerWith(try softwarePasskey())
        await XCTAssertThrowsAsync(try await impostor.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)) {
            XCTAssertEqual($0 as? AuthEntrySignerError, .assertionSignatureInvalid)
        }
    }

    func testRejectsAnAssertionWithoutUserVerification() async throws {
        let noUV = signerWith(try softwarePasskey(key: testKey, flags: [.userPresent]))
        await XCTAssertThrowsAsync(try await noUV.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)) { error in
            guard case .verifierWouldReject(let problems)? = error as? AuthEntrySignerError else { return XCTFail("\(error)") }
            XCTAssertTrue(problems.joined().contains("VerifiedBitNotSet"), "\(problems)")
        }
    }

    func testRejectsAnAssertionForAnotherChallenge() async throws {
        let wrong = signerWith(FixedChallengePasskey(inner: software, fixed: Data(repeating: 7, count: 32)))
        await XCTAssertThrowsAsync(try await wrong.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)) { error in
            guard case .verifierWouldReject(let problems)? = error as? AuthEntrySignerError else { return XCTFail("\(error)") }
            XCTAssertTrue(problems.joined().contains("ChallengeInvalid"), "\(problems)")
        }
    }

    func testAPasskeyFailureIsPassedThroughUnchanged() async throws {
        let cancelled = signerWith(FailingPasskey())
        await XCTAssertThrowsAsync(try await cancelled.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)) {
            XCTAssertEqual($0 as? FailingPasskey.Cancelled, FailingPasskey.Cancelled())
        }
    }

    // MARK: Expiration

    func testExpirationLedgerIsLatestPlusTheWindow() throws {
        XCTAssertEqual(try AuthEntrySigner.expirationLedger(latestLedger: 1000), 1100)
        XCTAssertEqual(try AuthEntrySigner.expirationLedger(latestLedger: 1000, validForLedgers: 5), 1005)
        XCTAssertEqual(try AuthEntrySigner.expirationLedger(latestLedger: UInt32.max - 100), UInt32.max)
        XCTAssertThrowsError(try AuthEntrySigner.expirationLedger(latestLedger: UInt32.max - 99)) {
            XCTAssertEqual($0 as? AuthEntrySignerError, .expirationLedgerOverflow)
        }
    }
}

/// `XCTAssertThrowsError` for async expressions.
func XCTAssertThrowsAsync<T>(
    _ expression: @autoclosure () async throws -> T, file: StaticString = #filePath, line: UInt = #line,
    _ handler: (any Error) -> Void
) async {
    do {
        _ = try await expression()
        XCTFail("expected an error", file: file, line: line)
    } catch {
        handler(error)
    }
}
