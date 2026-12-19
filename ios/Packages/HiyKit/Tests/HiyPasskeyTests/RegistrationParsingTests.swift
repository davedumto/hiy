import CryptoKit
import XCTest
@testable import HiyPasskey
import HiyCore

final class COSEKeyTests: XCTestCase {
    private func parse(_ bytes: Data) throws -> COSEP256Key {
        try COSEP256Key(cbor: try CBORDecoder.decode(bytes))
    }

    func testParsesAValidKeyAndMatchesCryptoKitsEncoding() throws {
        let key = P256.Signing.PrivateKey()
        let (x, y) = Fixtures.p256Point(key)
        let parsed = try parse(Fixtures.coseKey(x: x, y: y))
        XCTAssertEqual(parsed.x, x)
        XCTAssertEqual(parsed.y, y)
        XCTAssertEqual(parsed.uncompressed65, key.publicKey.x963Representation)
        XCTAssertEqual(parsed.uncompressed65.count, 65)
        XCTAssertEqual(parsed.uncompressed65.first, 0x04)
    }

    func testRejectsNonMap() {
        XCTAssertThrowsError(try COSEP256Key(cbor: .array([]))) { XCTAssertEqual($0 as? COSEError, .notAMap) }
    }

    func testRejectsWrongKeyType() throws {
        let (x, y) = Fixtures.p256Point()
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: x, y: y, kty: 1))) {
            XCTAssertEqual($0 as? COSEError, .unexpectedValue(field: 1))
        }
    }

    func testRejectsWrongAlgorithm() throws {
        let (x, y) = Fixtures.p256Point()
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: x, y: y, alg: -8))) {
            XCTAssertEqual($0 as? COSEError, .unexpectedValue(field: 3))
        }
    }

    func testRejectsWrongCurve() throws {
        let (x, y) = Fixtures.p256Point()
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: x, y: y, crv: 2))) {
            XCTAssertEqual($0 as? COSEError, .unexpectedValue(field: -1))
        }
    }

    func testRejectsShortAndLongCoordinates() throws {
        let (x, y) = Fixtures.p256Point()
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: x.dropFirst(), y: y))) {
            XCTAssertEqual($0 as? COSEError, .coordinateLength(field: -2, length: 31))
        }
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: x, y: y + Data([0])))) {
            XCTAssertEqual($0 as? COSEError, .coordinateLength(field: -3, length: 33))
        }
    }

    func testRejectsMissingCoordinate() throws {
        let (x, _) = Fixtures.p256Point()
        let withoutY = Fixtures.map([
            (Fixtures.int(1), Fixtures.int(2)), (Fixtures.int(3), Fixtures.int(-7)),
            (Fixtures.int(-1), Fixtures.int(1)), (Fixtures.int(-2), Fixtures.bytes(x)),
        ])
        XCTAssertThrowsError(try parse(withoutY)) { XCTAssertEqual($0 as? COSEError, .missingField(-3)) }
    }

    func testRejectsPointNotOnCurve() {
        let off = Data(repeating: 0x01, count: 32)
        XCTAssertThrowsError(try parse(Fixtures.coseKey(x: off, y: off))) {
            XCTAssertEqual($0 as? COSEError, .pointNotOnCurve)
        }
    }

    func testRejectsCoordinateEncodedAsText() throws {
        let (_, y) = Fixtures.p256Point()
        let bad = Fixtures.map([
            (Fixtures.int(1), Fixtures.int(2)), (Fixtures.int(3), Fixtures.int(-7)),
            (Fixtures.int(-1), Fixtures.int(1)), (Fixtures.int(-2), Fixtures.text(String(repeating: "a", count: 32))),
            (Fixtures.int(-3), Fixtures.bytes(y)),
        ])
        XCTAssertThrowsError(try parse(bad)) { XCTAssertEqual($0 as? COSEError, .unexpectedValue(field: -2)) }
    }
}

final class AuthenticatorDataTests: XCTestCase {
    private let credentialID = Data((0..<16).map { UInt8($0) })

    private func registrationAuthData(
        flags: UInt8 = 0x5D, // UP | UV | BE | BS | AT
        extensions: Data? = nil
    ) -> (data: Data, x: Data, y: Data) {
        let (x, y) = Fixtures.p256Point()
        let data = Fixtures.authenticatorData(
            flags: flags, signCount: 0x0102_0304,
            credentialID: credentialID, coseKey: Fixtures.coseKey(x: x, y: y), extensions: extensions
        )
        return (data, x, y)
    }

