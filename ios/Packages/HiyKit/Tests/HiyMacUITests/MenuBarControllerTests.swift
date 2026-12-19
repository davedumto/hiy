import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private struct NullBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { .zero }
}

private struct NullSend: SendService {
    func send(intent: TransferIntent, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        throw SendFailure(reason: .other, message: "no")
    }
}

@MainActor
final class MenuBarControllerTests: XCTestCase {
    private func controller() async throws -> (MenuBarController, AppModel) {
        _ = NSApplication.shared
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("mb".utf8))))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .none), registrar: FakePasskeyRegistrar([]), store: FakeDescriptorStore(),
            deriver: FakeAddressDeriver(derived: address), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        let model = AppModel(machine: machine, services: MacServices(
            balance: NullBalance(), makeSendService: { _ in NullSend() }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        return (MenuBarController(model: model), model)
    }

    func testStatusItemHasTheAppIconAndThePopoverTheDesignSize() async throws {
        let (c, _) = try await controller()
        let button = try XCTUnwrap(c.statusItemForTesting.button)
        let image = try XCTUnwrap(button.image)
        XCTAssertEqual(image.size, NSSize(width: 18, height: 18))
        XCTAssertEqual(c.popoverForTesting.contentSize, NSSize(width: 360, height: 652))
        XCTAssertEqual(c.popoverForTesting.behavior, .transient)
    }

    func testExpandOpensA640x752WindowAndCollapseClosesIt() async throws {
        let (c, model) = try await controller()
        XCTAssertNil(c.windowForTesting)
        model.setExpanded(true)
        let window = try XCTUnwrap(c.windowForTesting)
        XCTAssertEqual(window.contentRect(forFrameRect: window.frame).size, NSSize(width: 640, height: 752))
        XCTAssertTrue(window.isVisible)
        XCTAssertFalse(c.popoverForTesting.isShown)
        model.setExpanded(false)
        XCTAssertFalse(window.isVisible)
    }

    func testClosingTheWindowWithItsOwnButtonCollapsesTheModel() async throws {
        let (c, model) = try await controller()
        model.setExpanded(true)
        let window = try XCTUnwrap(c.windowForTesting)
        window.close()
        XCTAssertFalse(model.isExpanded)
        XCTAssertFalse(c.popoverForTesting.isShown, "closing the window does not also open the popover")
    }

    func testTheStatusImageFallbackStillDraws() {
        let image = MenuBarController.statusImage()
        XCTAssertGreaterThan(image.size.width, 0)
    }

    func testPopoverOpensQuicklyOnceBuilt() async throws {
        let (c, _) = try await controller()
        _ = c.popoverForTesting.contentViewController?.view
        let start = ContinuousClock.now
        for _ in 0..<5 { _ = c.popoverForTesting.contentViewController?.view.fittingSize }
        XCTAssertLessThan(ContinuousClock.now - start, .milliseconds(250))
    }
}
