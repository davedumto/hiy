import Foundation
import HiyCore

/// Where the first-launch flow is. The numbered transitions (T1 to T30) are in `docs/flows/onboarding.md`.
public enum OnboardingState: Equatable, Sendable {
    case launching
    /// Looking for a Hiy passkey that already exists for this Apple ID.
    case probing
    /// A passkey exists but its wallet descriptor has not arrived through iCloud Keychain yet. Never `registering`.
    case waitingForICloud(credentialID: Data, stalled: Bool)
    /// Nothing exists yet. `problem` is set after a failed attempt to create.
    case offerCreate(problem: CreateProblem?)
    case registering
    case iCloudKeychainOff
    case passcodeRequired
    case derivingAddress
    case derivationFailed
    case savingDescriptor
    case saveFailed
    /// Optional question. The wallet already exists and is saved.
    case askName
    case ready(WalletDescriptor)
    /// A passkey exists whose descriptor belongs to another credential. Fails closed (provisional, a question to the CTO).
    case descriptorConflict(foundCredentialID: Data, storedCredentialID: Data)
    /// The address the client derived is not the one it was given. Blocks every send (D-033).
    case fatalAddressMismatch(local: StellarAddress, other: StellarAddress, source: MismatchSource)

    public enum CreateProblem: Equatable, Sendable {
        /// Short text for the user. The detail went to the log.
        case registrationFailed(String)
    }

    public enum MismatchSource: Equatable, Sendable {
        /// The descriptor saved in the Keychain disagrees with the local derivation.
        case storedDescriptor
        /// The relay's `/predict` disagrees with the local derivation.
        case relay
    }

    /// The wallet, once there is one the app may use.
    public var descriptor: WalletDescriptor? {
        if case .ready(let descriptor) = self { return descriptor }
        return nil
    }
}

/// The relay's `/predict` against the local derivation, for the current wallet.
public enum CrossCheckStatus: Equatable, Sendable {
    case idle
    case running
    case matched
    /// No answer yet. Checked again on the next launch and before a send.
    case unavailable(String)
    case mismatched
}

public struct OnboardingConfiguration: Sendable {
    /// Written into new descriptors, and checked against the network of the derivation.
    public let networkName: String
    /// The waits between looks for a missing descriptor. They add up to 30 seconds, then the wait is `stalled`.
    public let waitSchedule: [Duration]
    /// The longest display name kept. A longer one is cut, not refused.
    public let maximumNameLength: Int

    public init(
        networkName: String,
        waitSchedule: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(15)],
        maximumNameLength: Int = 40
    ) {
        self.networkName = networkName
        self.waitSchedule = waitSchedule
        self.maximumNameLength = maximumNameLength
    }
}
