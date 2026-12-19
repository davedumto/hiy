import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

/// What the digest must bind to, and what it must refuse.
final class AuthDigestTests: XCTestCase {
    private var chain: VectorChain!

    override func setUpWithError() throws { chain = try VectorChain() }

    private func digest(
        entry: SorobanAuthorizationEntryXDR? = nil, expiration: UInt32? = nil, passphrase: String? = nil, rules: [UInt32] = [0]
    ) throws -> AuthDigest {
        try AuthDigest(
            entry: entry ?? chain.recordedEntry, signatureExpirationLedger: expiration ?? chain.expiration,
            networkPassphrase: passphrase ?? chain.network.passphrase, contextRuleIDs: rules)
    }

    func testIsDeterministic() throws {
        XCTAssertEqual(try digest(), try digest())
    }

    func testSignatureAndExpirationOnTheEntryDoNotChangeTheDigest() throws {
        // The digest is of what is being authorized, so a signed copy of the entry hashes the same.
        XCTAssertEqual(try digest(entry: chain.signedEntry).digest, try digest().digest)
    }

    func testBindsToTheExpirationLedger() throws {
        XCTAssertNotEqual(try digest(expiration: chain.expiration + 1).digest, try digest().digest)
    }

    func testBindsToTheNetwork() throws {
        XCTAssertNotEqual(try digest(passphrase: "Public Global Stellar Network ; September 2015").digest, try digest().digest)
    }

    func testBindsToTheContextRuleIDs() throws {
        XCTAssertNotEqual(try digest(rules: [1]).digest, try digest().digest)
        XCTAssertNotEqual(try digest(rules: [0, 0]).digest, try digest().digest)
    }

    func testBindsToTheNonce() throws {
        let edited = Entries.editingCredentials(chain.recordedEntry) { $0.nonce += 1 }
        XCTAssertNotEqual(try digest(entry: edited).digest, try digest().digest)
    }

    func testBindsToTheAccount() throws {
        let edited = Entries.editingCredentials(chain.recordedEntry) { $0.address = try! Entries.address(chain.network.accountFactory.string) }
        XCTAssertNotEqual(try digest(entry: edited).digest, try digest().digest)
    }

    func testBindsToTheAmountAndTheRecipient() throws {
        let amount = Entries.editingCall(chain.recordedEntry) { $0.args[2] = .i128(Int128PartsXDR(hi: 0, lo: 25_000_001)) }
        let recipient = Entries.editingCall(chain.recordedEntry) { $0.args[1] = .address(try! Entries.address(chain.network.accountFactory.string)) }
        XCTAssertNotEqual(try digest(entry: amount).digest, try digest().digest)
        XCTAssertNotEqual(try digest(entry: recipient).digest, try digest().digest)
    }

    func testChallengeIsBase64URLWithoutPaddingOf32Bytes() throws {
        let challenge = try digest().challenge
        XCTAssertEqual(challenge.count, 43)
        XCTAssertFalse(challenge.contains("="))
        XCTAssertEqual(try Base64URL.decode(challenge), try digest().digest)
    }

    func testRejectsLegacyV1Credentials() throws {
        var v1 = chain.recordedEntry
        v1.credentials = .address(chain.credentials)
        XCTAssertThrowsError(try digest(entry: v1)) { XCTAssertEqual($0 as? AuthDigestError, .unsupportedCredentials(.addressV1)) }
    }

    func testRejectsSourceAccountCredentials() throws {
        var source = chain.recordedEntry
        source.credentials = .sourceAccount
        XCTAssertThrowsError(try digest(entry: source)) { XCTAssertEqual($0 as? AuthDigestError, .unsupportedCredentials(.sourceAccount)) }
    }

    func testRejectsNoContextRuleIDs() throws {
        XCTAssertThrowsError(try digest(rules: [])) { XCTAssertEqual($0 as? AuthDigestError, .emptyContextRuleIDs) }
    }
}
