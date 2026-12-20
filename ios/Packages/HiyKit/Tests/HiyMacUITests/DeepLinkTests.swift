import XCTest
@testable import HiyMacUI

final class DeepLinkTests: XCTestCase {
    private func link(_ text: String) -> DeepLink? { URL(string: text).flatMap(DeepLink.init) }

    func testOpen() {
        XCTAssertEqual(link("hiy://open"), .open)
        XCTAssertEqual(link("HIY://OPEN"), .open, "scheme and action are not case sensitive")
    }

    func testSendAndAskCarryATagAnAmountAndAReason() {
        XCTAssertEqual(link("hiy://send?to=@Ama&amount=12.50&reason=Dinner%20out"), .hiy(tag: "ama", amount: "12.50", reason: "Dinner out"))
        XCTAssertEqual(link("hiy://send?to=ama"), .hiy(tag: "ama", amount: nil, reason: nil), "the @ is optional, amount and reason too")
        XCTAssertEqual(link("hiy://ask?from=%40tobi_1&amount=5"), .ask(tag: "tobi_1", amount: "5", reason: nil))
    }

    func testAnAmountThatTheSheetCannotTakeIsDroppedAndTheLinkStillOpens() {
        for bad in ["0", "0.00", "-5", "5.", ".5", "1.234", "abc", "1e3", "12345678", "1,5", "", " 5", "5 "] {
            let encoded = bad.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? bad
            XCTAssertEqual(link("hiy://send?to=ama&amount=\(encoded)"), .hiy(tag: "ama", amount: nil, reason: nil), "amount \(bad.debugDescription)")
        }
        XCTAssertEqual(link("hiy://send?to=ama&amount=1234567.99"), .hiy(tag: "ama", amount: "1234567.99", reason: nil))
        XCTAssertEqual(link("hiy://send?to=ama&amount=007"), .hiy(tag: "ama", amount: "7", reason: nil), "leading zeros are what the sheet would make of them")
    }

    func testAReasonIsPlainTextTrimmedAndCut() {
        XCTAssertEqual(link("hiy://send?to=ama&reason=%20%20")?.reasonForTest, nil)
        XCTAssertEqual(link("hiy://send?to=ama&reason=a%0Ab%09c")?.reasonForTest, "abc", "control characters are removed")
        let long = String(repeating: "x", count: 500)
        XCTAssertEqual(link("hiy://send?to=ama&reason=\(long)")?.reasonForTest?.count, DeepLink.maximumReasonLength)
    }

    func testWhatIsNotOurLinkIsNil() {
        for text in ["https://hiy.app/send?to=ama", "hiy://", "hiy://pay?to=ama", "hiy://send", "hiy://send?to=a", "hiy://send?to=has%20space",
                     "hiy://send?to=%E2%82%AC%E2%82%AC%E2%82%AC", "hiy://send?to=waytoolongatagnamethatisnotatag", "hiy://ask?to=ama", "hiy://send?from=ama",
                     "hiy://wallet", "mailto:x@y.z"] {
            XCTAssertNil(link(text), text)
        }
    }

    func testTheFirstValueWinsWhenAParameterRepeats() {
        XCTAssertEqual(link("hiy://send?to=ama&to=tobi&amount=1&amount=2"), .hiy(tag: "ama", amount: "1", reason: nil))
    }
}

private extension DeepLink {
    var reasonForTest: String? {
        switch self {
        case .hiy(_, _, let reason), .ask(_, _, let reason): return reason
        case .open: return nil
        }
    }
}
