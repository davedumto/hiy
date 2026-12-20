import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import SwiftUI
import XCTest
@testable import HiyMacUI

private struct NullBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { .zero }
}

private struct NullSend: SendService {
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        throw SendFailure(reason: .other, message: "no")
    }
}

private final class CountingChime: Chime, @unchecked Sendable {
    private(set) var plays = 0
    @MainActor func play() { plays += 1 }
}

private final class RecordingNotifier: ArrivalNotifier, @unchecked Sendable {
    private(set) var asked = 0
    private(set) var posted: [(title: String, body: String)] = []
    @MainActor func requestPermissionIfNeeded() async { asked += 1 }
    @MainActor func notify(_ arrival: Arrival) async { posted.append((arrival.title, arrival.body)) }
}

@MainActor
final class MenuBarControllerTests: XCTestCase {
    /// Keeps the controllers made by a test alive until it ends.
    private var keep: [MenuBarController] = []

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

    func testStatusItemHasTheAppIconAndThePopoverTheReferenceWidth() async throws {
        let (c, _) = try await controller()
        let button = try XCTUnwrap(c.statusItemForTesting.button)
        let image = try XCTUnwrap(button.image)
        XCTAssertEqual(image.size, NSSize(width: MenuBarController.statusImageSide, height: MenuBarController.statusImageSide))
        let panel = c.panelForTesting
        XCTAssertEqual(panel.contentRect(forFrameRect: panel.frame).size, NSSize(width: 424, height: 652))
        XCTAssertTrue(panel.styleMask.contains(.borderless))
        XCTAssertFalse(panel.isOpaque, "the panel is see-through so the glass shows what is behind")
        XCTAssertEqual(panel.backgroundColor, .clear)
        XCTAssertTrue(Glass.isGlass(panel.contentView), "the panel's content sits on glass")
        if #available(macOS 26.0, *), let glass = panel.contentView as? NSGlassEffectView {
            XCTAssertNotNil(glass.tintColor, "the glass carries the tint, so it reaches the edge band")
        }
        XCTAssertTrue(panel.canBecomeKey, "a text field in it needs the keyboard")
    }

    func testPanelClosesOnEscapeAndOnLosingFocus() async throws {
        let (c, _) = try await controller()
        c.showPopover()
        XCTAssertTrue(c.isPanelShown)
        c.panelForTesting.cancelOperation(nil)
        XCTAssertFalse(c.isPanelShown, "Escape closes it")
        try await waitUntilGone(c)
        c.showPopover()
        NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: c.panelForTesting)
        XCTAssertFalse(c.isPanelShown, "losing focus closes it, as a transient popover does")
    }

    /// The panel shrinks away over a fraction of a second; wait for that to end.
    private func waitUntilGone(_ c: MenuBarController) async throws {
        for _ in 0..<50 where c.panelForTesting.isVisible { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(c.panelForTesting.isVisible, "the closing animation ended and the panel is off screen")
    }

    func testClosingShrinksThenHidesAndRestoresTheFullFrame() async throws {
        let (c, _) = try await controller()
        c.showPopover()
        try await Task.sleep(for: .milliseconds(400))
        let full = c.panelForTesting.frame
        XCTAssertEqual(full.width, 424)
        XCTAssertEqual(c.panelForTesting.alphaValue, 1, accuracy: 0.01, "fully open after the animation")
        c.togglePopover()
        XCTAssertFalse(c.isPanelShown, "closing counts as closed straight away")
        c.togglePopover()
        XCTAssertFalse(c.isPanelShown, "a click while it is closing does not reopen it")
        try await waitUntilGone(c)
        XCTAssertEqual(c.panelForTesting.frame, full, "the next open starts from the full frame")
        XCTAssertEqual(c.panelForTesting.alphaValue, 1)
    }

    func testThePanelFollowsTheHeightTheScreenAsksForAndKeepsItsTopEdge() async throws {
        let (c, model) = try await controller()
        c.showPopover()
        try await Task.sleep(for: .milliseconds(400))
        let top = c.panelForTesting.frame.maxY
        model.popoverWantsContentHeight(300)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(c.panelForTesting.frame.height, 330, accuracy: 0.5)
        XCTAssertEqual(c.panelForTesting.frame.maxY, top, accuracy: 0.5, "it shrinks upwards, under the menu bar item")
        model.popoverWantsContentHeight(nil)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(c.panelForTesting.frame.height, 652, accuracy: 0.5)
        XCTAssertEqual(c.panelForTesting.frame.maxY, top, accuracy: 0.5)
    }

    func testAResizeWhileHiddenSetsTheNextOpenSize() async throws {
        let (c, model) = try await controller()
        try await Task.sleep(for: .milliseconds(200))  // the hosted screen reports once, as it first lays out
        model.popoverWantsContentHeight(200)
        XCTAssertEqual(c.panelForTesting.frame.height, 230, accuracy: 0.5)
        XCTAssertEqual(model.popoverHeight, 230)
    }

    @MainActor
    func testTheModelReportsOnlyRealHeightChanges() async throws {
        let (_, model) = try await controller()
        try await Task.sleep(for: .milliseconds(200))
        var heights: [CGFloat] = []
        model.onPopoverHeightChanged = { heights.append($0) }
        XCTAssertEqual(model.popoverHeight, 652)
        model.popoverWantsContentHeight(nil)
        XCTAssertTrue(heights.isEmpty, "already at full height")
        model.popoverWantsContentHeight(300)
        model.popoverWantsContentHeight(300)
        XCTAssertEqual(heights, [330], "the same height twice is one resize")
        model.popoverWantsContentHeight(nil)
        XCTAssertEqual(heights, [330, 652], "a screen that does not measure itself takes the full height back")
    }

    func testTheClickThatCausedFocusLossDoesNotReopenThePanel() async throws {
        let (c, _) = try await controller()
        c.showPopover()
        NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: c.panelForTesting)
        c.togglePopover()
        XCTAssertFalse(c.isPanelShown, "the status item click that took focus away is not a reopen")
        try await Task.sleep(for: .milliseconds(300))
        c.togglePopover()
        XCTAssertTrue(c.isPanelShown, "a later click opens it")
        c.togglePopover()
        XCTAssertFalse(c.isPanelShown, "and the next one closes it")
    }

    func testPanelSitsUnderTheStatusItemAndStaysOnScreen() {
        let screen = NSScreen.main
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let size = PopoverRootView.size
        let middle = NSRect(x: visible.midX, y: visible.maxY, width: 24, height: 24)
        let origin = MenuBarController.panelOrigin(size: size, anchor: middle, screen: screen)
        XCTAssertEqual(origin.x + size.width / 2, middle.midX, accuracy: 0.5, "centred under the item")
        XCTAssertEqual(origin.y + size.height, middle.minY - 6, accuracy: 0.5, "6 pt below it")
        for unusable in [nil, NSRect.zero] {
            let fallback = MenuBarController.panelOrigin(size: size, anchor: unusable, screen: screen)
            XCTAssertEqual(fallback.y + size.height, visible.maxY - 6, accuracy: 0.5, "an unlaid-out status item still puts the panel under the menu bar")
            XCTAssertGreaterThan(fallback.x, visible.midX, "at the top right")
        }
        let farRight = MenuBarController.panelOrigin(size: size, anchor: NSRect(x: visible.maxX - 4, y: visible.maxY, width: 24, height: 24), screen: screen)
        XCTAssertEqual(farRight.x + size.width, visible.maxX - 8, accuracy: 0.5, "kept 8 pt inside the right edge")
        let farLeft = MenuBarController.panelOrigin(size: size, anchor: NSRect(x: visible.minX, y: visible.maxY, width: 24, height: 24), screen: screen)
        XCTAssertEqual(farLeft.x, visible.minX + 8, accuracy: 0.5, "kept 8 pt inside the left edge")
    }

    func testExpandOpensA860x752WindowAndCollapseClosesIt() async throws {
        let (c, model) = try await controller()
        XCTAssertNil(c.windowForTesting)
        model.setExpanded(true)
        let window = try XCTUnwrap(c.windowForTesting)
        XCTAssertEqual(window.contentRect(forFrameRect: window.frame).size, NSSize(width: 860, height: 752))
        XCTAssertTrue(window.isVisible)
        XCTAssertFalse(c.isPanelShown)
        XCTAssertFalse(window.isOpaque, "the window is see-through glass")
        XCTAssertTrue(Glass.isGlass(window.contentView))
        model.setExpanded(false)
        XCTAssertFalse(window.isVisible)
    }

    func testClosingTheWindowWithItsOwnButtonCollapsesTheModel() async throws {
        let (c, model) = try await controller()
        model.setExpanded(true)
        let window = try XCTUnwrap(c.windowForTesting)
        window.close()
        XCTAssertFalse(model.isExpanded)
        XCTAssertFalse(c.isPanelShown, "closing the window does not also open the popover")
    }

    func testAnArrivalSoundsTheChimeAndPostsTheNotificationAfterAskingPermission() async throws {
        _ = NSApplication.shared
        let (model, chime, notifier) = try await arrivalRig()
        model.onArrival?(Arrival(kind: .hiy, name: "Kemi", amount: "$12.00", reason: "lunch"))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(chime.plays, 1)
        XCTAssertEqual(notifier.asked, 1)
        XCTAssertEqual(notifier.posted.map(\.title), ["Kemi hiy'd you $12.00"])
        XCTAssertEqual(notifier.posted.map(\.body), ["lunch"])
        model.onArrival?(Arrival(kind: .ask, name: "Kemi", amount: "$8.00", reason: ""))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(notifier.posted.map(\.title).last, "Kemi asked you for $8.00")
        XCTAssertEqual(notifier.posted.map(\.body).last, "Open Hiy to see it.", "no reason: a short line")
        XCTAssertEqual(chime.plays, 2)
    }

    func testPermissionIsAskedForAfterTheFirstHiyIsSentNotAtLaunch() async throws {
        _ = NSApplication.shared
        let (model, _, notifier) = try await arrivalRig()
        XCTAssertEqual(notifier.asked, 0, "not at launch")
        model.onHiySent?()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(notifier.asked, 1)
    }

    private func arrivalRig() async throws -> (AppModel, CountingChime, RecordingNotifier) {
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("mb".utf8))))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .none), registrar: FakePasskeyRegistrar([]), store: FakeDescriptorStore(),
            deriver: FakeAddressDeriver(derived: address), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        let model = AppModel(machine: machine, services: MacServices(
            balance: NullBalance(), makeSendService: { _ in NullSend() }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        let chime = CountingChime(), notifier = RecordingNotifier()
        keep.append(MenuBarController(model: model, receiveChime: chime, notifier: notifier))
        return (model, chime, notifier)
    }

    // MARK: Updates (D-102)

    private final class FakeUpdater: Updating {
        var onUpdateReady: (@MainActor (String) -> Void)?
        private(set) var checks = 0
        private(set) var installs = 0
        func checkForUpdates() { checks += 1 }
        func installReadyUpdate() { installs += 1 }
    }

    private func controllerWithUpdater(_ updater: FakeUpdater) async throws -> AppModel {
        _ = NSApplication.shared
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("up".utf8))))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .none), registrar: FakePasskeyRegistrar([]), store: FakeDescriptorStore(),
            deriver: FakeAddressDeriver(derived: address), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        let model = AppModel(machine: machine, services: MacServices(
            balance: NullBalance(), makeSendService: { _ in NullSend() }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        keep.append(MenuBarController(model: model, receiveChime: CountingChime(), notifier: RecordingNotifier(), updater: updater))
        return model
    }

    func testAnUpdateThatIsReadyShowsOnTheModelAndTheBannerRestartsIt() async throws {
        let updater = FakeUpdater()
        let model = try await controllerWithUpdater(updater)
        XCTAssertNil(model.updateReady, "nothing is announced before an update is downloaded")
        XCTAssertTrue(model.canCheckForUpdates, "Settings offers Check for Updates when there is an updater")
        updater.onUpdateReady?("0.1.5")
        XCTAssertEqual(model.updateReady, "0.1.5")
        model.installUpdate()
        XCTAssertEqual(updater.installs, 1)
    }

    func testCheckForUpdatesAsksTheUpdater() async throws {
        let updater = FakeUpdater()
        let model = try await controllerWithUpdater(updater)
        model.onCheckForUpdates?()
        XCTAssertEqual(updater.checks, 1)
    }

    func testWithoutAnUpdaterNothingHappens() async throws {
        let (_, model) = try await controller()
        model.installUpdate()
        model.onCheckForUpdates?()
        XCTAssertNil(model.updateReady)
        XCTAssertFalse(model.canCheckForUpdates, "no updater, no row in Settings")
    }

    func testOnboardingTakesTheFullHeightEvenAfterAShortScreen() async throws {
        let (_, model) = try await controller()
        model.popoverWantsContentHeight(280)
        XCTAssertLessThan(model.popoverHeight, PopoverMetrics.maxHeight, "an earlier screen asked for less")
        let host = NSHostingView(rootView: OnboardingFlowView(model: model))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 424, height: 652), styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = host
        window.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(model.popoverHeight, PopoverMetrics.maxHeight, "onboarding is as tall as the panel, so nothing is cut off")
        window.orderOut(nil)
    }

    func testTheStatusImageIsACircleWithTheNameCutOut() throws {
        let side = Int(MenuBarController.statusImageSide)
        let image = MenuBarController.statusImage()
        XCTAssertTrue(image.isTemplate, "macOS tints it like the other menu bar icons")
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side * 2, pixelsHigh: side * 2, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(x: 0, y: 0, width: side * 2, height: side * 2))
        NSGraphicsContext.restoreGraphicsState()
        XCTAssertEqual(rep.colorAt(x: 0, y: 0)?.alphaComponent ?? 1, 0, accuracy: 0.01, "corners are clipped away")
        XCTAssertGreaterThan(rep.colorAt(x: side, y: 4)?.alphaComponent ?? 0, 0.9, "the circle is solid")
        var cutOut = 0
        for y in (side / 2)..<(side * 3 / 2) {
            for x in (side / 2)..<(side * 3 / 2) where (rep.colorAt(x: x, y: y)?.alphaComponent ?? 1) < 0.1 { cutOut += 1 }
        }
        XCTAssertGreaterThan(cutOut, 20, "the letters are cut out of the middle")
    }

    func testPopoverOpensQuicklyOnceBuilt() async throws {
        let (c, _) = try await controller()
        _ = c.panelForTesting.contentView
        let start = ContinuousClock.now
        for _ in 0..<5 { _ = c.panelForTesting.contentView?.fittingSize }
        XCTAssertLessThan(ContinuousClock.now - start, .milliseconds(250))
    }
}
