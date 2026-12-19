import XCTest
@testable import HiyCore
@testable import HiyPasskey

final class WebAuthnAssertionTests: XCTestCase {
    private let authData = Data(repeating: 1, count: 37)
    private let clientData = Data("{}".utf8)
    private let credentialID = Data([1, 2, 3])
    /// r = 1, s = 1: a valid low-S pair shape.
    private var lowS: Data { Data(count: 31) + Data([1]) + Data(count: 31) + Data([1]) }
    /// s = n - 1, far above n/2.
    private var highS: Data { Data(count: 31) + Data([1]) + Data(P256Signature.order.dropLast()) + Data([P256Signature.order[31] - 1]) }

    func testAcceptsLowS64ByteSignature() throws {
        let assertion = try WebAuthnAssertion(credentialID: credentialID, authenticatorData: authData, clientDataJSON: clientData, signature: lowS)
        XCTAssertEqual(assertion.signature, lowS)
        XCTAssertEqual(assertion.credentialID, credentialID)
    }

    func testRejectsHighS() {
        XCTAssertThrowsError(try WebAuthnAssertion(credentialID: credentialID, authenticatorData: authData, clientDataJSON: clientData, signature: highS)) {
            XCTAssertEqual($0 as? WebAuthnAssertionError, .signatureNotLowS)
        }
    }

    func testRejectsWrongSignatureLength() {
        for length in [0, 63, 65, 71, 72] {
            XCTAssertThrowsError(try WebAuthnAssertion(credentialID: credentialID, authenticatorData: authData, clientDataJSON: clientData, signature: Data(count: length)), "\(length)") {
                XCTAssertEqual($0 as? WebAuthnAssertionError, .signatureLength(length))
            }
        }
    }

    func testRejectsEmptyAuthenticatorDataAndClientData() {
        XCTAssertThrowsError(try WebAuthnAssertion(credentialID: credentialID, authenticatorData: Data(), clientDataJSON: clientData, signature: lowS)) {
            XCTAssertEqual($0 as? WebAuthnAssertionError, .emptyAuthenticatorData)
        }
        XCTAssertThrowsError(try WebAuthnAssertion(credentialID: credentialID, authenticatorData: authData, clientDataJSON: Data(), signature: lowS)) {
            XCTAssertEqual($0 as? WebAuthnAssertionError, .emptyClientDataJSON)
        }
    }
}
