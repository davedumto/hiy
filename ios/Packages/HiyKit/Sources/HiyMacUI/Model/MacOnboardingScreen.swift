import Foundation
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

    public static let somethingWentWrong = "Something went wrong. Please try again."

    public static func screen(for state: OnboardingState) -> MacOnboardingScreen {
        switch state {
        case .launching, .probing:
            return .init(kind: .launch, title: "Hiy")
        case .offerCreate(let problem):
            return .init(
                kind: .welcome, title: "No sign-up. Just your iCloud.", message: "One Touch ID. No passwords, no seed phrase.",
                banner: problem == nil ? nil : somethingWentWrong, buttons: [.init("Create my wallet", .createWallet)])
        case .registering, .derivingAddress, .savingDescriptor:
            return .init(kind: .busy, title: "Setting up your wallet")
        case .iCloudKeychainOff:
            return .init(
                kind: .tile("Keychain"), title: "Turn on iCloud Keychain",
                message: "Hiy keeps your wallet key safe in iCloud Keychain. Turn it on in Settings, then come back.",
                hint: .init(title: "Where to go", path: "System Settings › your name › iCloud › Passwords and Keychain"),
                buttons: [.init("Open Settings", .openSettings), .init("Try again", .retry, primary: false)])
        case .passcodeRequired:
            return .init(
                kind: .tile("Passcode"), title: "Set a device passcode", message: "Touch ID and passkeys need a passcode on this device.",
                hint: .init(title: "Where to go", path: "System Settings › Touch ID & Password"),
                buttons: [.init("Open Settings", .openSettings), .init("Try again", .retry, primary: false)])
        case .waitingForICloud(_, let stalled):
            if stalled {
                return .init(
                    kind: .tile("iCloud"), title: "Still syncing from iCloud",
                    message: "Your wallet is on its way from iCloud. This can take a moment.", buttons: [.init("Try again", .retry)])
            }
            return .init(kind: .busy, title: "Finding your wallet")
        case .descriptorConflict:
            return .init(
                kind: .tile("Paused"), title: "This looks like a different wallet",
                message: "The passkey on this Mac doesn't match the wallet saved in your iCloud. Hiy won't change either.",
                buttons: [.init("Try again", .retry), .init("Contact support", .contactSupport, primary: false)])
        case .fatalAddressMismatch:
            return .init(
                kind: .tile("Paused"), title: "We paused your wallet to keep it safe",
                message: "Sending is turned off while we look into a setup problem. Your money is not lost.",
                buttons: [.init("Contact support", .contactSupport)])
        case .derivationFailed:
            return .init(
                kind: .tile("Setup"), title: "Couldn't set up your wallet", message: "Hiy couldn't work out your wallet address. Keep Hiy open and try again.",
                buttons: [.init("Try again", .retry)])
        case .saveFailed:
            return .init(
                kind: .tile("Setup"), title: "Couldn't save your wallet",
                message: "Your passkey was created, but Hiy couldn't save your wallet details. Keep Hiy open and try again.",
                buttons: [.init("Try again", .retry)])
        case .askName:
            return .init(
                kind: .name, title: "What should friends call you?", message: "",
                buttons: [.init("Continue", .submitName), .init("Skip", .skipName, primary: false)])
        case .ready:
            return .init(kind: .home, title: "Home")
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
