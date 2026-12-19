import Foundation
import HiyCore
import HiyOnboarding

/// What the Mac popover shows for each onboarding state: the words from the Mac frames (O1 to O6, R3, R4, X1 to
/// X4) and the buttons. Views only draw this, so every screen's copy is tested without rendering anything.
/// The iPhone copy in `OnboardingScreen` says "Face ID"; the Mac frames say "Touch ID", so the Mac has its own.
public struct MacOnboardingScreen: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// O1: the wordmark alone.
        case launch
        /// O2: wordmark, headline, message, "Create my wallet".
        case welcome
        /// O4: a ring with a spinner and one line.
        case busy
        /// X1, X2, R4, X4: a placeholder tile with a word in it, a title and a message.
        case tile(String)
        /// O6.
        case name
        /// The wallet exists; the app shows its home.
        case home
    }

    public enum Action: Equatable, Sendable {
        case createWallet, openSettings, retry, submitName, skipName, contactSupport
    }

    public struct Button: Equatable, Sendable {
        public let title: String
        public let action: Action
        public let isPrimary: Bool
        public init(_ title: String, _ action: Action, primary: Bool = true) {
            self.title = title
            self.action = action
            isPrimary = primary
        }
    }

    public struct Hint: Equatable, Sendable {
        public let title: String
        public let path: String
    }

    public let kind: Kind
    public let title: String
    public let message: String
    public let hint: Hint?
    /// A short red line under the message (X3).
    public let banner: String?
    public let buttons: [Button]

    public static let somethingWentWrong = Copy.text("error.generic")

    public static func screen(for state: OnboardingState) -> MacOnboardingScreen {
        let tryAgain = Button(Copy.text("common.tryAgain"), .retry, primary: false)
        let openSettings = Button(Copy.text("common.openSettings"), .openSettings)
        let contactSupport = Button(Copy.text("common.contactSupport"), .contactSupport, primary: false)
        let hintTitle = Copy.text("onboarding.hint.title")
        switch state {
        case .launching, .probing:
            return .init(kind: .launch, title: Copy.text("common.brand"))
        case .offerCreate(let problem):
            return .init(
                kind: .welcome, title: Copy.text("onboarding.welcome.title"), message: Copy.text("onboarding.welcome.body"),
                banner: problem == nil ? nil : somethingWentWrong, buttons: [.init(Copy.text("onboarding.welcome.cta"), .createWallet)])
        case .registering, .derivingAddress, .savingDescriptor:
            return .init(kind: .busy, title: Copy.text("onboarding.busy.title"))
        case .iCloudKeychainOff:
            // Only a platform passkey can say this, and the Mac's key lives in the Secure Enclave (D-066). Never reached on a Mac.
            return .init(
                kind: .tile(Copy.text("onboarding.tile.setup")), title: Copy.text("onboarding.setup.title"),
                message: Copy.text("onboarding.setup.body"), buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .passcodeRequired:
            return .init(
                kind: .tile(Copy.text("onboarding.passcode.tile")), title: Copy.text("onboarding.passcode.title"),
                message: Copy.text("onboarding.passcode.body"),
                hint: .init(title: hintTitle, path: Copy.text("onboarding.passcode.hint.path")),
                buttons: [openSettings, tryAgain])
        case .waitingForICloud(_, let stalled):
            // On a Mac this is not iCloud: the key is here and the wallet that goes with it is not (D-066).
            if stalled {
                return .init(
                    kind: .tile(Copy.text("onboarding.tile.paused")), title: Copy.text("onboarding.missing.title"),
                    message: Copy.text("onboarding.missing.body"), buttons: [.init(Copy.text("common.tryAgain"), .retry), contactSupport])
            }
            return .init(kind: .busy, title: Copy.text("onboarding.finding.title"))
        case .descriptorConflict:
            return .init(
                kind: .tile(Copy.text("onboarding.tile.paused")), title: Copy.text("onboarding.conflict.title"),
                message: Copy.text("onboarding.conflict.body"),
                buttons: [.init(Copy.text("common.tryAgain"), .retry), contactSupport])
        case .fatalAddressMismatch:
            return .init(
                kind: .tile(Copy.text("onboarding.tile.paused")), title: Copy.text("error.safetyStop"),
                message: Copy.text("onboarding.paused.body"),
                buttons: [.init(Copy.text("common.contactSupport"), .contactSupport)])
        case .derivationFailed:
            return .init(
                kind: .tile(Copy.text("onboarding.tile.setup")), title: Copy.text("onboarding.setup.title"),
                message: Copy.text("onboarding.setup.body"), buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .saveFailed:
            return .init(
                kind: .tile(Copy.text("onboarding.tile.setup")), title: Copy.text("onboarding.save.title"),
                message: Copy.text("onboarding.save.body"), buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .askName:
            return .init(
                kind: .name, title: Copy.text("onboarding.name.title"), message: "",
                buttons: [.init(Copy.text("onboarding.name.cta"), .submitName), .init(Copy.text("onboarding.name.skip"), .skipName, primary: false)])
        case .ready:
            return .init(kind: .home, title: "Home")  // never shown: the app draws its home instead
        }
    }

    init(kind: Kind, title: String, message: String = "", hint: Hint? = nil, banner: String? = nil, buttons: [Button] = []) {
        self.kind = kind
        self.title = title
        self.message = message
        self.hint = hint
        self.banner = banner
        self.buttons = buttons
    }
}
