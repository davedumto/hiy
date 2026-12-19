import Foundation
import HiyCore
import HiyOnboarding

/// What the user sees for each machine state: the words and the buttons, and nothing else. Views only draw
/// this, so every screen's copy is tested without rendering anything. Copy matches docs/flows/onboarding.md.
public struct OnboardingScreen: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case welcome, busy, help, syncing, blocked, name, ready
    }

    public enum Action: Equatable, Sendable {
        case createWallet, openSettings, retry, submitName, skipName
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

    public let kind: Kind
    public let title: String
    public let message: String
    /// A short banner under the message, for a failed attempt.
    public let banner: String?
    public let buttons: [Button]

    public init(kind: Kind, title: String, message: String = "", banner: String? = nil, buttons: [Button] = []) {
        self.kind = kind
        self.title = title
        self.message = message
        self.banner = banner
        self.buttons = buttons
    }

    public static func screen(for state: OnboardingState) -> OnboardingScreen {
        switch state {
        case .launching, .probing:
            return .init(kind: .busy, title: "Hiy")
        case .offerCreate(let problem):
            var banner: String?
            if case .registrationFailed(let text)? = problem { banner = text }
            return .init(
                kind: .welcome, title: "No sign-up. Just your iCloud.", message: "One Face ID. No passwords, no seed phrase.",
                banner: banner, buttons: [.init("Create my wallet", .createWallet)])
        case .registering:
            return .init(kind: .busy, title: "Creating your wallet")
        case .derivingAddress, .savingDescriptor:
            return .init(kind: .busy, title: "Setting up your wallet")
        case .iCloudKeychainOff:
            return .init(
                kind: .help, title: "Turn on iCloud Keychain",
                message: "Hiy keeps your wallet's passkey in iCloud Keychain, so it's backed up and follows you to a new iPhone. Turn it on in Settings, then come back.",
                buttons: [.init("Open Settings", .openSettings), .init("Try again", .retry, primary: false)])
        case .passcodeRequired:
            return .init(
                kind: .help, title: "Set a passcode first",
                message: "Face ID and passkeys need a passcode on this iPhone. Set one in Settings, then come back.",
                buttons: [.init("Open Settings", .openSettings), .init("Try again", .retry, primary: false)])
        case .waitingForICloud(_, let stalled):
            if stalled {
                return .init(
                    kind: .syncing, title: "Still syncing from iCloud",
                    message: "Your wallet hasn't arrived yet. Check that you're online and signed in to iCloud. Hiy won't create a new wallet while yours may still be on its way.",
                    buttons: [.init("Retry", .retry)])
            }
            return .init(kind: .syncing, title: "Finding your wallet", message: "We found your Hiy passkey and are bringing your wallet over from iCloud.")
        case .descriptorConflict:
            return .init(
                kind: .blocked, title: "This looks like a different wallet",
                message: "The passkey on this iPhone doesn't match the wallet saved in your iCloud. Hiy won't change either. Try again, and contact support if this stays.",
                buttons: [.init("Try again", .retry)])
        case .fatalAddressMismatch:
            return .init(
                kind: .blocked, title: "Sending is turned off",
                message: "Hiy couldn't confirm your wallet address, so it won't send money. Update Hiy and reopen it. Contact support if this stays.")
        case .derivationFailed:
            return .init(
                kind: .help, title: "Couldn't set up your wallet", message: "Hiy couldn't work out your wallet address. Keep Hiy open and try again.",
                buttons: [.init("Try again", .retry)])
        case .saveFailed:
            return .init(
                kind: .help, title: "Couldn't save your wallet",
                message: "Your passkey was created, but Hiy couldn't save your wallet details. Keep Hiy open and try again.",
                buttons: [.init("Try again", .retry)])
        case .askName:
            return .init(
                kind: .name, title: "What should friends call you?", message: "Optional. You can change it later.",
                buttons: [.init("Continue", .submitName), .init("Skip", .skipName, primary: false)])
        case .ready:
            return .init(kind: .ready, title: "$0.00")
        }
    }
}

public enum AddressFormat {
    /// `CABC…WXYZ`: enough to recognise, short enough for a screen.
    public static func shortened(_ address: StellarAddress) -> String {
        let text = address.string
        guard text.count > 12 else { return text }
        return "\(text.prefix(5))…\(text.suffix(4))"
    }
}

/// The two faces every new wallet starts with (Vision, Act 1). Placeholders until real faces exist.
public struct PlaceholderFace: Equatable, Sendable, Identifiable {
    public let id: String
    public let emoji: String
    public let name: String

    public static let defaults = [PlaceholderFace(id: "bank", emoji: "🏦", name: "Bank"), PlaceholderFace(id: "cash", emoji: "💵", name: "Cash")]
}
