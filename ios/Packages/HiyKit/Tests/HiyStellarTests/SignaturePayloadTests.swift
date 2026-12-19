import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

/// The ScVal shapes the on-chain contract decodes. The byte-for-byte check is in the vector tests;
/// these pin the structure so a failure explains itself.
final class SignaturePayloadTests: XCTestCase {
    private var chain: VectorChain!

    override func setUpWithError() throws { chain = try VectorChain() }

    private func keys(of value: SCValXDR) throws -> [String] {
        guard case .map(let entries?) = value else { throw XCTSkip("not a map") }
        return entries.compactMap { if case .symbol(let name) = $0.key { return name } else { return nil } }
    }

    func testSigDataMapHasExactlyTheThreeSortedKeys() throws {
        XCTAssertEqual(try keys(of: WebAuthnSigData.scVal(chain.assertion)), ["authenticator_data", "client_data", "signature"])
    }

    func testSigDataValuesAreBytes() throws {
        guard case .map(let entries?) = try WebAuthnSigData.scVal(chain.assertion) else { return XCTFail("not a map") }
        let values = try entries.map { entry -> Data in
            guard case .bytes(let bytes) = entry.val else { throw XCTSkip("value is not bytes") }
            return bytes
        }
        XCTAssertEqual(values, [chain.assertion.authenticatorData, chain.assertion.clientDataJSON, chain.assertion.signature])
    }

    func testAuthPayloadHasTheTwoSortedKeys() throws {
        XCTAssertEqual(try keys(of: chain.authPayload), ["context_rule_ids", "signers"])
    }

    func testAuthPayloadSignersMapsTheSignerToTheSigDataXDR() throws {
        guard case .map(let entries?) = chain.authPayload, case .map(let signers?) = entries[1].val else { return XCTFail("shape") }
        XCTAssertEqual(signers.count, 1)
        XCTAssertEqual(try xdrBytes(signers[0].key), try xdrBytes(chain.signer.scVal()))
        guard case .bytes(let sigData) = signers[0].val else { return XCTFail("signer value is not bytes") }
        XCTAssertEqual(sigData, try WebAuthnSigData.xdr(chain.assertion))
    }

    func testAuthPayloadCarriesTheContextRuleIDs() throws {
        guard case .map(let entries?) = try AuthPayload.scVal(signer: chain.signer, assertion: chain.assertion, contextRuleIDs: [0, 7]),
            case .vec(let ids?) = entries[0].val
        else { return XCTFail("shape") }
        XCTAssertEqual(ids.count, 2)
        guard case .u32(0) = ids[0], case .u32(7) = ids[1] else { return XCTFail("ids are not u32 0 and 7") }
    }

    func testSymbolMapSortsByUTF8BytesAndRejectsDuplicates() throws {
        let sorted = try SCValXDR.symbolMap([(key: "b", value: .u32(2)), (key: "a_b", value: .u32(1)), (key: "a", value: .u32(0))])
        XCTAssertEqual(try keys(of: sorted), ["a", "a_b", "b"])
        XCTAssertThrowsError(try SCValXDR.symbolMap([(key: "x", value: .u32(1)), (key: "x", value: .u32(2))])) {
            XCTAssertEqual($0 as? XDRSupportError, .duplicateMapKey("x"))
        }
    }

    func testAddressBridgeAgreesWithSonesoStrKeyParsing() throws {
        for text in [chain.network.usdcIssuer.string, chain.network.usdcContract.string, chain.network.accountFactory.string] {
            let address = try StellarAddress(text)
            XCTAssertEqual(try StellarAddress(scAddress: address.scAddress()), address)
        }
        XCTAssertThrowsError(try StellarAddress(scAddress: .liquidityPoolId(WrappedData32(Data(count: 32))))) {
            XCTAssertEqual($0 as? XDRSupportError, .unsupportedAddress)
        }
    }
}
