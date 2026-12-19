import XCTest
@testable import HiyCore

final class USDCAmountTests: XCTestCase {
    private func amount(_ text: String) throws -> Int64 { try USDCAmount(parsing: text).baseUnits }

    func testParsesWholeAndFractional() throws {
        XCTAssertEqual(try amount("0"), 0)
        XCTAssertEqual(try amount("1"), 10_000_000)
        XCTAssertEqual(try amount("25"), 250_000_000)
        XCTAssertEqual(try amount("2.5"), 25_000_000)
        XCTAssertEqual(try amount("0.0000001"), 1)
        XCTAssertEqual(try amount("0.1"), 1_000_000)
        XCTAssertEqual(try amount("10.0000000"), 100_000_000)
        XCTAssertEqual(try amount("12.3456789"), 123_456_789)
        XCTAssertEqual(try amount("007"), 70_000_000, "leading zeros are accepted, as in the relay's parseUnits")
    }

    func testInt64Boundary() throws {
        // Int64.max base units = 922337203685.4775807 USDC.
        XCTAssertEqual(try amount("922337203685.4775807"), Int64.max)
        XCTAssertThrowsError(try amount("922337203685.4775808")) { XCTAssertEqual($0 as? USDCAmountError, .overflow) }
        XCTAssertThrowsError(try amount("922337203686")) { XCTAssertEqual($0 as? USDCAmountError, .overflow) }
        XCTAssertThrowsError(try amount("99999999999999999999999999")) { XCTAssertEqual($0 as? USDCAmountError, .overflow) }
    }

    func testRejectsEmptyAndMalformed() {
        XCTAssertThrowsError(try amount("")) { XCTAssertEqual($0 as? USDCAmountError, .empty) }
        for bad in [".", ".5", "5.", "1.2.3", ".."] {
            XCTAssertThrowsError(try amount(bad), bad) { XCTAssertEqual($0 as? USDCAmountError, .malformed, bad) }
        }
    }

    func testRejectsEightDecimals() {
        XCTAssertThrowsError(try amount("1.00000001")) { XCTAssertEqual($0 as? USDCAmountError, .tooManyDecimals) }
        XCTAssertThrowsError(try amount("0.12345678")) { XCTAssertEqual($0 as? USDCAmountError, .tooManyDecimals) }
    }

    func testRejectsEverythingThatIsNotAPlainDecimal() {
        let bad = ["-1", "+1", " 1", "1 ", "1,5", "1_000", "1e3", "1E3", "0x10", "NaN", "inf", "١٢٣", "１２", "1\n", "$1", "1.5 USDC"]
        for text in bad {
            XCTAssertThrowsError(try amount(text), text) { XCTAssertEqual($0 as? USDCAmountError, .invalidCharacter, text) }
        }
    }

    func testNegativeBaseUnitsAreRejected() {
        XCTAssertThrowsError(try USDCAmount(baseUnits: -1)) { XCTAssertEqual($0 as? USDCAmountError, .negative) }
        XCTAssertThrowsError(try USDCAmount(baseUnits: Int64.min)) { XCTAssertEqual($0 as? USDCAmountError, .negative) }
        XCTAssertEqual(try USDCAmount(baseUnits: 0), .zero)
    }

    func testCanonicalFormatMatchesTheRelay() throws {
        XCTAssertEqual(try USDCAmount(baseUnits: 100_000_000).description, "10.0000000")
        XCTAssertEqual(try USDCAmount(baseUnits: 1).description, "0.0000001")
        XCTAssertEqual(try USDCAmount(baseUnits: 25_000_000).description, "2.5000000")
        XCTAssertEqual(USDCAmount.zero.description, "0.0000000")
        XCTAssertEqual(try USDCAmount(baseUnits: Int64.max).description, "922337203685.4775807")
    }

    func testDisplayFormatTrimsTrailingZerosDownToTheMinimum() throws {
        let amount = try USDCAmount(baseUnits: 25_000_000)
        XCTAssertEqual(amount.formatted(), "2.50")
        XCTAssertEqual(amount.formatted(minimumFractionDigits: 0), "2.5")
        XCTAssertEqual(amount.formatted(minimumFractionDigits: 7), "2.5000000")
        XCTAssertEqual(try USDCAmount(baseUnits: 20_000_000).formatted(minimumFractionDigits: 0), "2")
        XCTAssertEqual(try USDCAmount(baseUnits: 1).formatted(), "0.0000001")
        XCTAssertEqual(USDCAmount.zero.formatted(), "0.00")
        // Out-of-range minimums are clamped, not a crash.
        XCTAssertEqual(amount.formatted(minimumFractionDigits: -3), "2.5")
        XCTAssertEqual(amount.formatted(minimumFractionDigits: 99), "2.5000000")
    }

    func testParseThenFormatRoundTripsEveryScale() throws {
        for baseUnits: Int64 in [0, 1, 9, 10, 99, 100, 12_345, 9_999_999, 10_000_000, 10_000_001, 123_456_789_012, Int64.max] {
            let original = try USDCAmount(baseUnits: baseUnits)
            XCTAssertEqual(try USDCAmount(parsing: original.description), original, "\(baseUnits)")
            XCTAssertEqual(try USDCAmount(parsing: original.formatted(minimumFractionDigits: 0)), original, "\(baseUnits)")
        }
    }

    func testWireStringIsAPlainBaseUnitInteger() throws {
        let amount = try USDCAmount(baseUnits: 25_000_000)
        XCTAssertEqual(amount.baseUnitsString, "25000000")
        XCTAssertEqual(try USDCAmount(baseUnitsString: "25000000"), amount)
        XCTAssertEqual(try USDCAmount(baseUnitsString: "0"), .zero)
        XCTAssertEqual(try USDCAmount(baseUnitsString: "9223372036854775807").baseUnits, Int64.max)
        XCTAssertThrowsError(try USDCAmount(baseUnitsString: "9223372036854775808")) { XCTAssertEqual($0 as? USDCAmountError, .overflow) }
        XCTAssertThrowsError(try USDCAmount(baseUnitsString: "")) { XCTAssertEqual($0 as? USDCAmountError, .empty) }
        XCTAssertThrowsError(try USDCAmount(baseUnitsString: "007")) { XCTAssertEqual($0 as? USDCAmountError, .malformed) }
        for bad in ["-1", "+1", "1.5", "1e3", " 1", "0x1"] {
            XCTAssertThrowsError(try USDCAmount(baseUnitsString: bad), bad) { XCTAssertEqual($0 as? USDCAmountError, .invalidCharacter, bad) }
        }
    }

    func testCodableUsesTheWireString() throws {
        let amount = try USDCAmount(baseUnits: 25_000_000)
        let data = try JSONEncoder().encode(["amount": amount])
        XCTAssertEqual(String(decoding: data, as: UTF8.self), "{\"amount\":\"25000000\"}")
        XCTAssertEqual(try JSONDecoder().decode([String: USDCAmount].self, from: data)["amount"], amount)
        // A JSON number is not accepted: it could be a float on the way in.
        XCTAssertThrowsError(try JSONDecoder().decode([String: USDCAmount].self, from: Data("{\"amount\":25000000}".utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode([String: USDCAmount].self, from: Data("{\"amount\":\"-5\"}".utf8)))
    }

    func testOrdering() throws {
        XCTAssertLessThan(try USDCAmount(baseUnits: 1), try USDCAmount(baseUnits: 2))
        XCTAssertEqual(try USDCAmount(baseUnits: 5), try USDCAmount(parsing: "0.0000005"))
    }
}