    func testParsesRegistrationAuthenticatorData() throws {
        let (data, x, y) = registrationAuthData()
        let parsed = try AuthenticatorData(parsing: data)
        XCTAssertEqual(parsed.rpIDHash, Fixtures.rpIDHash)
        XCTAssertEqual(parsed.signCount, 0x0102_0304)
        XCTAssertTrue(parsed.flags.isSuperset(of: [.userPresent, .userVerified, .attestedCredentialData]))
        let credential = try XCTUnwrap(parsed.attestedCredential)
        XCTAssertEqual(credential.credentialID, credentialID)
        XCTAssertEqual(credential.aaguid, Data(repeating: 0, count: 16))
        XCTAssertEqual(credential.publicKey.x, x)
        XCTAssertEqual(credential.publicKey.y, y)
    }

    func testParsesAssertionAuthenticatorDataWithoutCredential() throws {
        let parsed = try AuthenticatorData(parsing: Fixtures.authenticatorData(flags: 0x05, signCount: 7))
        XCTAssertNil(parsed.attestedCredential)
        XCTAssertEqual(parsed.signCount, 7)
    }

    func testSkipsTrailingExtensionData() throws {
        let extensions = Fixtures.map([(Fixtures.text("credProtect"), Fixtures.int(2))])
        let (data, _, _) = registrationAuthData(flags: 0xDD, extensions: extensions) // + ED
        XCTAssertNotNil(try AuthenticatorData(parsing: data).attestedCredential)
    }

    func testRejectsTooShort() {
        for length in [0, 1, 36] {
            XCTAssertThrowsError(try AuthenticatorData(parsing: Data(count: length))) {
                XCTAssertEqual($0 as? AuthenticatorDataError, .tooShort(length))
            }
        }
    }

    func testRejectsTruncationAtEveryBoundaryOfCredentialData() throws {
        let (full, _, _) = registrationAuthData()
        // Cut inside aaguid, inside the length field, inside the ID, and inside the COSE key.
        for cut in [37 + 5, 37 + 17, 37 + 18 + 5, full.count - 1, 37 + 18 + 16] {
            XCTAssertThrowsError(try AuthenticatorData(parsing: full.prefix(cut)), "cut at \(cut)")
        }
    }

    func testRejectsZeroAndOversizedCredentialIDLength() throws {
        var zero = Fixtures.authenticatorData(flags: 0x45)
        zero.append(Data(repeating: 0, count: 16))
        zero.append(contentsOf: [0x00, 0x00])
        XCTAssertThrowsError(try AuthenticatorData(parsing: zero)) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .credentialIDLength(0))
        }
        var big = Fixtures.authenticatorData(flags: 0x45)
        big.append(Data(repeating: 0, count: 16))
        big.append(contentsOf: [0x04, 0x00]) // 1024
        XCTAssertThrowsError(try AuthenticatorData(parsing: big)) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .credentialIDLength(1024))
        }
    }

    func testRejectsTrailingBytes() throws {
        let (data, _, _) = registrationAuthData()
        XCTAssertThrowsError(try AuthenticatorData(parsing: data + Data([0xAA]))) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .trailingBytes(1))
        }
        XCTAssertThrowsError(try AuthenticatorData(parsing: Fixtures.authenticatorData(flags: 0x05) + Data([0]))) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .trailingBytes(1))
        }
    }

    func testSurfacesBadCOSEKey() {
        let off = Data(repeating: 0x01, count: 32)
        let data = Fixtures.authenticatorData(
            flags: 0x45, credentialID: credentialID, coseKey: Fixtures.coseKey(x: off, y: off)
        )
        XCTAssertThrowsError(try AuthenticatorData(parsing: data)) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .cose(.pointNotOnCurve))
        }
    }

    func testSurfacesMalformedCBORInKey() {
        let data = Fixtures.authenticatorData(flags: 0x45, credentialID: credentialID, coseKey: Data([0xa5, 0x01]))
        XCTAssertThrowsError(try AuthenticatorData(parsing: data)) {
            XCTAssertEqual($0 as? AuthenticatorDataError, .cbor(.truncated))
        }
    }
}

final class AttestationObjectTests: XCTestCase {
    private let credentialID = Data((100..<132).map { UInt8($0) })

    private func authData() -> (Data, P256.Signing.PrivateKey) {
        let key = P256.Signing.PrivateKey()
        let (x, y) = Fixtures.p256Point(key)
        let data = Fixtures.authenticatorData(
            flags: 0x5D, credentialID: credentialID, coseKey: Fixtures.coseKey(x: x, y: y)
        )
        return (data, key)
    }

