import HiyCore
import HiyStellar
import XCTest
@testable import HiyOnboarding

final class PasskeyErrorClassifierTests: XCTestCase {
    private typealias C = PasskeyErrorClassifier

    func testCancelIsACancelWhateverThePasscodeSays() {
        for passcode in [true, false] {
            XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: C.Code.canceled, detail: "", isPasscodeSet: { passcode }), .userCancelled)
        }
    }

    func testDeviceNotConfiguredIsNoPasscodeWhenThereIsNoPasscodeOtherwiseKeychain() {
        XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: 1010, detail: "", isPasscodeSet: { false }), .noPasscode)
        XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: 1010, detail: "", isPasscodeSet: { true }), .keychainUnavailable)
    }

    func testAnUndocumentedFailureWithoutAPasscodeIsStillNoPasscode() {
        XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: 1004, detail: "x", isPasscodeSet: { false }), .noPasscode)
    }

    func testOtherFailuresKeepTheirCodeForTheLog() {
        XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: 1004, detail: "boom", isPasscodeSet: { true }), .other("1004: boom"))
        XCTAssertEqual(C.classifyRegistration(inAuthorizationDomain: true, code: 1001 + 1000, detail: "d", isPasscodeSet: { true }), .other("2001: d"))
    }

    func testAnErrorOutsideTheAuthorizationDomainIsOtherAndNeverAsksForThePasscode() {
        let result = C.classifyRegistration(inAuthorizationDomain: false, code: 1001, detail: "NSURLError", isPasscodeSet: { XCTFail("must not be asked"); return true })
        XCTAssertEqual(result, .other("NSURLError"))
    }

    func testTheProbeTreatsNotInteractiveAsNoneAndCancelAsAnErrorNeverNone() {
        XCTAssertEqual(C.classifyProbe(inAuthorizationDomain: true, code: C.Code.notInteractive, detail: ""), .none)
        guard case .error = C.classifyProbe(inAuthorizationDomain: true, code: C.Code.canceled, detail: "") else { return XCTFail() }
        guard case .error = C.classifyProbe(inAuthorizationDomain: true, code: 1004, detail: "") else { return XCTFail() }
        guard case .error = C.classifyProbe(inAuthorizationDomain: false, code: 1005, detail: "") else { return XCTFail() }
    }

    func testTheCodesMatchTheSDKHeader() {
        XCTAssertEqual([C.Code.unknown, C.Code.canceled, C.Code.invalidResponse, C.Code.notHandled, C.Code.failed, C.Code.notInteractive], [1000, 1001, 1002, 1003, 1004, 1005])
        XCTAssertEqual(C.Code.deviceNotConfiguredForPasskeyCreation, 1010)
    }
}

final class LocalAddressDeriverTests: XCTestCase {
    private struct Predictor: AddressPredicting {
        let result: Result<StellarAddress, any Error>
        func predict(credentialID: Data, publicKey65: Data) async throws -> StellarAddress { try result.get() }
    }

    private struct Offline: Error {}

    private func vectorCase() throws -> (network: NetworkConfig, credentialID: Data, key: Data, expected: StellarAddress) {
        let data = try Data(contentsOf: HiyTestSupportPath.vector)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let c = try XCTUnwrap((root["cases"] as? [[String: Any]])?.first { ($0["name"] as? String) == "live-salt-0-credential-16-bytes" })
        return (
            try NetworkConfig.bundledTestnet(), try Data(hexString: try XCTUnwrap(c["credentialId"] as? String)),
            try Data(hexString: try XCTUnwrap(c["publicKey65"] as? String)), try StellarAddress(try XCTUnwrap(c["expectedAddress"] as? String), expecting: .contract))
    }

    func testDerivesTheVectorAddressLocally() throws {
        let v = try vectorCase()
        let deriver = LocalAddressDeriver(network: v.network, relay: Predictor(result: .failure(Offline())))
        XCTAssertEqual(try deriver.derive(publicKey65: v.key, credentialID: v.credentialID), v.expected)
    }

    func testTheRelayAgreeing() async throws {
        let v = try vectorCase()
        let deriver = LocalAddressDeriver(network: v.network, relay: Predictor(result: .success(v.expected)))
        let r = await deriver.crossCheck(local: v.expected, publicKey65: v.key, credentialID: v.credentialID)
        XCTAssertEqual(r, .match)
    }

    func testTheRelayDisagreeingIsAMismatchAndCarriesItsAddress() async throws {
        let v = try vectorCase()
        let other = try StellarAddress(kind: .contract, payload: Data(repeating: 1, count: 32))
        let deriver = LocalAddressDeriver(network: v.network, relay: Predictor(result: .success(other)))
        let r = await deriver.crossCheck(local: v.expected, publicKey65: v.key, credentialID: v.credentialID)
        XCTAssertEqual(r, .mismatch(relay: other))
    }

    func testAnyRelayFailureIsUnavailableNeverAMismatch() async throws {
        let v = try vectorCase()
        let failures: [any Error] = [Offline(), RelayError.server(status: 500, code: "internal", message: "x", cause: nil), RelayError.server(status: 502, code: "network_error", message: "x", cause: nil)]
        for failure in failures {
            let deriver = LocalAddressDeriver(network: v.network, relay: Predictor(result: .failure(failure)))
            let r = await deriver.crossCheck(local: v.expected, publicKey65: v.key, credentialID: v.credentialID)
            guard case .unavailable = r else { return XCTFail("\(failure) gave \(r)") }
        }
    }

    func testABadKeyThrowsInsteadOfDerivingSomething() throws {
        let v = try vectorCase()
        let deriver = LocalAddressDeriver(network: v.network, relay: Predictor(result: .failure(Offline())))
        XCTAssertThrowsError(try deriver.derive(publicKey65: Data(repeating: 4, count: 65), credentialID: v.credentialID))
        XCTAssertThrowsError(try deriver.derive(publicKey65: v.key, credentialID: Data()))
    }
}

enum HiyTestSupportPath {
    static var vector: URL {
        get throws { try RepoFilesProxy.file("docs/vectors/address-derivation.json") }
    }
}
