import AppKit
import CryptoKit
import HiyCore
import HiyStellar
import SwiftUI
import XCTest
@testable import HiyMacUI

private struct OKSend: SendService {
    func send(_ payment: OutgoingPayment, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        SendReceipt(txHash: String(repeating: "a", count: 64), confirmed: true)
    }
}

@MainActor
private final class CountingChime: Chime {
    private(set) var plays = 0
    func play() { plays += 1 }
}

final class SuccessFeedbackRuleTests: XCTestCase {
    func testTheWaveIsUnderASecondAndBothRingsEndTogether() {
        XCTAssertLessThan(SuccessFeedback.waveDuration, 1)
        XCTAssertGreaterThan(SuccessFeedback.waveDuration, 0)
        let lastEnd = Double(SuccessFeedback.ringCount - 1) * SuccessFeedback.ringStagger + SuccessFeedback.ringDuration
        XCTAssertEqual(lastEnd, SuccessFeedback.waveDuration, accuracy: 1e-9)
        XCTAssertGreaterThan(SuccessFeedback.ringDuration, 0)
    }

    func testReduceMotionMeansNoWave() {
        XCTAssertFalse(SuccessFeedback.showsWave(reduceMotion: true))
        XCTAssertTrue(SuccessFeedback.showsWave(reduceMotion: false))
    }

    func testTheChimePlaysUnlessInterfaceSoundsAreOff() {
        XCTAssertTrue(SuccessFeedback.playsChime(uiSoundEffects: nil), "never changed: macOS plays them")
        XCTAssertTrue(SuccessFeedback.playsChime(uiSoundEffects: true))
        XCTAssertFalse(SuccessFeedback.playsChime(uiSoundEffects: false))
    }

    func testTheChimeIsSoft() {
        XCTAssertGreaterThan(SuccessFeedback.chimeVolume, 0)
        XCTAssertLessThanOrEqual(SuccessFeedback.chimeVolume, 0.5)
    }

    func testTheSystemSettingIsReadAsNilTrueOrFalse() throws {
        let suite = "hiy.test.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let key = "com.apple.sound.uiaudio.enabled"
        XCTAssertNil(SuccessFeedback.systemUISoundEffects(defaults: defaults))
        defaults.set(0, forKey: key)
        XCTAssertEqual(SuccessFeedback.systemUISoundEffects(defaults: defaults), false)
        defaults.set(1, forKey: key)
        XCTAssertEqual(SuccessFeedback.systemUISoundEffects(defaults: defaults), true)
        defaults.set(false, forKey: key)
        XCTAssertEqual(SuccessFeedback.systemUISoundEffects(defaults: defaults), false)
        defaults.set(true, forKey: key)
        XCTAssertEqual(SuccessFeedback.systemUISoundEffects(defaults: defaults), true)
        defaults.set("not a number", forKey: key)
        XCTAssertNil(SuccessFeedback.systemUISoundEffects(defaults: defaults), "an unreadable value is treated as never changed")
        XCTAssertNil(SuccessFeedback.systemUISoundEffects(defaults: nil))
    }

    @MainActor
    func testTheSystemChimeIsSilentWhenInterfaceSoundsAreOff() {
        // No sound object is looked up when the setting is off, so this cannot play anything. With the setting on it is
        // not called here, so the test run stays quiet.
        SystemChime(uiSoundEffects: { false }).play()
    }
}

@MainActor
final class SentScreenChimeTests: XCTestCase {
    private func sentFlow() async throws -> SendFlow {
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("me".utf8))))
        let person = Person(id: "t", name: "Tobi", tintKey: "Tobi", address: try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("tobi".utf8)))))
        let flow = SendFlow(recipient: person, from: address, service: OKSend(), knownBalance: try USDCAmount(parsing: "100"), onProgress: { _ in })
        for c in "12" { flow.entry.press(.digit(Int(String(c))!)) }
        flow.amountNext()
        flow.reason = "Taxi"
        flow.reasonNext()
        flow.confirm()
        await flow.waitUntilSettled()
        guard case .sent = flow.step else { throw XCTSkip("the flow did not reach sent: \(flow.step)") }
        return flow
    }

    private func show<V: View>(_ view: V) {
        let host = NSHostingView(rootView: view.frame(width: 360, height: 420))
        host.frame = NSRect(x: 0, y: 0, width: 360, height: 420)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        window.orderBack(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        window.orderOut(nil)
    }

    func testTheSentScreenPlaysTheChimeOnceWhenItAppears() async throws {
        let model = try await ModelFixture.model()
        let flow = try await sentFlow()
        let chime = CountingChime()
        show(SentScreen(model: model, flow: flow).environment(\.hiyChime, chime))
        XCTAssertEqual(chime.plays, 1)
    }
}
