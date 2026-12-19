import HiyCore
import XCTest
@testable import HiyMacUI

final class AmountEntryTests: XCTestCase {
    private func typed(_ keys: [AmountEntry.Key]) -> AmountEntry {
        var entry = AmountEntry()
        keys.forEach { entry.press($0) }
        return entry
    }

    private func keys(_ text: String) -> [AmountEntry.Key] {
        text.map { $0 == "." ? .point : .digit(Int(String($0))!) }
    }

    func testTwelveDollarsMatchesTheDesign() {
        let entry = typed(keys("12"))
        XCTAssertEqual(entry.display, "$12.00")
        XCTAssertEqual(entry.amount?.baseUnits, 120_000_000)
    }

    func testEmptyIsZeroAndHasNoAmount() {
        XCTAssertEqual(AmountEntry().display, "$0.00")
        XCTAssertNil(AmountEntry().amount)
    }

    func testZeroIsNotAnAmount() {
        XCTAssertNil(typed(keys("0")).amount)
        XCTAssertNil(typed(keys("0.00")).amount)
        XCTAssertNil(typed(keys("00000")).amount)
    }

    func testLeadingZerosAreNeverKept() {
        XCTAssertEqual(typed(keys("007")).text, "7")
        XCTAssertEqual(typed(keys("0")).text, "0")
        XCTAssertEqual(typed(keys("05")).text, "5")
    }

    func testPointFirstGivesZeroPoint() {
        XCTAssertEqual(typed([.point]).text, "0.")
        XCTAssertEqual(typed(keys(".5")).display, "$0.50")
        XCTAssertEqual(typed(keys(".05")).amount?.baseUnits, 500_000)
    }

    func testOnlyOnePoint() {
        XCTAssertEqual(typed(keys("1.2.3")).text, "1.23")
    }

    func testAtMostTwoDecimals() {
        XCTAssertEqual(typed(keys("1.234")).text, "1.23")
    }

    func testAtMostSevenWholeDigits() {
        XCTAssertEqual(typed(keys("123456789")).text, "1234567")
    }

    func testTrailingPointStillMakesAWholeAmount() {
        let entry = typed(keys("12."))
        XCTAssertEqual(entry.amount?.baseUnits, 120_000_000)
        XCTAssertEqual(entry.display, "$12.00")
    }

    func testDeleteWalksBackAndOnAnEmptyEntryDoesNothing() {
        var entry = typed(keys("12.5"))
        entry.press(.delete); XCTAssertEqual(entry.text, "12.")
        entry.press(.delete); XCTAssertEqual(entry.text, "12")
        entry.press(.delete); entry.press(.delete); XCTAssertEqual(entry.text, "")
        entry.press(.delete); XCTAssertEqual(entry.text, "")
    }

    func testDeletingBackToZeroClears() {
        var entry = typed(keys("0."))
        entry.press(.delete)
        XCTAssertEqual(entry.text, "", "deleting the point from 0. clears it: a lone zero is the same as nothing")
        XCTAssertEqual(entry.display, "$0.00")
    }

    func testOutOfRangeDigitIsIgnored() {
        XCTAssertEqual(typed([.digit(10), .digit(-1)]).text, "")
    }

    func testDollarsDisplayIsIntegerAndRoundsDown() throws {
        XCTAssertEqual(try USDCAmount(parsing: "12").dollarsDisplay, "$12.00")
        XCTAssertEqual(try USDCAmount(parsing: "0.05").dollarsDisplay, "$0.05")
        XCTAssertEqual(try USDCAmount(parsing: "1234.5").dollarsDisplay, "$1,234.50")
        XCTAssertEqual(try USDCAmount(parsing: "0.0099999").dollarsDisplay, "$0.00")
        XCTAssertEqual(try USDCAmount(parsing: "0.0199999").dollarsDisplay, "$0.01")
        XCTAssertEqual(USDCAmount.zero.dollarsDisplay, "$0.00")
        XCTAssertEqual(try USDCAmount(parsing: "1234567.89").dollarsDisplay, "$1,234,567.89")
        XCTAssertEqual(try USDCAmount(baseUnits: Int64.max).dollarsDisplay, "$922,337,203,685.47")
    }
}
