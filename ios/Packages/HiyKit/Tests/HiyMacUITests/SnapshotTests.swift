import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import SwiftUI
import XCTest
@testable import HiyMacUI

/// Renders screens offscreen to PNG so they can be compared with the design frames without capturing the user's
/// screen. Runs only when HIY_SNAPSHOT_DIR is set; it also asserts that each render is not blank.
@MainActor
final class SnapshotTests: XCTestCase {
    private func model(name: String? = "Kemi") async throws -> AppModel { try await ModelFixture.model(name: name) }

    private func render<V: View>(_ view: V, size: CGSize, name: String, light: Bool = false) throws {
        let dir = ProcessInfo.processInfo.environment["HIY_SNAPSHOT_DIR"]
        // A real AppKit hosting view, so scroll views, text fields and menus draw as they do on screen.
        // The real panel is glass over the desktop; offscreen there is no desktop, so a dark backing stands in for it.
        let host = NSHostingView(rootView: ZStack { light ? Color(red: 0.72, green: 0.72, blue: 0.74) : Color(red: 0.10, green: 0.10, blue: 0.12); view }.frame(width: size.width, height: size.height))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds), name)
        host.cacheDisplay(in: host.bounds, to: rep)
        XCTAssertEqual(rep.pixelsWide % Int(size.width), 0, name)
        var seen = Set<UInt32>()
        outer: for y in stride(from: 0, to: rep.pixelsHigh, by: 17) { for x in stride(from: 0, to: rep.pixelsWide, by: 17) {
            guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
            seen.insert(UInt32(c.redComponent * 255) << 16 | UInt32(c.greenComponent * 255) << 8 | UInt32(c.blueComponent * 255))
            if seen.count > 3 { break outer }
        } }
        XCTAssertGreaterThan(seen.count, 3, "\(name) rendered blank")
        guard let dir, let png = rep.representation(using: .png, properties: [:]) else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    /// The card states real hiys add: waiting with the refund countdown, not claimed, incoming that failed to settle.
    func testEscrowHiyStates() async throws {
        let m = try await model()
        let now = Date()
        func hiy(_ direction: Hiy.Direction, _ state: ClaimState, hoursAgo: Double, amount: String, reason: String) -> Hiy {
            let created = now.addingTimeInterval(-hoursAgo * 3600)
            return Hiy(
                claimID: .random(), direction: direction, counterpart: direction == .received ? SampleData.address(for: "snap-other") : nil,
                amount: try! USDCAmount(parsing: amount), reason: reason, createdAt: created, expiresAt: created.addingTimeInterval(86_400), state: state)
        }
        m.applyHiys([
            hiy(.sent, .open, hoursAgo: 0.1, amount: "12", reason: "Dinner on Friday"),
            hiy(.sent, .refunded, hoursAgo: 30, amount: "7.5", reason: "Concert ticket"),
            hiy(.received, .open, hoursAgo: 2, amount: "40", reason: "Rent share"),
        ], now: now)
        let incoming = try XCTUnwrap(m.hiyConversations.first(where: { $0.title != "Someone" }))
        m.select(incoming)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-escrow-incoming")
        let someone = try XCTUnwrap(m.hiyConversations.first(where: { $0.title == "Someone" }))
        m.select(someone)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-escrow-waiting-and-refunded")
    }

    func testTagStepScreen() async throws {
        let m = try await ModelFixture.model(tagStepDone: false)
        XCTAssertTrue(m.showsTagStep)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-tag-step")
    }

    /// The hiy-first screens (Part C): thread header with Hiy, the one-sheet amount screen, the balance in each state.
    func testHiyFirstScreens() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("1234.5678")]))
        m.sampleDataOn = true
        m.select(SampleData.tobiConversation)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-hiy-first")
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-hiy-first")
        let person = try XCTUnwrap(SampleData.tobiConversation.person)
        XCTAssertTrue(m.beginHiy(to: person))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-amount-sheet")
        m.finishSend()
        m.push(.receive)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-add-money")
        m.pop()
        m.push(.info(Copy.text("balance.actions.cashOut")))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-cash-out-test-mode")
        m.pop()
        m.toggleBalanceHidden()
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-balance-hidden")
        m.toggleBalanceHidden()
    }

    /// The ask screens (Part D): the thread with an ask each way, the amount sheet in ask mode, and the quiet "asked" screen.
    func testAskScreens() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("1234.5678")]))
        m.sampleDataOn = true
        m.select(SampleData.tobiConversation)
        let person = try XCTUnwrap(SampleData.tobiConversation.person)
        let tobi = try XCTUnwrap(person.address)
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        m.applyAsks([
            Ask(id: String(repeating: "a", count: 32), role: .payer, counterpart: tobi, amount: try USDCAmount(parsing: "48"), reason: "Dinner on Friday", state: .open, createdAt: when, paidTxHash: nil),
            Ask(id: String(repeating: "b", count: 32), role: .asker, counterpart: tobi, amount: try USDCAmount(parsing: "12.50"), reason: "Taxi share", state: .open, createdAt: when, paidTxHash: nil),
            Ask(id: String(repeating: "c", count: 32), role: .asker, counterpart: tobi, amount: try USDCAmount(parsing: "5"), reason: "Coffee", state: .paid, createdAt: when, paidTxHash: String(repeating: "d", count: 64)),
        ], now: when)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-asks")
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-thread-asks")
        let onHiy = Person(id: person.id, name: person.name, tintKey: person.tintKey, address: tobi, isOnHiy: true, tag: "tobi")
        XCTAssertTrue(m.beginHiy(to: onHiy, mode: .ask))
        let flow = try XCTUnwrap(m.send)
        flow.entry.press(.digit(2)); flow.entry.press(.digit(5)); flow.reason = "Pizza"
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-amount-sheet-ask")
        m.finishSend()
        m.payAsk(id: String(repeating: "a", count: 32))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-pay-ask")
        m.finishSend()
    }

    /// A real conversation (sample data off): the received hiy card, and no plain-note box under it.
    func testRealConversationHasNoNoteBox() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("29")]))
        let friend = try StellarAddress(kind: .contract, payload: Data(repeating: 7, count: 32))
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        m.applyDirectHiys([DirectHiy(id: "real-1", direction: .received, counterpart: friend, amount: try USDCAmount(parsing: "10"), reason: "vibes", createdAt: when, settled: true, txHash: String(repeating: "a", count: 64))], now: when)
        XCTAssertEqual(m.hiyConversations.count, 1)
        // The dropdown opens on the list of chats, with Hiy and Ask, not on a chat.
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-home-list")
        m.updateIsReady(version: "0.1.5")
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-home-update-ready")
        m.select(m.hiyConversations[0])
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-real-no-note-box")
    }

    /// Settings with the update row (an updater is running).
    func testSettingsShowsCheckForUpdates() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("29")]))
        m.onCheckForUpdates = {}
        m.push(.settings)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-settings-updates")
    }

    /// A thread longer than the screen: the messages fade out under the balance card instead of meeting it in a hard line.
    func testLongThreadFadesUnderTheBalanceCard() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("24.5")]))
        let friend = try StellarAddress(kind: .contract, payload: Data(repeating: 7, count: 32))
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        let list = try (0..<7).map { i in
            DirectHiy(id: "long-\(i)", direction: i % 2 == 0 ? .sent : .received, counterpart: friend, amount: try USDCAmount(parsing: "\(i + 3)"), reason: "item \(i)",
                      createdAt: when.addingTimeInterval(Double(i) * 3_600), settled: true, txHash: String(repeating: "b", count: 64))
        }
        m.applyDirectHiys(list, now: when.addingTimeInterval(30_000))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-long-fade")
    }

    func testVoiceScreens() async throws {
        let clip = VoiceClip(data: Data([1, 2, 3]), durationMs: 14_000, peaks: (0..<WaveformPeaks.count).map { 0.15 + 0.8 * abs(Float(sin(Double($0) * 0.45))) * Float(($0 % 5 + 3)) / 7 })
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("1234.5678")]), voiceRecorder: { StillRecorder(clip: clip) })
        m.sampleDataOn = true
        m.select(SampleData.tobiConversation)
        let person = try XCTUnwrap(SampleData.tobiConversation.person)
        let tobi = try XCTUnwrap(person.address)
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        let note = VoiceNote(id: String(repeating: "e", count: 32), durationMs: 14_000)
        m.voiceUploaded(note, clip: clip)
        m.applyDirectHiys([DirectHiy(id: "voice-hiy", direction: .received, counterpart: tobi, amount: try USDCAmount(parsing: "20"), reason: "Lunch", createdAt: when, settled: true, txHash: String(repeating: "f", count: 64), voice: note)], now: when)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-voice")
        let onHiy = Person(id: person.id, name: person.name, tintKey: person.tintKey, address: tobi, isOnHiy: true, tag: "tobi")
        XCTAssertTrue(m.beginHiy(to: onHiy))
        let flow = try XCTUnwrap(m.send)
        flow.entry.press(.digit(2)); flow.entry.press(.digit(0))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-amount-sheet-voice-idle")
        flow.beginRecording(); await flow.waitForRecorder()
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-amount-sheet-voice-recording")
        flow.endRecording(); await flow.waitForRecorder()
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-amount-sheet-voice-ready")
        m.finishSend()
    }

    func testHiyveScreens() async throws {
        let names = ["Tobi", "Ama", "Dayo", "Ife", "Zara", "Kofi", "Nia", "Obi", "Lola", "Sam", "Temi"]
        func account(_ name: String) -> StellarAddress { try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("hiyve-\(name)".utf8)))) }
        let faces = names.enumerated().map { i, name in Face(id: name, name: name, tintKey: ["Tobi", "Ama", "Cash"][i % 3], address: account(name).string) }
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("1234.5678")]), faces: faces)
        let me = try XCTUnwrap(m.address)
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        func hiyve(_ id: String, _ name: String, _ others: [String]) -> Hiyve { Hiyve(id: String(repeating: id, count: 16), name: name, creator: me, members: [me] + others.map(account), createdAt: when) }
        func bill(_ id: String, in hiyve: Hiyve, _ title: String, total: String, paid: Set<String>, settled: Bool = false) throws -> Bill {
            let shares = Bill.divide(try USDCAmount(parsing: total), among: hiyve.members).map { part in
                BillShare(address: part.address, amount: part.amount, isPaid: part.address == me || paid.contains { account($0) == part.address })
            }
            return Bill(id: String(repeating: id, count: 16), hiyveID: hiyve.id, creator: me, title: title, total: try USDCAmount(parsing: total), isSettled: settled, createdAt: when, shares: shares)
        }
        let pair = hiyve("a1", "Tobi and me", ["Tobi"])
        let flat = hiyve("b2", "Flat 4B", Array(names.prefix(4)))
        let all = hiyve("c3", "Team lunch", names)
        let flatBill = try bill("d4", in: flat, "Groceries", total: "50", paid: ["Tobi", "Ama"])
        let allBill = try bill("e5", in: all, "Team lunch", total: "240", paid: Set(names), settled: true)
        m.applyHiyves([pair, flat, all], bills: [flat.id: [flatBill], all.id: [allBill]], now: when)
        m.select(try XCTUnwrap(m.hiyConversations.first { $0.id == pair.conversationID }))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-two")
        m.select(try XCTUnwrap(m.hiyConversations.first { $0.id == flat.conversationID }))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-bill-five")
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-bill-five-light", light: true)
        m.select(try XCTUnwrap(m.hiyConversations.first { $0.id == all.conversationID }))
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-hiyve-bill-twelve-settled")
        m.push(.newHiyve)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-new")
        m.pop()
        m.push(.shareBill(flat.id))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-share-bill")
        m.pop()
        m.push(.hiyveMember(flat.id, asking: false))
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiyve-member-picker")
    }

    func testLightScreens() async throws {
        let m = try await ModelFixture.model(balance: ScriptedBalance([.value("1234.5678")]))
        m.sampleDataOn = true
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-home-light", light: true)
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-home-wallet-card")
        m.push(.conversations)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-hiys-card-under-back")
        m.push(.wallet)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-balance-no-second-card")
        m.pop(); m.pop()
        m.select(SampleData.tobiConversation)
        try render(PopoverRootView(model: m), size: PopoverRootView.size, name: "popover-thread-light", light: true)
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-thread-light", light: true)
    }

    func testSettingsMenuCard() throws {
        let items: [SettingsMenuCard.Item] = [.init(title: "Hiy", glyph: .wave) {}, .init(title: "Wallet", glyph: .card) {}, .init(title: "Settings", glyph: .icon(.settings)) {}]
        try render(SettingsMenuCard(items: items) { _ in }.padding(30), size: CGSize(width: 300, height: 220), name: "settings-menu-card")
        try render(SettingsMenuCard(items: items) { _ in }.padding(30), size: CGSize(width: 300, height: 220), name: "settings-menu-card-light", light: true)
    }

    func testBalanceStatesAreDrawn() async throws {
        let first = try await ModelFixture.model(balance: ScriptedBalance([.hold]), readInitialBalance: false)
        first.sampleDataOn = true
        first.refreshBalance()
        try render(ExpandedRootView(model: first), size: ExpandedRootView.size, name: "window-balance-skeleton")
        let stale = try await ModelFixture.model(balance: ScriptedBalance([.value("12.34"), .fail]), now: { Date(timeIntervalSince1970: 1_766_000_000) })
        stale.sampleDataOn = true
        stale.refreshBalance()
        await stale.waitForBalance()
        try render(PopoverRootView(model: stale), size: PopoverRootView.size, name: "popover-balance-stale")
    }

    func testPopoverScreens() async throws {
        let m = try await model()
        let size = PopoverRootView.size
        try render(PopoverRootView(model: m), size: size, name: "popover-home-ready")
        XCTAssertLessThan(m.popoverHeight, 450, "a new wallet's home is shorter than the full panel")
        m.sampleDataOn = true
        try render(PopoverRootView(model: m), size: size, name: "popover-me-incoming")
        XCTAssertGreaterThan(m.popoverHeight, 500, "a busy conversation takes more")
        m.select(SampleData.tobiConversation)
        try render(PopoverRootView(model: m), size: size, name: "popover-tobi-thread")
        XCTAssertLessThan(m.popoverHeight, 500, "a short conversation is shorter than the full panel")
        m.select(SampleData.sundayLunch)
        try render(PopoverRootView(model: m), size: size, name: "popover-sunday-hiyve")
        XCTAssertTrue((PopoverMetrics.minHeight...PopoverMetrics.maxHeight).contains(m.popoverHeight))
        m.select(SampleData.tobiConversation)
        m.setOnline(false)
        try render(PopoverRootView(model: m), size: size, name: "popover-offline")
        XCTAssertTrue((PopoverMetrics.minHeight...PopoverMetrics.maxHeight).contains(m.popoverHeight))
        m.setOnline(true)
        m.push(.conversations); try render(PopoverRootView(model: m), size: size, name: "popover-conversations")
        XCTAssertEqual(m.popoverHeight, PopoverMetrics.maxHeight, "a screen that does not measure itself is full height")
        m.popToRoot()
        m.push(.wallet); try render(PopoverRootView(model: m), size: size, name: "popover-wallet")
        XCTAssertEqual(m.popoverHeight, PopoverMetrics.maxHeight, "a screen that does not measure itself is full height")
        m.popToRoot(); m.push(.settings); try render(PopoverRootView(model: m), size: size, name: "popover-settings")
        XCTAssertEqual(m.popoverHeight, PopoverMetrics.maxHeight, "a screen that does not measure itself is full height")
        m.popToRoot(); m.push(.receive); try render(PopoverRootView(model: m), size: size, name: "popover-receive")
        XCTAssertEqual(m.popoverHeight, PopoverMetrics.maxHeight, "a screen that does not measure itself is full height")
        m.popToRoot(); m.push(.choosePayee); try render(PopoverRootView(model: m), size: size, name: "popover-choose")
        XCTAssertEqual(m.popoverHeight, PopoverMetrics.maxHeight, "a screen that does not measure itself is full height")
        m.popToRoot()
        XCTAssertTrue(m.beginHiy(to: SampleData.tobi))
        let flow = try XCTUnwrap(m.send)
        try render(PopoverRootView(model: m), size: size, name: "popover-amount")
        for c in "12" { flow.entry.press(.digit(Int(String(c))!)) }
        flow.amountNext(); flow.reason = "Taxi from the airport"
        try render(PopoverRootView(model: m), size: size, name: "popover-reason")
        flow.reasonNext()
        try render(PopoverRootView(model: m), size: size, name: "popover-review")
        flow.confirm(); await flow.waitUntilSettled()
        try render(PopoverRootView(model: m), size: size, name: "popover-failed")
    }

    func testExpandedWindow() async throws {
        let m = try await model()
        m.sampleDataOn = true
        m.select(SampleData.tobiConversation)
        try render(ExpandedRootView(model: m), size: ExpandedRootView.size, name: "window-tobi")
    }

    /// The window and popover as the menu bar controller really builds them (title bar, safe areas), not a borderless stand-in.
    func testRealChromeLeavesRoomBelowTheComposer() async throws {
        _ = NSApplication.shared
        let m = try await model()
        try realChrome(m)
    }

    private func realChrome(_ m: AppModel) throws {
        m.sampleDataOn = true
        m.select(SampleData.tobiConversation)
        let controller = MenuBarController(model: m)
        m.setExpanded(true)
        let window = try XCTUnwrap(controller.windowForTesting)
        let content = try XCTUnwrap(window.contentView)
        content.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        content.layoutSubtreeIfNeeded()
        XCTAssertEqual(content.frame.height, 752, accuracy: 1)
        if let dir = ProcessInfo.processInfo.environment["HIY_SNAPSHOT_DIR"], let rep = content.bitmapImageRepForCachingDisplay(in: content.bounds) {
            content.cacheDisplay(in: content.bounds, to: rep)
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("real-window.png"))
        }
        if let rep = content.bitmapImageRepForCachingDisplay(in: content.bounds) {
            content.cacheDisplay(in: content.bounds, to: rep)
            let scale = rep.pixelsWide / 860
            // The detail pane reaches the top edge (no strip of unpainted window above it) and the composer leaves a gap above the bottom edge.
            let top = try XCTUnwrap(rep.colorAt(x: 600 * scale, y: 1 * scale)?.usingColorSpace(.sRGB))
            XCTAssertLessThan(top.redComponent, 0.5, "unpainted strip above the detail pane")
            let bottom = try XCTUnwrap(rep.colorAt(x: 600 * scale, y: rep.pixelsHigh - 2)?.usingColorSpace(.sRGB))
            let above = try XCTUnwrap(rep.colorAt(x: 600 * scale, y: rep.pixelsHigh - 8 * scale)?.usingColorSpace(.sRGB))
            XCTAssertEqual(bottom.redComponent, above.redComponent, accuracy: 0.02, "composer runs into the bottom edge")
        }
        m.setExpanded(false)
        controller.showPopover()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        let panel = controller.panelForTesting
        XCTAssertTrue(controller.isPanelShown)
        XCTAssertEqual(panel.frame.width, PopoverMetrics.width)
        XCTAssertEqual(panel.frame.height, m.popoverHeight, accuracy: 0.5, "the panel is as tall as the conversation asked")
        XCTAssertTrue((PopoverMetrics.minHeight...PopoverMetrics.maxHeight).contains(panel.frame.height))
        controller.togglePopover()
        print("REAL-WINDOW insets top=\(content.safeAreaInsets.top) bottom=\(content.safeAreaInsets.bottom) frame=\(content.frame)")
        m.setExpanded(false)
    }

    func testOnboardingScreens() async throws {
        let address = try StellarAddress(kind: .contract, payload: Data(repeating: 9, count: 32))
        for (name, state) in [
            ("onb-welcome", OnboardingState.offerCreate(problem: nil)),
            ("onb-welcome-error", .offerCreate(problem: .registrationFailed("x"))),
            ("onb-passcode", .passcodeRequired),
            ("onb-missing-wallet", .waitingForICloud(credentialID: Data([1]), stalled: true)), ("onb-name", .askName),
            ("onb-busy", .registering), ("onb-stop", .fatalAddressMismatch(local: address, other: address, source: .relay)),
        ] {
            // Draw the screen for a state without running a machine: the flow view reads the machine, so use the copy model through a stub machine.
            let stub = OnboardingStub(state: state)
            try render(stub, size: PopoverRootView.size, name: name)
        }
    }
}

/// Draws one onboarding state's screen directly, for the snapshot only.
private struct OnboardingStub: View {
    let state: OnboardingState
    var body: some View {
        ZStack { PopoverBackground(); OnboardingScreenContent(screen: MacOnboardingScreen.screen(for: state), perform: { _, _ in }) }
    }
}

/// A recorder that records nothing and hands back a fixed clip, for drawing the recording states.
@MainActor
private final class StillRecorder: VoiceRecorder {
    let clip: VoiceClip
    init(clip: VoiceClip) { self.clip = clip }
    func start(onLimit: @escaping @MainActor () -> Void) async throws(VoiceFailure) {}
    func stop() async throws(VoiceFailure) -> VoiceClip { clip }
    func cancel() {}
}
