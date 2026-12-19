import AppKit
import AuthenticationServices
import Collaboration
import HiyCore
import HiyMacUI
import HiyOnboarding
import HiyPasskey
import HiyStellar

/// Wires the Mac app to the real parts (D-034, D-035): a real wallet and balance and a real testnet send through
/// the relay. The key is a Secure Enclave key behind Touch ID for new wallets (D-047) and the software key for wallets
/// made before that (D-035).
///
/// NOT RUN with Touch ID: the platform passkey needs RP_ID and a paid team's Associated Domains entitlement,
/// both still blank. The vault is the stand-in, and the Settings screen says so.
@MainActor
enum MacEnvironment {
    /// The relay the send goes through. `HIY_RELAY_URL` (environment) or the `HIYRelayURL` default, else the local one.
    static func relayURL() -> URL {
        if let text = ProcessInfo.processInfo.environment["HIY_RELAY_URL"] ?? UserDefaults.standard.string(forKey: "HIYRelayURL"),
           let url = URL(string: text) { return url }
        return URL(string: "http://127.0.0.1:8787")!
    }

    /// Where the wallet descriptor and the software key live: this app's own container.
    static func dataDirectory() -> URL { URL.applicationSupportDirectory.appendingPathComponent("hiy", isDirectory: true) }

    /// The relying party for real Apple passkeys on the Mac. Blank until the domain is chosen (RP_ID), as on iPhone.
    /// With it set, onboarding and sending use Touch ID and iCloud Keychain instead of the software key.
    /// NOT RUN: that also needs a paid team's Associated Domains entitlement. Compiled only.
    static let rpID: String? = nil

    /// The picture of this Mac's user account (System Settings > Users & Groups), not the iCloud one.
    static func accountPicture() -> NSImage? {
        let image = CBIdentity(name: NSUserName(), authority: CBIdentityAuthority.default())?.image
        NSLog("[profile] Mac account picture: %@", image == nil ? "not available" : "loaded")
        return image
    }

    /// The full name of this Mac's user account (System Settings > Users & Groups), when it has one that is more than the
    /// short login name. Not the iCloud name.
    static func accountName() -> String? {
        let identity = CBIdentity(name: NSUserName(), authority: CBIdentityAuthority.default())
        let full = identity?.fullName.trimmingCharacters(in: .whitespacesAndNewlines)
        let usable = full.flatMap { $0.isEmpty || $0 == NSUserName() ? nil : $0 }
        NSLog("[profile] Mac account name: %@", usable == nil ? "not available" : "found")
        return usable
    }

    /// Logs why a signature failed (the error type and text, never a key or a payload), then passes the error on.
    struct LoggingPasskeySigner: PasskeySigner {
        let wrapped: any PasskeySigner
        func sign(challenge: Data) async throws -> WebAuthnAssertion {
            NSLog("[passkey] asking for a signature")
            do {
                let assertion = try await wrapped.sign(challenge: challenge)
                NSLog("[passkey] signed")
                return assertion
            } catch {
                let ns = error as NSError
                NSLog("[passkey] signing failed: %@ domain=%@ code=%ld %@", String(describing: type(of: error)), ns.domain, ns.code, ns.localizedDescription)
                throw error
            }
        }
    }

    private static func anchor() -> ASPresentationAnchor { NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor() }

    static func makeModel() throws -> AppModel {
        let network = try NetworkConfig.bundledTestnet()
        let relay = RelayClient(baseURL: relayURL(), network: network)
        let directory = dataDirectory()
        let vault = MacPasskeyVault.choose(directory: directory, enclaveAvailable: SecureEnclaveKey.isAvailable, factory: SecureEnclaveKey())
        let deriver = LocalAddressDeriver(network: network, relay: relay)
        let log: OnboardingLog = { NSLog("[onboarding] %@", $0) }
        let configuration = OnboardingConfiguration(networkName: network.name)
        let machine: OnboardingMachine
        if let rpID {
            machine = OnboardingMachine(
                probe: PlatformCredentialProbe(rpID: rpID, presentationAnchor: anchor),
                registrar: PlatformPasskeyRegistrar(rpID: rpID, presentationAnchor: anchor), store: KeychainDescriptorStore(),
                deriver: deriver, profile: UserDefaultsProfileStore(), configuration: configuration, log: log)
        } else {
            machine = OnboardingMachine(
                probe: vault, registrar: vault, store: FileDescriptorStore(url: directory.appendingPathComponent("wallet-descriptor.json")),
                deriver: deriver, profile: UserDefaultsProfileStore(), configuration: configuration, log: log)
        }

        let rpID = Self.rpID
        // Every sponsored transaction is logged here (D-038). The Hiy relay serves the sponsor interface today (D-042).
        let relayer = HiyRelayerClient(relay: relay, log: SponsorshipLog())
        @Sendable func passkey(_ descriptor: WalletDescriptor) async throws -> any PasskeySigner {
            if let rpID {
                return await PlatformPasskeySigner(rpID: rpID, credentialID: descriptor.credentialID, presentationAnchor: { Self.anchor() })
            }
            return try await vault.currentSigner()
        }
        @Sendable func authSigner(_ descriptor: WalletDescriptor) async throws -> AuthEntrySigner {
            let passkey = try await passkey(descriptor)
            let signer = try WebAuthnSigner(
                verifier: network.webauthnVerifier, publicKey65: descriptor.publicKey65, credentialID: descriptor.credentialID)
            return AuthEntrySigner(network: network, signer: signer, passkey: LoggingPasskeySigner(wrapped: passkey))
        }
        let services = MacServices(
            balance: USDCBalanceReader(network: network),
            makeSendService: { descriptor in
                RelaySendService(
                    relay: relay, signer: try await authSigner(descriptor),
                    account: .init(credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65), relayer: relayer)
            },
            makeHiys: { descriptor in
                RelayHiysRepository(
                    relay: relay, relayer: relayer, identity: .init(credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65),
                    makeSigner: { try await authSigner(descriptor) })
            },
            hiyNotes: FileHiyNotes(url: directory.appendingPathComponent("hiy-notes.json")),
            makeDirectory: { descriptor in
                RelayDirectory(relay: relay, address: descriptor.cAddress, makeSigner: {
                    RequestSigner(
                        address: descriptor.cAddress, credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65,
                        passkey: LoggingPasskeySigner(wrapped: try await passkey(descriptor)))
                })
            },
            preferences: UserDefaultsPreferences(),
            faces: FileFaces(url: directory.appendingPathComponent("faces.json")),
            hiyPollInterval: .seconds(15),
            copyToPasteboard: { text in
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            },
            openSystemSettings: {
                if let url = URL(string: "x-apple.systempreferences:") { NSWorkspace.shared.open(url) }
            },
            accountPicture: { Self.accountPicture() },
            accountName: { Self.accountName() },
            passkeyKind: vault.kind)
        return AppModel(machine: machine, services: services)
    }
}
