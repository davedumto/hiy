import XCTest
@testable import HiyCore

final class StellarAddressTests: XCTestCase {
    // Real testnet addresses used throughout the project (docs/vectors/auth-digest.json).
    static let account = "GBSRQIQ7UVUVWR7PGU5MRROQJBI3HPGJZZE5QFDNRASRWTLCCMJFZZHH"
    static let contract = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR"

    func testParsesAccountAndContract() throws {
        let g = try StellarAddress(Self.account)
        XCTAssertEqual(g.kind, .account)
        XCTAssertEqual(g.payload.count, 32)
        let c = try StellarAddress(Self.contract)
        XCTAssertEqual(c.kind, .contract)
        XCTAssertEqual(c.payload.count, 32)
    }

    func testRoundTripsThroughPayload() throws {
        for text in [Self.account, Self.contract, NetworkConfig.circleTestnetUSDCContract, NetworkConfig.circleTestnetUSDCIssuer] {
            let address = try StellarAddress(text)
            XCTAssertEqual(address.string, text)
            XCTAssertEqual(try StellarAddress(kind: address.kind, payload: address.payload), address)
        }
    }

    func testZeroPayloadMatchesTheJavaScriptSDK() throws {
        // Reference values from @stellar/stellar-sdk (StrKey.encodeEd25519PublicKey / encodeContract
        // of 32 zero bytes), generated independently of this implementation.
        let zeroAccount = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
        let zeroContract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4"
        XCTAssertEqual(try StellarAddress(kind: .account, payload: Data(count: 32)).string, zeroAccount)
        XCTAssertEqual(try StellarAddress(kind: .contract, payload: Data(count: 32)).string, zeroContract)
        XCTAssertEqual(try StellarAddress(zeroAccount).payload, Data(count: 32))
        XCTAssertEqual(try StellarAddress(zeroContract).payload, Data(count: 32))
    }

    func testCRC16XModemCheckValue() {
        // The standard CRC-16/XMODEM check value for "123456789".
        XCTAssertEqual(StrKey.crc16(Array("123456789".utf8)), 0x31C3)
    }

    func testExpectedKindIsEnforced() throws {
        XCTAssertNoThrow(try StellarAddress(Self.contract, expecting: .contract))
        XCTAssertThrowsError(try StellarAddress(Self.contract, expecting: .account)) {
            XCTAssertEqual($0 as? StellarAddressError, .wrongKind(expected: .account, actual: .contract))
        }
        XCTAssertThrowsError(try StellarAddress(Self.account, expecting: .contract)) {
            XCTAssertEqual($0 as? StellarAddressError, .wrongKind(expected: .contract, actual: .account))
        }
    }

    func testRejectsEmptyAndWrongLength() {
        XCTAssertThrowsError(try StellarAddress("")) { XCTAssertEqual($0 as? StellarAddressError, .empty) }
        XCTAssertThrowsError(try StellarAddress(String(Self.account.dropLast()))) {
            XCTAssertEqual($0 as? StellarAddressError, .wrongLength(55))
        }
        XCTAssertThrowsError(try StellarAddress(Self.account + "A")) {
            XCTAssertEqual($0 as? StellarAddressError, .wrongLength(57))
        }
    }

    func testRejectsWhitespaceLowercaseAndForeignCharacters() {
        let body = String(Self.account.dropLast())
        let bad: [String] = [
            " " + body,                  // leading space, still 56 characters
            body + " ",
            Self.account.lowercased(),   // base32 here is upper case only
            body + "1",                  // 1 is not in the base32 alphabet
            body + "=",
            body + "é",                  // two UTF-8 bytes, so 57 bytes long
        ]
        for text in bad {
            XCTAssertThrowsError(try StellarAddress(text), text) { error in
                let error = error as? StellarAddressError
                XCTAssertTrue(error == .invalidCharacter || error == .wrongLength(57), "\(String(describing: error))")
            }
        }
    }

    func testRejectsAnySingleCharacterChange() throws {
        // A single wrong character always breaks the CRC. Try every position.
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        let original = Array(Self.account)
        for index in original.indices {
            let replacement = alphabet.first { $0 != original[index] }!
            var mutated = original
            mutated[index] = replacement
            XCTAssertThrowsError(try StellarAddress(String(mutated)), "position \(index)") { error in
                // Position 0 changes the version byte as well; either way it must not parse.
                XCTAssertNotNil(error as? StellarAddressError)
            }
        }
    }

    func testRejectsSwappedChecksum() {
        // Valid contract strkey text with the account's checksum characters.
        let franken = String(Self.contract.dropLast(4)) + String(Self.account.suffix(4))
        XCTAssertThrowsError(try StellarAddress(franken)) { XCTAssertEqual($0 as? StellarAddressError, .invalidChecksum) }
    }

    func testSecretSeedIsRejectedWithoutEchoingIt() throws {
        // A well-formed S... seed (all zero bytes, version 18 << 3). Nothing sensitive: it is the zero key.
        let seed = StrKey.encode(version: StrKey.secretSeedVersion, payload: Data(count: 32))
        XCTAssertTrue(seed.hasPrefix("S"))
        XCTAssertThrowsError(try StellarAddress(seed)) { error in
            XCTAssertEqual(error as? StellarAddressError, .secretSeed)
            XCTAssertFalse(String(describing: error).contains(seed), "the error must not contain the seed text")
            XCTAssertFalse("\(error)".contains(seed))
        }
    }

    func testMuxedAndOtherVersionsAreUnsupported() {
        // M addresses are 69 characters and fail on length. A 56-character strkey with another valid
        // version byte (pre-auth tx, T = 19 << 3) fails on version.
        let preAuth = StrKey.encode(version: 19 << 3, payload: Data(count: 32))
        XCTAssertThrowsError(try StellarAddress(preAuth)) {
            XCTAssertEqual($0 as? StellarAddressError, .unsupportedVersion(19 << 3))
        }
        let muxed = String(repeating: "M", count: 69)
        XCTAssertThrowsError(try StellarAddress(muxed)) { XCTAssertEqual($0 as? StellarAddressError, .wrongLength(69)) }
    }

    func testPayloadMustBe32Bytes() {
        XCTAssertThrowsError(try StellarAddress(kind: .account, payload: Data(count: 31))) {
            XCTAssertEqual($0 as? StellarAddressError, .payloadLength(31))
        }
    }

    func testCodableUsesTheStringFormAndValidatesOnDecode() throws {
        let address = try StellarAddress(Self.contract)
        let encoded = try JSONEncoder().encode([address])
        XCTAssertEqual(String(decoding: encoded, as: UTF8.self), "[\"\(Self.contract)\"]")
        XCTAssertEqual(try JSONDecoder().decode([StellarAddress].self, from: encoded), [address])
        XCTAssertThrowsError(try JSONDecoder().decode([StellarAddress].self, from: Data("[\"GNOPE\"]".utf8)))
    }
}
