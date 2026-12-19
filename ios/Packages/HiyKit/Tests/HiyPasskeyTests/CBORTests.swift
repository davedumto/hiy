import XCTest
@testable import HiyPasskey
import HiyCore

final class CBORTests: XCTestCase {
    private func decode(_ hex: String) throws -> CBORValue {
        try CBORDecoder.decode(try Data(hexString: hex))
    }

    // MARK: RFC 8949 Appendix A vectors

    func testUnsignedIntegers() throws {
        XCTAssertEqual(try decode("00"), .unsigned(0))
        XCTAssertEqual(try decode("17"), .unsigned(23))
        XCTAssertEqual(try decode("1818"), .unsigned(24))
        XCTAssertEqual(try decode("1903e8"), .unsigned(1000))
        XCTAssertEqual(try decode("1a000f4240"), .unsigned(1_000_000))
        XCTAssertEqual(try decode("1bffffffffffffffff"), .unsigned(UInt64.max))
    }

    func testNegativeIntegers() throws {
        XCTAssertEqual(try decode("20"), .negative(-1))
        XCTAssertEqual(try decode("26"), .negative(-7)) // COSE alg ES256
        XCTAssertEqual(try decode("29"), .negative(-10))
        XCTAssertEqual(try decode("3903e7"), .negative(-1000))
        XCTAssertEqual(try decode("3b7fffffffffffffff"), .negative(Int64.min))
    }

    func testStrings() throws {
        XCTAssertEqual(try decode("40"), .bytes(Data()))
        XCTAssertEqual(try decode("4401020304"), .bytes(Data([1, 2, 3, 4])))
        XCTAssertEqual(try decode("60"), .text(""))
        XCTAssertEqual(try decode("6161"), .text("a"))
        XCTAssertEqual(try decode("6449455446"), .text("IETF"))
        XCTAssertEqual(try decode("62c3bc"), .text("\u{00fc}"))
    }

    func testArraysAndMaps() throws {
        XCTAssertEqual(try decode("80"), .array([]))
        XCTAssertEqual(try decode("83010203"), .array([.unsigned(1), .unsigned(2), .unsigned(3)]))
        XCTAssertEqual(try decode("a0"), .map([]))
        XCTAssertEqual(
            try decode("a201020304"),
            .map([CBORPair(key: .unsigned(1), value: .unsigned(2)), CBORPair(key: .unsigned(3), value: .unsigned(4))])
        )
        XCTAssertEqual(
            try decode("a26161016162820203"),
            .map([
                CBORPair(key: .text("a"), value: .unsigned(1)),
                CBORPair(key: .text("b"), value: .array([.unsigned(2), .unsigned(3)])),
            ])
        )
    }

    func testSimpleValues() throws {
        XCTAssertEqual(try decode("f4"), .bool(false))
        XCTAssertEqual(try decode("f5"), .bool(true))
        XCTAssertEqual(try decode("f6"), .null)
        XCTAssertEqual(try decode("f7"), .undefined)
    }

    func testTagIsSkippedAndContentReturned() throws {
        XCTAssertEqual(try decode("c11a514b67b0"), .unsigned(1_363_896_240))
    }

    // MARK: decodeFirst

    func testDecodeFirstReportsConsumedBytes() throws {
        let (value, consumed) = try CBORDecoder.decodeFirst(try Data(hexString: "1903e8ffff"))
        XCTAssertEqual(value, .unsigned(1000))
        XCTAssertEqual(consumed, 3)
    }

    func testDecodeRejectsTrailingBytes() {
        XCTAssertThrowsError(try decode("0001")) {
            XCTAssertEqual($0 as? CBORError, .trailingBytes(1))
        }
    }

    // MARK: Malformed and hostile input

    func testEmptyInputIsTruncated() {
        XCTAssertThrowsError(try CBORDecoder.decode(Data())) { XCTAssertEqual($0 as? CBORError, .truncated) }
    }

    func testTruncatedItems() {
        for hex in ["18", "19", "1a0000", "44010203", "6261", "830102", "a101", "a1"] {
            XCTAssertThrowsError(try decode(hex), hex) { XCTAssertEqual($0 as? CBORError, .truncated, hex) }
        }
    }

    func testHugeDeclaredLengthsDoNotAllocateOrCrash() {
        // 2^64-1 bytes / items declared with almost no input behind them.
        for hex in ["5bffffffffffffffff", "7bffffffffffffffff", "9bffffffffffffffff", "bbffffffffffffffff", "5a7fffffff"] {
            XCTAssertThrowsError(try decode(hex), hex) { XCTAssertEqual($0 as? CBORError, .truncated, hex) }
        }
    }

    func testIndefiniteLengthsAreRejected() {
        for hex in ["5f", "7f", "9f", "bf", "ff"] {
            XCTAssertThrowsError(try decode(hex), hex) {
                guard case .unsupported? = $0 as? CBORError else { return XCTFail("\(hex): \($0)") }
            }
        }
    }

    func testFloatsAndOtherSimpleValuesAreRejected() {
        for hex in ["f93c00", "fa47c35000", "fb3ff199999999999a", "f0", "f820"] {
            XCTAssertThrowsError(try decode(hex), hex) {
                guard case .unsupported? = $0 as? CBORError else { return XCTFail("\(hex): \($0)") }
            }
        }
    }

    func testReservedAdditionalInformationIsRejected() {
        XCTAssertThrowsError(try decode("1c")) {
            guard case .unsupported? = $0 as? CBORError else { return XCTFail("\($0)") }
        }
    }

    func testIntegerBelowInt64MinIsRejected() {
        XCTAssertThrowsError(try decode("3bffffffffffffffff")) {
            XCTAssertEqual($0 as? CBORError, .integerOutOfRange)
        }
    }

    func testInvalidUTF8IsRejected() {
        XCTAssertThrowsError(try decode("62c328")) { XCTAssertEqual($0 as? CBORError, .invalidUTF8) }
    }

    func testDeepNestingIsRejectedBeforeExhaustingTheStack() {
        let hex = String(repeating: "81", count: 5_000) + "00"
        XCTAssertThrowsError(try decode(hex)) { XCTAssertEqual($0 as? CBORError, .nestingTooDeep) }
    }

    func testNestingAtTheLimitIsAccepted() throws {
        let hex = String(repeating: "81", count: CBORDecoder.maxDepth) + "00"
        XCTAssertNoThrow(try decode(hex))
    }

    // MARK: Map lookup helpers

    func testMapLookups() throws {
        let map = try decode("a3010203260a63666f6f")
        XCTAssertEqual(map.mapValue(forIntegerKey: 1), .unsigned(2))
        XCTAssertEqual(map.mapValue(forIntegerKey: 3), .negative(-7))
        XCTAssertEqual(map.mapValue(forIntegerKey: -9), nil)
        XCTAssertEqual(CBORValue.unsigned(1).mapValue(forIntegerKey: 1), nil)
        XCTAssertEqual(CBORValue.negative(-7).integerValue, -7)
        XCTAssertNil(CBORValue.unsigned(UInt64.max).integerValue)
    }
}
