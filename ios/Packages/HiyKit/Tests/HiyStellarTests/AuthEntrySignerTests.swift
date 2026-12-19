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

    // MARK: Escrow entries (EscrowInvocationGuard in front of the same primitive)

    private func escrowSigner(configured: Bool = true) throws -> (AuthEntrySigner, EscrowWorld) {
        let world = try EscrowWorld(escrowConfigured: configured)
        return (AuthEntrySigner(network: world.network, signer: signer, passkey: CountingPasskey(inner: software, counter: counter)), world)
    }

    func testSignsAnEscrowCreateAndTheChallengeMatchesTheSignedEntry() async throws {
        let (escrowSigner, world) = try escrowSigner()
        let entry = try world.createEntry(recipient: nil)
        let signed = try await escrowSigner.sign(authEntryXDR: entry.base64XDR, escrowIntent: world.createPhone(), signatureExpirationLedger: 6_324_200)
        let count = await counter.count
        XCTAssertEqual(count, 1)

        let signedEntry = try SorobanAuthorizationEntryXDR(fromBase64: signed.entryXDR)
        XCTAssertEqual(try xdrBytes(signedEntry.rootInvocation), try xdrBytes(entry.rootInvocation), "only the signature and expiration change")
        XCTAssertNoThrow(try EscrowInvocationGuard(network: world.network).verify(signedEntry, intent: world.createPhone()))
        // A create has two authorization contexts (the escrow call and the USDC transfer it pulls), so the account
        // needs two rule ids: with one it fails on chain with ContextRuleIdsLengthMismatch (3014), found on testnet.
        XCTAssertEqual(AuthEntrySigner.defaultContextRuleIDs(for: entry), [0, 0])
        let recomputed = try AuthDigest(
            entry: signedEntry, signatureExpirationLedger: 6_324_200, networkPassphrase: world.network.passphrase, contextRuleIDs: [0, 0])
        XCTAssertEqual(WebAuthnVerifier.parseClientData(signed.assertion.clientDataJSON)?.challenge, recomputed.challenge)
        guard case .addressV2(let credentials) = signedEntry.credentials else { return XCTFail("not v2") }
        XCTAssertEqual(
            try xdrBytes(credentials.signature),
            try AuthPayload.xdr(signer: signer, assertion: signed.assertion, contextRuleIDs: [0, 0]))
    }

    func testOneContextRuleIDPerAuthorizationContext() throws {
        let world = try EscrowWorld()
        XCTAssertEqual(AuthEntrySigner.defaultContextRuleIDs(for: try world.settleEntry("accept")), [0], "claim: one context")
        XCTAssertEqual(AuthEntrySigner.defaultContextRuleIDs(for: try world.settleEntry("decline")), [0])
        XCTAssertEqual(AuthEntrySigner.defaultContextRuleIDs(for: try world.createEntry(recipient: world.recipient)), [0, 0], "create: escrow + USDC transfer")
        XCTAssertEqual(AuthEntrySigner.defaultContextRuleIDs(for: chain.recordedEntry), [0], "a plain transfer: one context")
    }

    func testAnExplicitContextRuleIDListOverridesTheDefault() async throws {
        let custom = AuthEntrySigner(network: chain.network, signer: signer, passkey: software, contextRuleIDs: [0, 3])
        let signed = try await custom.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)
        let entry = try SorobanAuthorizationEntryXDR(fromBase64: signed.entryXDR)
        let digest = try AuthDigest(entry: entry, signatureExpirationLedger: chain.expiration, networkPassphrase: chain.network.passphrase, contextRuleIDs: [0, 3])
        XCTAssertEqual(WebAuthnVerifier.parseClientData(signed.assertion.clientDataJSON)?.challenge, digest.challenge)
    }

    func testSignsAnEscrowClaimAndDecline() async throws {
        let (escrowSigner, world) = try escrowSigner()
        _ = try await escrowSigner.sign(authEntryXDR: try world.settleEntry("accept").base64XDR, escrowIntent: world.accept(), signatureExpirationLedger: 10)
        _ = try await escrowSigner.sign(authEntryXDR: try world.settleEntry("decline").base64XDR, escrowIntent: world.decline(), signatureExpirationLedger: 10)
        let count = await counter.count
        XCTAssertEqual(count, 2)
    }

    func testAnEscrowEntryTheGuardRejectsNeverReachesThePasskey() async throws {
        let (escrowSigner, world) = try escrowSigner()
        let good = try world.createEntry(recipient: nil)
        var extraSub = good
        extraSub.rootInvocation.subInvocations.append(try world.fundingTransfer())
        let cases: [(String, SorobanAuthorizationEntryXDR, EscrowIntent, GuardedField)] = [
            ("wrong funding amount", good.editingSub { $0.args[2] = .i128(Int128PartsXDR(hi: 0, lo: 1)) }, world.createPhone(), .amount),
            ("extra sub-invocation", extraSub, world.createPhone(), .subInvocations),
            ("a recipient the user did not choose", good.editingRoot { $0.args[2] = .address(try! world.recipient.scAddress()) }, world.createPhone(), .recipient),
            ("another claim", good.editingRoot { $0.args[1] = .bytes(Data(count: 32)) }, world.createPhone(), .claimID),
            ("another escrow", good.editingRoot { $0.contractAddress = try! world.usdc.scAddress() }, world.createPhone(), .escrowContract),
            ("a claim entry for a create intent", try world.settleEntry("accept"), world.createPhone(), .credentialsAddress),
            ("a decline entry for a claim intent", try world.settleEntry("decline"), world.accept(), .function),
        ]
        for (label, entry, intent, field) in cases {
            do {
                _ = try await escrowSigner.sign(authEntryXDR: entry.base64XDR, escrowIntent: intent, signatureExpirationLedger: 10)
                XCTFail("\(label): must throw")
            } catch {
                XCTAssertEqual((error as? InvocationGuardError)?.field, field, label)
            }
        }
        await assertNoPasskeyCall()
    }

    func testAnEscrowSignerOnANetworkWithoutAnEscrowNeverReachesThePasskey() async throws {
        let (unconfigured, world) = try escrowSigner(configured: false)
        let entry = try EscrowWorld().createEntry(recipient: nil)
        do {
            _ = try await unconfigured.sign(authEntryXDR: entry.base64XDR, escrowIntent: world.createPhone(), signatureExpirationLedger: 10)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual((error as? InvocationGuardError)?.field, .escrowContract)
        }
        await assertNoPasskeyCall()
    }

    func testAnInvalidEscrowIntentNeverReachesThePasskey() async throws {
        let (escrowSigner, world) = try escrowSigner()
        let entry = try world.createEntry(recipient: nil)
        do {
            _ = try await escrowSigner.sign(
                authEntryXDR: entry.base64XDR, escrowIntent: .create(from: world.sender, claimID: world.claimID, recipient: nil, amount: .zero),
                signatureExpirationLedger: 10)
            XCTFail("must throw")
        } catch {
            XCTAssertEqual(error as? EscrowIntentError, .amountNotPositive)
        }
        await assertNoPasskeyCall()
    }

    func testUndecodableEscrowEntriesNeverReachThePasskey() async throws {
        let (escrowSigner, world) = try escrowSigner()
        for bad in ["", "not base64!", "AAAA"] {
            do {
                _ = try await escrowSigner.sign(authEntryXDR: bad, escrowIntent: world.accept(), signatureExpirationLedger: 10)
                XCTFail("must throw for \(bad)")
            } catch {
                guard case .invalidEntryXDR? = error as? AuthEntrySignerError else { return XCTFail("\(bad): \(error)") }
            }
        }
        await assertNoPasskeyCall()
    }

    func testATransferEntryIsNotAnEscrowEntryAndTheOtherWayRound() async throws {
        let (escrowSigner, world) = try escrowSigner()
        do {
            _ = try await escrowSigner.sign(authEntryXDR: recordedXDR, escrowIntent: world.accept(), signatureExpirationLedger: chain.expiration)
            XCTFail("must throw")
        } catch {
            XCTAssertTrue(error is InvocationGuardError, "\(error)")
        }
        do {
            _ = try await entrySigner.sign(authEntryXDR: try world.createEntry(recipient: nil).base64XDR, intent: intent, signatureExpirationLedger: 10)
            XCTFail("must throw")
        } catch {
            XCTAssertTrue(error is InvocationGuardError, "\(error)")
        }
        await assertNoPasskeyCall()
    }

    // MARK: The primitive

    private struct Refused: Error, Equatable {}

    func testThePrimitiveRunsTheVerifierBeforeThePasskeyAndPropagatesItsError() async throws {
        await XCTAssertThrowsAsync(try await entrySigner.sign(authEntryXDR: recordedXDR, signatureExpirationLedger: chain.expiration) { _ in throw Refused() }) {
            XCTAssertEqual($0 as? Refused, Refused())
        }
        await assertNoPasskeyCall()
    }

    func testThePrimitiveHandsTheDecodedEntryToTheVerifier() async throws {
        final class Box: @unchecked Sendable { var entry: SorobanAuthorizationEntryXDR? }
        let box = Box()
        let signed = try await entrySigner.sign(authEntryXDR: recordedXDR, signatureExpirationLedger: chain.expiration) { box.entry = $0 }
        XCTAssertEqual(try xdrBytes(try XCTUnwrap(box.entry)), try xdrBytes(chain.recordedEntry))
        XCTAssertEqual(signed.digest.challenge, try chain.vector.string("steps.5_challenge"))
        let count = await counter.count
        XCTAssertEqual(count, 1)
    }

    func testThePrimitiveDoesNotCallTheVerifierForAnUndecodableEntry() async throws {
        await XCTAssertThrowsAsync(try await entrySigner.sign(authEntryXDR: "AAAA", signatureExpirationLedger: 1) { _ in XCTFail("not reached") }) {
            guard case .invalidEntryXDR? = $0 as? AuthEntrySignerError else { return XCTFail("\($0)") }
        }
        await assertNoPasskeyCall()
    }

    func testTheTransferOverloadIsTheSameAsThePrimitiveWithTheTransferGuard() async throws {
        let viaIntent = try await entrySigner.sign(authEntryXDR: recordedXDR, intent: intent, signatureExpirationLedger: chain.expiration)
        let viaPrimitive = try await entrySigner.sign(authEntryXDR: recordedXDR, signatureExpirationLedger: chain.expiration) {
            try InvocationGuard(network: self.chain.network).verify($0, intent: self.intent)
        }
        XCTAssertEqual(viaIntent.digest.digest, viaPrimitive.digest.digest)
        XCTAssertEqual(viaIntent.entryXDR.count, viaPrimitive.entryXDR.count)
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
