import Foundation
import HiyCore

// The four things the onboarding machine depends on, plus the display name. Each has a real and a fake
// implementation in this module. Nothing here knows about UIKit or SwiftUI.

// MARK: Credential probe

public enum ProbeResult: Equatable, Sendable {
    /// A Hiy passkey for this Apple ID is available on this device.
    case found(credentialID: Data)
    /// Definitely no Hiy passkey is available.
    case none
    /// The check did not give an answer (the user closed the sheet, the system failed). Logged by the machine.
    case error(String)
}

/// Looks for a Hiy passkey that already exists for this Apple ID (D-032). Real: an assertion request for
/// `RP_ID` with `.preferImmediatelyAvailableCredentials` and a random challenge.
public protocol CredentialProbe: Sendable {
    func findExisting() async -> ProbeResult
}

// MARK: Registration

public struct PasskeyRegistration: Equatable, Sendable {
    public let credentialID: Data
    /// `0x04 || x || y`.
    public let publicKey65: Data

    public init(credentialID: Data, publicKey65: Data) {
        self.credentialID = credentialID
        self.publicKey65 = publicKey65
    }
}

public enum RegistrationFailure: Error, Equatable, Sendable {
    /// The user closed the passkey sheet. Not an error: the machine shows no banner.
    case userCancelled
    /// The device cannot create a syncing passkey: iCloud Keychain is off or unavailable.
    case keychainUnavailable
    /// The device has no passcode, so no passkey can be created.
    case noPasscode
    case other(String)
}

public protocol PasskeyRegistrar: Sendable {
    func register() async throws(RegistrationFailure) -> PasskeyRegistration
}

// MARK: Descriptor store

public enum DescriptorStoreError: Error, Equatable, Sendable {
    /// A descriptor is already stored. `save` never overwrites one (D-032): a stored descriptor is the wallet.
    case alreadyExists
    case unsupportedVersion(Int)
    case corrupt(String)
    /// A Keychain call failed with this `OSStatus`.
    case keychain(Int32)
}

public protocol DescriptorStore: Sendable {
    /// `nil` when nothing is stored. Throws for unreadable data (`corrupt`, `unsupportedVersion`) and Keychain failures.
    func load() async throws -> WalletDescriptor?
    /// Adds the descriptor. Throws `alreadyExists` when one is stored, whatever it contains.
    func save(_ descriptor: WalletDescriptor) async throws
}

// MARK: Address derivation

public enum CrossCheckResult: Equatable, Sendable {
    case match
    /// The relay answered, and with another address. A hard error (D-033).
    case mismatch(relay: StellarAddress)
    /// No answer (offline, a 5xx, a timeout, nonsense). Not a mismatch.
    case unavailable(String)
}

public protocol AddressDeriver: Sendable {
    /// The wallet's C address, computed here from the passkey (D-033).
    func derive(publicKey65: Data, credentialID: Data) throws -> StellarAddress
    /// Asks the relay for the same address. It never supplies one: it only agrees or disagrees.
    func crossCheck(local: StellarAddress, publicKey65: Data, credentialID: Data) async -> CrossCheckResult
}

// MARK: Name

public protocol ProfileStore: Sendable {
    func loadDisplayName() -> String?
    func saveDisplayName(_ name: String)
}

/// A line for the developer log. Never contains a key, a signature or a name.
public typealias OnboardingLog = @Sendable (String) -> Void
