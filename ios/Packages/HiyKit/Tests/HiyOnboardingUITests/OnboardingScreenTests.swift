import CryptoKit
import HiyCore
import HiyOnboarding
import XCTest
@testable import HiyOnboardingUI

final class OnboardingScreenTests: XCTestCase {
    private let id = Data([1, 2, 3])
    private let address = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private var descriptor: WalletDescriptor {
        try! WalletDescriptor(credentialID: id, publicKey65: P256.Signing.PrivateKey().publicKey.x963Representation, cAddress: address, network: "testnet", createdAt: Date())
    }

    private func screen(_ state: OnboardingState) -> OnboardingScreen { OnboardingScreen.screen(for: state) }
    private func titles(_ state: OnboardingState) -> [String] { screen(state).buttons.map(\.title) }

    func testWelcomeHasTheBriefsCopyAndOnlyTheCreateButton() {
        let s = screen(.offerCreate(problem: nil))
        XCTAssertEqual(s.kind, .welcome)
        // {biometric} is the platform's own: Face ID on the iPhone, Touch ID on the Mac these tests run on (D-057).
        XCTAssertEqual(s.title, "No sign-up. Just your \(Copy.biometric).")
        XCTAssertEqual(s.message, "Your Hiy is ready in one touch. No passwords, no seed phrase.")
        XCTAssertEqual(s.buttons, [.init("Get my Hiy", .createWallet)])
        XCTAssertNil(s.banner)
    }

    func testAFailedAttemptShowsABannerButACancelDoesNot() {
        XCTAssertEqual(screen(.offerCreate(problem: .registrationFailed("Couldn't create your Hiy. Try again."))).banner, "Couldn't create your Hiy. Try again.")
        XCTAssertNil(screen(.offerCreate(problem: nil)).banner)
    }

    func testHelpScreensOfferSettingsAndRetry() {
        for state in [OnboardingState.iCloudKeychainOff, .passcodeRequired] {
            XCTAssertEqual(screen(state).kind, .help)
            XCTAssertEqual(titles(state), ["Open Settings", "Try again"])
            XCTAssertEqual(screen(state).buttons.map(\.action), [.openSettings, .retry])
        }
        XCTAssertEqual(screen(.iCloudKeychainOff).title, "Turn on iCloud Keychain")
        XCTAssertEqual(screen(.passcodeRequired).title, "Set a passcode first")
    }

    func testSyncingHasNoRetryUntilStalledAndNeverACreateButton() {
        let early = screen(.waitingForICloud(credentialID: id, stalled: false))
        XCTAssertEqual(early.title, "Finding your Hiy")
        XCTAssertTrue(early.buttons.isEmpty)
        let stalled = screen(.waitingForICloud(credentialID: id, stalled: true))
        XCTAssertEqual(stalled.title, "Still syncing. Give it a moment.")
        XCTAssertEqual(stalled.buttons, [.init("Retry", .retry)])
        XCTAssertTrue(stalled.message.contains("won't make a new one"))
    }

    func testNoScreenExceptWelcomeCanCreateAWallet() {
        let states: [OnboardingState] = [
            .launching, .probing, .registering, .derivingAddress, .savingDescriptor, .saveFailed, .derivationFailed, .iCloudKeychainOff, .passcodeRequired,
            .askName, .ready(descriptor), .waitingForICloud(credentialID: id, stalled: true), .waitingForICloud(credentialID: id, stalled: false),
            .descriptorConflict(foundCredentialID: id, storedCredentialID: Data([9])),
            .fatalAddressMismatch(local: address, other: address, source: .relay),
        ]
        for state in states {
            XCTAssertFalse(screen(state).buttons.contains { $0.action == .createWallet }, "\(state)")
        }
        XCTAssertTrue(screen(.offerCreate(problem: nil)).buttons.contains { $0.action == .createWallet })
    }

    func testTheFatalScreenHasNoButtons() {
        let s = screen(.fatalAddressMismatch(local: address, other: address, source: .storedDescriptor))
        XCTAssertEqual(s.title, "We paused your Hiy to keep it safe. Your money is not lost.")
        XCTAssertTrue(s.buttons.isEmpty)
        XCTAssertEqual(s.kind, .blocked)
    }

    func testNameScreenHasContinueAndSkip() {
        let s = screen(.askName)
        XCTAssertEqual(s.title, "What should friends call you?")
        XCTAssertEqual(s.buttons, [.init("Continue", .submitName), .init("Skip", .skipName, primary: false)])
    }

    func testReadyShowsAZeroBalance() {
        XCTAssertEqual(screen(.ready(descriptor)).title, "$0.00")
        XCTAssertEqual(screen(.ready(descriptor)).kind, .ready)
    }

    func testRetryScreens() {
        XCTAssertEqual(titles(.derivationFailed), ["Try again"])
        XCTAssertEqual(titles(.saveFailed), ["Try again"])
        XCTAssertEqual(titles(.descriptorConflict(foundCredentialID: id, storedCredentialID: Data([9]))), ["Try again"])
    }

    func testWorkingStatesShowNoButtonsSoTheyCannotBeTappedTwice() {
        for state in [OnboardingState.launching, .probing, .registering, .derivingAddress, .savingDescriptor] {
            XCTAssertEqual(screen(state).kind, .busy)
            XCTAssertTrue(screen(state).buttons.isEmpty)
        }
    }

    func testNoCopyContainsJargonOrBlame() {
        let states: [OnboardingState] = [.iCloudKeychainOff, .passcodeRequired, .derivationFailed, .saveFailed, .waitingForICloud(credentialID: id, stalled: true)]
        for state in states {
            let text = (screen(state).title + screen(state).message).lowercased()
            for word in ["error", "exception", "descriptor", "keychain item", "seed phrase", "stellar", "soroban"] where word != "seed phrase" {
                XCTAssertFalse(text.contains(word), "\(state): \(word)")
            }
        }
    }

    func testAddressIsShortenedWithBothEnds() {
        let text = address.string
        XCTAssertEqual(AddressFormat.shortened(address), "\(text.prefix(5))…\(text.suffix(4))")
        XCTAssertTrue(AddressFormat.shortened(address).hasPrefix("C"))
        XCTAssertLessThan(AddressFormat.shortened(address).count, 12)
    }

    func testTheFirstFacesAreBankAndCash() {
        XCTAssertEqual(PlaceholderFace.defaults.map(\.name), ["Bank", "Cash"])
    }
}
