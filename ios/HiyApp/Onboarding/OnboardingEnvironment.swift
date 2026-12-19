import HiyCore
import HiyOnboarding
import HiyStellar
import SwiftUI

#if os(iOS)
import AuthenticationServices
import UIKit
#endif

/// Builds the onboarding machine for this build.
///
/// - `PasskeyConfig.rpID` set: the platform passkey (Face ID, iCloud Keychain) and the synced Keychain item.
///   NOT RUN: RP_ID and TEAM_ID were blank when this was written.
/// - `rpID` nil, debug build: software passkeys (in memory, simulator only) and a file for the descriptor.
///   A relaunch finds the descriptor and goes straight to the home screen; a fresh install starts over.
/// - `rpID` nil, release build: no wallet can be created. The app says so.
@MainActor
enum OnboardingEnvironment {
    /// `HIY_RELAY_URL` (a launch environment variable) points the cross-check at a relay. Without it the
    /// cross-check is `unavailable`, which does not block anything.
    static func relayClient(network: NetworkConfig) -> RelayClient? {
        guard let text = ProcessInfo.processInfo.environment["HIY_RELAY_URL"], let url = URL(string: text) else { return nil }
        return RelayClient(baseURL: url, network: network)
    }

    private struct NoRelay: AddressPredicting {
        func predict(credentialID: Data, publicKey65: Data) async throws -> StellarAddress {
            throw RelayError.transport("no relay configured (HIY_RELAY_URL)")
        }
    }

    static func makeMachine() throws -> OnboardingMachine? {
        let network = try NetworkConfig.bundledTestnet()
        let relay: any AddressPredicting = relayClient(network: network) ?? NoRelay()
        let deriver = LocalAddressDeriver(network: network, relay: relay)
        let configuration = OnboardingConfiguration(networkName: network.name)
        let log: OnboardingLog = { print("[onboarding] \($0)") }

        #if os(iOS)
        if let rpID = PasskeyConfig.rpID {
            let anchor: @MainActor () -> ASPresentationAnchor = {
                UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
            }
            return OnboardingMachine(
                probe: PlatformCredentialProbe(rpID: rpID, presentationAnchor: anchor),
                registrar: PlatformPasskeyRegistrar(rpID: rpID, presentationAnchor: anchor),
                store: KeychainDescriptorStore(), deriver: deriver, profile: UserDefaultsProfileStore(),
                configuration: configuration, log: log)
        }
        #endif

        #if DEBUG
        let credentials = SoftwareCredentialStore()
        let file = URL.applicationSupportDirectory.appendingPathComponent("hiy/debug-wallet-descriptor.json")
        return OnboardingMachine(
            probe: SoftwareCredentialProbe(store: credentials), registrar: SoftwarePasskeyRegistrar(store: credentials),
            store: FileDescriptorStore(url: file), deriver: deriver, profile: UserDefaultsProfileStore(),
            configuration: configuration, log: log)
        #else
        return nil
        #endif
    }
}
