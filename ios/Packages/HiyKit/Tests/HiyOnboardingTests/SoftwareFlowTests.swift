import CryptoKit
import HiyCore
import HiyPasskey
import HiyStellar
import XCTest
@testable import HiyOnboarding

/// The whole flow with the real derivation, the real descriptor format, the software passkey and a Keychain in memory:
/// first launch, a relaunch, and a second device that only has the synced Keychain item.
@MainActor
final class SoftwareFlowTests: XCTestCase {
    private struct Agreeing: AddressPredicting {
        let network: NetworkConfig
        func predict(credentialID: Data, publicKey65: Data) async throws -> StellarAddress {
            try SmartAccountAddress.derive(network: network, publicKey65: publicKey65, credentialID: credentialID)
        }
    }

    private func machine(
        credentials: SoftwareCredentialStore, keychain: InMemoryKeychainBackend, profile: InMemoryProfileStore = InMemoryProfileStore(),
        relay: any AddressPredicting
    ) throws -> OnboardingMachine {
        let network = try NetworkConfig.bundledTestnet()
        return OnboardingMachine(
            probe: SoftwareCredentialProbe(store: credentials), registrar: SoftwarePasskeyRegistrar(store: credentials),
            store: KeychainDescriptorStore(backend: keychain), deriver: LocalAddressDeriver(network: network, relay: relay), profile: profile,
            configuration: OnboardingConfiguration(networkName: "testnet"), sleep: { _ in })
    }

    func testFirstLaunchRelaunchAndANewDeviceGiveOneAddress() async throws {
        let network = try NetworkConfig.bundledTestnet()
        let credentials = SoftwareCredentialStore()
        let keychain = InMemoryKeychainBackend()
        let relay = Agreeing(network: network)

        let first = try machine(credentials: credentials, keychain: keychain, relay: relay)
        await first.start()
        XCTAssertEqual(first.state, .offerCreate(problem: nil))
        await first.createWallet()
        XCTAssertEqual(first.state, .askName)
        first.submitName("Maya")
        let wallet = try XCTUnwrap(first.state.descriptor)
        await first.settle()
        XCTAssertEqual(first.crossCheck, .matched)
        XCTAssertEqual(wallet.cAddress, try SmartAccountAddress.derive(network: network, publicKey65: wallet.publicKey65, credentialID: wallet.credentialID))
        XCTAssertEqual(keychain.addedAttributes.withLock { $0.count }, 1)

        // Relaunch: the descriptor is on the device, so no passkey lookup and the same address.
        let again = try machine(credentials: credentials, keychain: keychain, profile: InMemoryProfileStore(name: "Maya"), relay: relay)
        await again.start()
        XCTAssertEqual(again.state, .ready(wallet))
        XCTAssertEqual(again.displayName, "Maya")

        // Reinstall / new device: passkey and Keychain item are there, the app's own state is not.
        let reinstalled = try machine(credentials: credentials, keychain: keychain, relay: relay)
        await reinstalled.start()
        XCTAssertEqual(reinstalled.state.descriptor?.cAddress, wallet.cAddress)
        let ids = await credentials.credentialIDs
        XCTAssertEqual(ids.count, 1, "one passkey in total: no second wallet")
        XCTAssertEqual(keychain.addedAttributes.withLock { $0.count }, 1)
    }

    func testAPasskeyWithoutItsDescriptorWaitsAndNeverCreatesASecondWallet() async throws {
        let credentials = SoftwareCredentialStore()
        let first = try machine(credentials: credentials, keychain: InMemoryKeychainBackend(), relay: Agreeing(network: try NetworkConfig.bundledTestnet()))
        await first.start()
        await first.createWallet()

        let emptyKeychain = InMemoryKeychainBackend()
        let second = try machine(credentials: credentials, keychain: emptyKeychain, relay: Agreeing(network: try NetworkConfig.bundledTestnet()))
        await second.start()
        guard case .waitingForICloud(_, stalled: true) = second.state else { return XCTFail("\(second.state)") }
        let ids = await credentials.credentialIDs
        XCTAssertEqual(ids.count, 1)
        XCTAssertEqual(emptyKeychain.addedAttributes.withLock { $0.count }, 0)
    }

    func testTheSoftwarePasskeysAreDistinctAndUsable() async throws {
        let credentials = SoftwareCredentialStore()
        let registrar = SoftwarePasskeyRegistrar(store: credentials)
        let a = try await registrar.register()
        let b = try await registrar.register()
        XCTAssertNotEqual(a.credentialID, b.credentialID)
        XCTAssertNotEqual(a.publicKey65, b.publicKey65)
        let found = await credentials.signer(for: a.credentialID)
        let signer = try XCTUnwrap(found)
        XCTAssertEqual(signer.publicKey65, a.publicKey65)
        let assertion = try await signer.sign(challenge: Data(repeating: 7, count: 32))
        XCTAssertEqual(assertion.credentialID, a.credentialID)
    }
}
