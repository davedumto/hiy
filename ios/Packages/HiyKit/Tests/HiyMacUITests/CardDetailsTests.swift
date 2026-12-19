import HiyCore
import XCTest
@testable import HiyMacUI

/// A card's details name the other side by Hiy tag. A wallet address is never part of a card.
final class CardDetailsTests: XCTestCase {
    func testACardKeepsTheTagAndNothingThatLooksLikeAnAddress() throws {
        let card = HiyCard(
            id: "a", direction: .sent, counterpart: "Tobi", amount: try USDCAmount(parsing: "25"), reason: "vibes", status: .sent,
            isSample: false, counterpartTag: "tobi", txHash: String(repeating: "a", count: 64))
        XCTAssertEqual(card.counterpartTag, "tobi")
        let mirror = Mirror(reflecting: card).children.compactMap { $0.value as? StellarAddress }
        XCTAssertTrue(mirror.isEmpty, "HiyCard holds no StellarAddress for a view to print")
    }

    func testACardWithoutATagHasNone() throws {
        let card = HiyCard(id: "b", direction: .received, counterpart: "Someone", amount: try USDCAmount(parsing: "1"), reason: "", status: .sent, isSample: false)
        XCTAssertNil(card.counterpartTag)
    }
}
