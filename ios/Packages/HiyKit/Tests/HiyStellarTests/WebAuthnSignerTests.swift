import CryptoKit
import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

final class WebAuthnSignerTests: XCTestCase {
    private let verifier = try! StellarAddress("CB5JK6RG2GZQLTWKYYAUY2CKRYII6Z2RQHKTXHKHZQH5AX4AXKB5H3Y7")
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation
    private let credentialID = Data([1, 2, 3, 4])

    func testKeyDataIsThePublicKeyFollowedByTheCredentialID() throws {
        let signer = try WebAuthnSigner(verifier: verifier, publicKey65: key, credentialID: credentialID)
        XCTAssertEqual(signer.keyData, key + credentialID)
        XCTAssertEqual(signer.keyData.count, 69)
    }

    func testScValIsTheExternalSignerVariant() throws {
        let signer = try WebAuthnSigner(verifier: verifier, publicKey65: key, credentialID: credentialID)
        guard case .vec(let items?) = try signer.scVal(), items.count == 3 else { return XCTFail("not a 3-element vec") }
        guard case .symbol("External") = items[0] else { return XCTFail("first element is not Symbol(External)") }
        guard case .address(let address) = items[1] else { return XCTFail("second element is not an address") }
        XCTAssertEqual(try StellarAddress(scAddress: address), verifier)
        guard case .bytes(let keyData) = items[2] else { return XCTFail("third element is not bytes") }
        XCTAssertEqual(keyData, signer.keyData)
    }

    func testKeyDataLimitIs256Bytes() throws {
        XCTAssertNoThrow(try WebAuthnSigner(verifier: verifier, publicKey65: key, credentialID: Data(repeating: 7, count: 191)))
        XCTAssertThrowsError(try WebAuthnSigner(verifier: verifier, publicKey65: key, credentialID: Data(repeating: 7, count: 192))) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .keyDataTooLong(257))
        }
    }

    func testRejectsBadKeys() throws {
        let cases: [(Data, WebAuthnSignerError)] = [
            (Data(), .publicKeyLength(0)),
            (Data(key.dropLast()), .publicKeyLength(64)),
            (key + Data([0]), .publicKeyLength(66)),
            (Data([0x02]) + key.dropFirst().prefix(64), .publicKeyNotUncompressed),
            (Data([0x04]) + Data(repeating: 1, count: 64), .publicKeyNotOnCurve),
            (Data([0x04]) + Data(count: 64), .publicKeyNotOnCurve),
        ]
        for (bad, error) in cases {
            XCTAssertThrowsError(try WebAuthnSigner(verifier: verifier, publicKey65: bad, credentialID: credentialID)) {
                XCTAssertEqual($0 as? WebAuthnSignerError, error)
            }
        }
    }

    func testRejectsEmptyCredentialIDAndAccountVerifier() throws {
        XCTAssertThrowsError(try WebAuthnSigner(verifier: verifier, publicKey65: key, credentialID: Data())) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .emptyCredentialID)
        }
        let account = try StellarAddress("GBSRQIQ7UVUVWR7PGU5MRROQJBI3HPGJZZE5QFDNRASRWTLCCMJFZZHH")
        XCTAssertThrowsError(try WebAuthnSigner(verifier: account, publicKey65: key, credentialID: credentialID)) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .verifierNotContract)
        }
    }
}
