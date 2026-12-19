import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

/// An independent implementation of the same digest: Soneso's OpenZeppelin smart-account module
/// (its own fixture comes from the OZ Rust code). Agreement here, plus agreement with the golden
/// vector, means our digest is not merely consistent with itself. docs/spikes/D-soneso-v2.md.
final class SonesoCrossCheckTests: XCTestCase {
    func testSonesoComputesTheSameHostPayloadAndDigest() async throws {
        let chain = try VectorChain()
        let theirs = try await OZSmartAccountAuth.computeEntryAuthDigest(
            entry: chain.recordedEntry, expirationLedger: chain.expiration, networkPassphrase: chain.network.passphrase,
            contextRuleIds: [0], scheme: .preimageV1)
        XCTAssertEqual(theirs.signaturePayload, chain.digest.hostPayload)
        XCTAssertEqual(theirs.authDigest, chain.digest.digest)
    }

    func testSonesoAgreesAcrossExpirationsAndRuleSets() async throws {
        let chain = try VectorChain()
        for (expiration, rules) in [(chain.expiration, [UInt32(0)]), (chain.expiration + 17, [0]), (1, [3, 4]), (UInt32.max, [0])] {
            let ours = try AuthDigest(
                entry: chain.recordedEntry, signatureExpirationLedger: expiration,
                networkPassphrase: chain.network.passphrase, contextRuleIDs: rules)
            let theirs = try await OZSmartAccountAuth.computeEntryAuthDigest(
                entry: chain.recordedEntry, expirationLedger: expiration, networkPassphrase: chain.network.passphrase,
                contextRuleIds: rules, scheme: .preimageV1)
            XCTAssertEqual(theirs.authDigest, ours.digest, "expiration \(expiration), rules \(rules)")
        }
    }

    func testSonesoDerivesTheSameUSDCContract() throws {
        let issuer = try KeyPair(accountId: NetworkConfig.circleTestnetUSDCIssuer)
        let asset = try XCTUnwrap(Asset(type: AssetType.ASSET_TYPE_CREDIT_ALPHANUM4, code: "USDC", issuer: issuer))
        XCTAssertEqual(try asset.contractId(network: .testnet), NetworkConfig.circleTestnetUSDCContract)
    }

    func testSonesoStrKeyParsingAgreesWithOurs() throws {
        for text in [NetworkConfig.circleTestnetUSDCIssuer, "GBSRQIQ7UVUVWR7PGU5MRROQJBI3HPGJZZE5QFDNRASRWTLCCMJFZZHH"] {
            guard case .account(let key) = try SCAddressXDR(accountId: text) else { return XCTFail("not an account") }
            XCTAssertEqual(Data(key.bytes), try StellarAddress(text).payload)
        }
        guard case .contract(let id) = try SCAddressXDR(contractId: NetworkConfig.circleTestnetUSDCContract) else { return XCTFail("not a contract") }
        XCTAssertEqual(id.wrapped, try StellarAddress(NetworkConfig.circleTestnetUSDCContract).payload)
    }
}
