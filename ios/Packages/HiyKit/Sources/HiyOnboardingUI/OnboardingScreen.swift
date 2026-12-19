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
            return .init(kind: .busy, title: Copy.text("common.brand"))
        case .offerCreate(let problem):
            var banner: String?
            if case .registrationFailed(let text)? = problem { banner = text }
            return .init(
                kind: .welcome, title: Copy.text("onboarding.welcome.title"), message: Copy.text("onboarding.welcome.body"),
                banner: banner, buttons: [.init(Copy.text("onboarding.welcome.cta"), .createWallet)])
        case .registering:
            return .init(kind: .busy, title: Copy.text("ios.onboarding.registering.title"))
        case .derivingAddress, .savingDescriptor:
            return .init(kind: .busy, title: Copy.text("onboarding.busy.title"))
        case .iCloudKeychainOff:
            return .init(
                kind: .help, title: Copy.text("ios.onboarding.keychain.title"), message: Copy.text("ios.onboarding.keychain.body"),
                buttons: [.init(Copy.text("common.openSettings"), .openSettings), .init(Copy.text("common.tryAgain"), .retry, primary: false)])
        case .passcodeRequired:
            return .init(
                kind: .help, title: Copy.text("ios.onboarding.passcode.title"), message: Copy.text("ios.onboarding.passcode.body"),
                buttons: [.init(Copy.text("common.openSettings"), .openSettings), .init(Copy.text("common.tryAgain"), .retry, primary: false)])
        case .waitingForICloud(_, let stalled):
            if stalled {
                return .init(
                    kind: .syncing, title: Copy.text("error.syncing"), message: Copy.text("ios.onboarding.syncing.body"),
                    buttons: [.init(Copy.text("common.retry"), .retry)])
            }
            return .init(kind: .syncing, title: Copy.text("onboarding.finding.title"), message: Copy.text("ios.onboarding.finding.body"))
        case .descriptorConflict:
            return .init(
                kind: .blocked, title: Copy.text("onboarding.conflict.title"), message: Copy.text("ios.onboarding.conflict.body"),
                buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .fatalAddressMismatch:
            return .init(
                kind: .blocked, title: Copy.text("error.safetyStop"), message: Copy.text("ios.onboarding.paused.body"))
        case .derivationFailed:
            return .init(
                kind: .help, title: Copy.text("onboarding.setup.title"), message: Copy.text("onboarding.setup.body"),
                buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .saveFailed:
            return .init(
                kind: .help, title: Copy.text("onboarding.save.title"), message: Copy.text("onboarding.save.body"),
                buttons: [.init(Copy.text("common.tryAgain"), .retry)])
        case .askName:
            return .init(
                kind: .name, title: Copy.text("onboarding.name.title"), message: Copy.text("ios.onboarding.name.help"),
                buttons: [.init(Copy.text("onboarding.name.cta"), .submitName), .init(Copy.text("onboarding.name.skip"), .skipName, primary: false)])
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
