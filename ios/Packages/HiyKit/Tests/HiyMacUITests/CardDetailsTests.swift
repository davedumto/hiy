import HiyCore
import HiyStellar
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

    /// Touch ID is asked for while a hiy is being sent, and its sheet takes the keyboard from the dropdown.
    @MainActor
    func testTheDropdownStaysOpenOnlyWhileAHiyIsBeingSent() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.value("100")]))
        XCTAssertFalse(model.keepsPanelOpen, "nothing is being sent")
        let tobi = try StellarAddress(kind: .contract, payload: Data(repeating: 7, count: 32))
        XCTAssertTrue(model.beginHiy(to: Person(id: "t", name: "Tobi", tintKey: "Tobi", address: tobi, isOnHiy: true)))
        let flow = try XCTUnwrap(model.send)
        flow.entry.press(.digit(5)); flow.amountNext()
        flow.reason = "lunch"; flow.reasonNext()
        XCTAssertFalse(model.keepsPanelOpen, "reviewing is not sending")
        flow.confirm()
        XCTAssertTrue(model.keepsPanelOpen, "Touch ID is on screen")
        await flow.waitUntilSettled()
        XCTAssertFalse(model.keepsPanelOpen, "done: a click outside closes it again")
    }
}
