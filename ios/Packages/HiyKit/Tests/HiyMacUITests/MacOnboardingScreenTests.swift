import HiyCore
import HiyOnboarding
import XCTest
@testable import HiyMacUI

final class MacOnboardingScreenTests: XCTestCase {
    private let address = try! StellarAddress(kind: .contract, payload: Data(repeating: 1, count: 32))

    private var every: [OnboardingState] {
        [
            .launching, .probing, .waitingForICloud(credentialID: Data([1]), stalled: false), .waitingForICloud(credentialID: Data([1]), stalled: true),
            .offerCreate(problem: nil), .offerCreate(problem: .registrationFailed("x")), .registering, .iCloudKeychainOff, .passcodeRequired,
            .derivingAddress, .derivationFailed, .savingDescriptor, .saveFailed, .askName,
            .descriptorConflict(foundCredentialID: Data([1]), storedCredentialID: Data([2])),
            .fatalAddressMismatch(local: address, other: address, source: .relay),
        ]
    }

    /// D-066: the Mac's key is in the Secure Enclave and syncs nowhere, so no Mac screen talks about iCloud or Keychain.
    func testNoMacScreenMentionsICloudOrKeychain() {
        for state in every {
            let s = MacOnboardingScreen.screen(for: state)
            let text = ([s.title, s.message, s.banner ?? "", s.hint?.path ?? ""] + s.buttons.map(\.title)).joined(separator: " ")
            XCTAssertFalse(text.localizedCaseInsensitiveContains("icloud"), "\(state)")
            XCTAssertFalse(text.localizedCaseInsensitiveContains("keychain"), "\(state)")
        }
    }

    func testNoMacScreenMentionsFaceIDOrIPhone() {
        for state in every {
            let s = MacOnboardingScreen.screen(for: state)
            let text = ([s.title, s.message, s.banner ?? "", s.hint?.path ?? ""] + s.buttons.map(\.title)).joined(separator: " ")
            XCTAssertFalse(text.contains("Face ID"), "\(state)")
            XCTAssertFalse(text.contains("iPhone"), "\(state)")
        }
    }

    func testWelcomeMatchesTheMacFrame() {
        let s = MacOnboardingScreen.screen(for: .offerCreate(problem: nil))
        XCTAssertEqual(s.kind, .welcome)
        XCTAssertEqual(s.title, "No sign-up. Just your Touch ID.")
        XCTAssertEqual(s.message, "Your Hiy is ready in one touch. No passwords, no seed phrase.")
        XCTAssertEqual(s.buttons, [.init("Get Hiy", .createWallet)])
        XCTAssertNil(s.banner)
    }

    func testAFailedAttemptShowsTheFixedInlineLineNotTheTechnicalText() {
        let s = MacOnboardingScreen.screen(for: .offerCreate(problem: .registrationFailed("ASAuthorizationError 1004 ...")))
        XCTAssertEqual(s.banner, "Something went wrong. Try again.")
        XCTAssertFalse(s.banner!.contains("1004"))
    }

    func testThePasscodeScreenHasTheWhereToGoHint() {
        let passcode = MacOnboardingScreen.screen(for: .passcodeRequired)
        XCTAssertEqual(passcode.title, "Set a device passcode")
        XCTAssertEqual(passcode.hint?.path, "System Settings › Touch ID & Password")
    }

    func testSyncingScreensAndTheSafetyStop() {
        XCTAssertEqual(MacOnboardingScreen.screen(for: .waitingForICloud(credentialID: Data([1]), stalled: false)).kind, .busy)
        let stalled = MacOnboardingScreen.screen(for: .waitingForICloud(credentialID: Data([1]), stalled: true))
        XCTAssertEqual(stalled.title, "Hiy can't open this Mac's wallet")
        XCTAssertEqual(stalled.buttons.map(\.action), [.retry, .contactSupport])
        let stop = MacOnboardingScreen.screen(for: .fatalAddressMismatch(local: address, other: address, source: .relay))
        XCTAssertEqual(stop.title, "We paused your Hiy to keep it safe. Your money is not lost.")
        XCTAssertEqual(stop.message, "Sending is turned off while we look into a setup problem.")
        XCTAssertEqual(stop.buttons.map(\.action), [.contactSupport])
    }

    func testEveryStateThatRestsOffersAWayForward() {
        // A screen with no button must be one that moves on by itself.
        let selfMoving: Set<String> = ["launch", "busy", "home"]
        for state in every {
            let s = MacOnboardingScreen.screen(for: state)
            let moves: String
            switch s.kind {
            case .launch: moves = "launch"
            case .busy: moves = "busy"
            case .home: moves = "home"
            default: moves = "rests"
            }
            if !selfMoving.contains(moves) { XCTAssertFalse(s.buttons.isEmpty, "\(state) has no button") }
        }
    }

    func testNameQuestionHasContinueAndSkip() {
        let s = MacOnboardingScreen.screen(for: .askName)
        XCTAssertEqual(s.title, "What should friends call you?")
        XCTAssertEqual(s.buttons.map(\.action), [.submitName, .skipName])
        XCTAssertEqual(s.buttons.map(\.isPrimary), [true, false])
    }
}