    func testExtractsCredentialIDAndPublicKey() throws {
        let (authData, key) = authData()
        let object = try AttestationObject(parsing: Fixtures.attestationObject(authData: authData))
        XCTAssertEqual(object.format, "none")
        XCTAssertEqual(object.rawAuthenticatorData, authData)
        let credential = try object.registeredCredential()
        XCTAssertEqual(credential.credentialID, credentialID)
        XCTAssertEqual(credential.publicKey.uncompressed65, key.publicKey.x963Representation)
    }

    func testToleratesAnAppleStyleAttestationStatement() throws {
        let (authData, _) = authData()
        let x5c = Fixtures.head(major: 4, length: 2) + Fixtures.bytes(Data(repeating: 1, count: 40)) + Fixtures.bytes(Data(repeating: 2, count: 40))
        let statement = Fixtures.map([(Fixtures.text("x5c"), x5c)])
        let object = try AttestationObject(parsing: Fixtures.attestationObject(format: "apple", attStmt: statement, authData: authData))
        XCTAssertEqual(object.format, "apple")
        XCTAssertNoThrow(try object.registeredCredential())
    }

    func testRegistrationWithoutCredentialIsRejected() throws {
        let object = try AttestationObject(parsing: Fixtures.attestationObject(authData: Fixtures.authenticatorData(flags: 0x05)))
        XCTAssertThrowsError(try object.registeredCredential()) {
            XCTAssertEqual($0 as? AttestationObjectError, .noAttestedCredential)
        }
    }

    func testRejectsMalformedObjects() throws {
        let (authData, _) = authData()
        XCTAssertThrowsError(try AttestationObject(parsing: Data([0x80]))) { XCTAssertEqual($0 as? AttestationObjectError, .notAMap) }
        XCTAssertThrowsError(try AttestationObject(parsing: Data([0xa5]))) { XCTAssertEqual($0 as? AttestationObjectError, .cbor(.truncated)) }

        let noFmt = Fixtures.map([(Fixtures.text("attStmt"), Data([0xa0])), (Fixtures.text("authData"), Fixtures.bytes(authData))])
        XCTAssertThrowsError(try AttestationObject(parsing: noFmt)) { XCTAssertEqual($0 as? AttestationObjectError, .missingField("fmt")) }

        let noAuth = Fixtures.map([(Fixtures.text("fmt"), Fixtures.text("none")), (Fixtures.text("attStmt"), Data([0xa0]))])
        XCTAssertThrowsError(try AttestationObject(parsing: noAuth)) { XCTAssertEqual($0 as? AttestationObjectError, .missingField("authData")) }

        let noStmt = Fixtures.map([(Fixtures.text("fmt"), Fixtures.text("none")), (Fixtures.text("authData"), Fixtures.bytes(authData))])
        XCTAssertThrowsError(try AttestationObject(parsing: noStmt)) { XCTAssertEqual($0 as? AttestationObjectError, .missingField("attStmt")) }

        let authAsText = Fixtures.map([(Fixtures.text("fmt"), Fixtures.text("none")), (Fixtures.text("attStmt"), Data([0xa0])), (Fixtures.text("authData"), Fixtures.text("x"))])
        XCTAssertThrowsError(try AttestationObject(parsing: authAsText)) { XCTAssertEqual($0 as? AttestationObjectError, .wrongType("authData")) }

        let fmtAsInt = Fixtures.map([(Fixtures.text("fmt"), Fixtures.int(1)), (Fixtures.text("attStmt"), Data([0xa0])), (Fixtures.text("authData"), Fixtures.bytes(authData))])
        XCTAssertThrowsError(try AttestationObject(parsing: fmtAsInt)) { XCTAssertEqual($0 as? AttestationObjectError, .wrongType("fmt")) }

        let stmtAsArray = Fixtures.map([(Fixtures.text("fmt"), Fixtures.text("none")), (Fixtures.text("attStmt"), Data([0x80])), (Fixtures.text("authData"), Fixtures.bytes(authData))])
        XCTAssertThrowsError(try AttestationObject(parsing: stmtAsArray)) { XCTAssertEqual($0 as? AttestationObjectError, .wrongType("attStmt")) }
    }

    func testSurfacesBadAuthenticatorData() {
        XCTAssertThrowsError(try AttestationObject(parsing: Fixtures.attestationObject(authData: Data(count: 10)))) {
            XCTAssertEqual($0 as? AttestationObjectError, .authenticatorData(.tooShort(10)))
        }
    }
}
