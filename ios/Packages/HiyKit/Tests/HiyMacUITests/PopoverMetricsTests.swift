import XCTest
@testable import HiyMacUI

final class PopoverMetricsTests: XCTestCase {
    func testAScreenThatDoesNotMeasureItselfGetsTheFullHeight() {
        XCTAssertEqual(PopoverMetrics.height(forContent: nil), 652)
        XCTAssertEqual(PopoverMetrics.height(forContent: 0), 652)
        XCTAssertEqual(PopoverMetrics.height(forContent: -5), 652)
        XCTAssertEqual(PopoverMetrics.height(forContent: .nan), 652)
        XCTAssertEqual(PopoverMetrics.height(forContent: .infinity), 652)
    }

    func testTheHeightIsTheContentPlusTheMargins() {
        XCTAssertEqual(PopoverMetrics.height(forContent: 300), 330, "12 above and 18 below")
        XCTAssertEqual(PopoverMetrics.height(forContent: 300.2), 331, "rounded up, so nothing is cut")
    }

    func testTheFloorIs194AndTheCapIs652() {
        XCTAssertEqual(PopoverMetrics.height(forContent: 10), 194)
        XCTAssertEqual(PopoverMetrics.height(forContent: 164), 194, "exactly the floor")
        XCTAssertEqual(PopoverMetrics.height(forContent: 165), 195)
        XCTAssertEqual(PopoverMetrics.height(forContent: 622), 652, "exactly the cap")
        XCTAssertEqual(PopoverMetrics.height(forContent: 5_000), 652, "a long conversation scrolls")
    }

    func testResizingKeepsTheTopEdgeAndTheWidth() {
        let frame = CGRect(x: 100, y: 200, width: 424, height: 652)
        let smaller = PopoverMetrics.frame(keepingTopOf: frame, height: 300)
        XCTAssertEqual(smaller.maxY, frame.maxY)
        XCTAssertEqual(smaller.minX, frame.minX)
        XCTAssertEqual(smaller.width, 424)
        XCTAssertEqual(smaller.height, 300)
    }

    func testTheCollapsedRectangleIsATenthOfTheSizeUnderTheAnchor() {
        let frame = CGRect(x: 100, y: 200, width: 424, height: 200)
        let small = PopoverMetrics.collapsed(frame, anchorX: 312)
        XCTAssertEqual(small.width, 42.4, accuracy: 0.001)
        XCTAssertEqual(small.height, 20, accuracy: 0.001)
        XCTAssertEqual(small.midX, 312, accuracy: 0.001)
        XCTAssertEqual(small.maxY, frame.maxY, "it hangs from the top edge")
    }

    func testThreadMetricsAskForTheChromePlusTheContent() {
        XCTAssertNil(ThreadMetrics().wantedHeight, "nothing measured yet")
        XCTAssertNil(ThreadMetrics(total: 600, viewport: nil, content: 100).wantedHeight)
        XCTAssertNil(ThreadMetrics(total: 100, viewport: 200, content: 50).wantedHeight, "a viewport taller than the screen is a bad reading")
        XCTAssertEqual(ThreadMetrics(total: 600, viewport: 400, content: 150).wantedHeight, 350, "200 of header and composer plus 150 of messages")
    }
}
