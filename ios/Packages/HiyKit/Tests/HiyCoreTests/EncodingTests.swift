import XCTest
@testable import HiyCore

final class EncodingTests: XCTestCase {
    func testHexRoundTrip() throws {
        let data = Data([0x00, 0x0f, 0xa5, 0xff])
        XCTAssertEqual(data.hexString, "000fa5ff")
        XCTAssertEqual(try Data(hexString: "000FA5ff"), data)
        XCTAssertEqual(try Data(hexString: ""), Data())
    }

    func testHexRejectsBadInput() {
        XCTAssertThrowsError(try Data(hexString: "abc")) { XCTAssertEqual($0 as? HexError, .oddLength) }
        XCTAssertThrowsError(try Data(hexString: "zz")) { XCTAssertEqual($0 as? HexError, .invalidCharacter) }
    }

    func testBase64URLKnownVectors() throws {
        // RFC 4648 section 10, URL-safe alphabet, no padding.
        XCTAssertEqual(Base64URL.encode(Data()), "")
        XCTAssertEqual(Base64URL.encode(Data("f".utf8)), "Zg")
        XCTAssertEqual(Base64URL.encode(Data("fo".utf8)), "Zm8")
        XCTAssertEqual(Base64URL.encode(Data("foo".utf8)), "Zm9v")
        XCTAssertEqual(Base64URL.encode(Data([0xfb, 0xff, 0xfe])), "-__-")
        XCTAssertEqual(try Base64URL.decode("-__-"), Data([0xfb, 0xff, 0xfe]))
    }

    func testBase64URLRoundTripsEveryLengthUpTo40() throws {
        for length in 0...40 {
            let data = Data((0..<length).map { UInt8(truncatingIfNeeded: $0 &* 37 &+ 11) })
            XCTAssertEqual(try Base64URL.decode(Base64URL.encode(data)), data, "length \(length)")
        }
    }

    func testBase64URLRejectsBadInput() {
        for (text, error) in [
            ("Zg==", Base64URLError.invalidCharacter),   // padding
            ("a+b/", .invalidCharacter),                 // standard alphabet
            ("Zm 9v", .invalidCharacter),                // whitespace
            ("Z", .invalidLength),                       // 1 mod 4
            ("Zh", .nonCanonical),                       // trailing bits set
        ] {
            XCTAssertThrowsError(try Base64URL.decode(text), text) { XCTAssertEqual($0 as? Base64URLError, error, text) }
        }
    }

    func testChallengeEncodingIs43CharactersForA32ByteDigest() {
        XCTAssertEqual(Base64URL.encode(Data(count: 32)).count, 43)
    }
}
