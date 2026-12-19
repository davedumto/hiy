import CryptoKit
import Foundation
import HiyCore
import XCTest
@testable import HiyOnboarding

/// One machine wired to fakes, with an instant clock that records the waits it was asked for.
@MainActor
final class World {
    nonisolated static let credentialID = Data([1, 2, 3, 4, 5, 6, 7, 8])
    nonisolated static let otherCredentialID = Data([9, 9, 9, 9])
    nonisolated static let publicKey65 = P256.Signing.PrivateKey().publicKey.x963Representation
    nonisolated static let address = contract(0xAA)
    nonisolated static let otherAddress = contract(0xBB)
    nonisolated static let network = "testnet"
    nonisolated static let now = Date(timeIntervalSince1970: 1_766_000_000)
    nonisolated static let registration = PasskeyRegistration(credentialID: credentialID, publicKey65: publicKey65)

    nonisolated static func contract(_ byte: UInt8) -> StellarAddress {
        try! StellarAddress(kind: .contract, payload: Data(repeating: byte, count: 32))
    }

    nonisolated static func descriptor(credentialID: Data = World.credentialID, address: StellarAddress = World.address, network: String = World.network) -> WalletDescriptor {
        try! WalletDescriptor(credentialID: credentialID, publicKey65: publicKey65, cAddress: address, network: network, createdAt: now)
    }

    let probe: FakeCredentialProbe
    let registrar: FakePasskeyRegistrar
    let store: FakeDescriptorStore
    let deriver: FakeAddressDeriver
    let profile: InMemoryProfileStore
    let sleeps = Locked<[Duration]>([])
    let logs = Locked<[String]>([])
    let machine: OnboardingMachine

    init(
        probe results: [ProbeResult] = [],
        probeFallback: ProbeResult = .none,
        registrar attempts: [Result<PasskeyRegistration, RegistrationFailure>] = [],
        stored: WalletDescriptor? = nil,
        crossCheck: CrossCheckResult = .match,
        profileName: String? = nil
    ) {
        let sleeps = sleeps
        let logs = logs
        probe = FakeCredentialProbe(results, then: probeFallback)
        registrar = FakePasskeyRegistrar(attempts)
        store = FakeDescriptorStore(stored)
        deriver = FakeAddressDeriver(derived: Self.address, crossCheck: crossCheck)
        profile = InMemoryProfileStore(name: profileName)
        machine = OnboardingMachine(
            probe: probe, registrar: registrar, store: store, deriver: deriver, profile: profile,
            configuration: OnboardingConfiguration(networkName: Self.network),
            sleep: { duration in sleeps.withLock { $0.append(duration) } },
            now: { Self.now },
            log: { line in logs.withLock { $0.append(line) } })
    }

    var state: OnboardingState { machine.state }
    var history: [OnboardingState] { machine.history }
    var sleptSeconds: [Int64] { sleeps.withLock { $0 }.map { $0.components.seconds } }
    var logText: String { logs.withLock { $0 }.joined(separator: "\n") }
    var registered: Bool { registrar.calls.withLock { $0 } > 0 }

    /// True if the machine was ever in a state matching `predicate`.
    func everWas(_ predicate: (OnboardingState) -> Bool) -> Bool { history.contains(where: predicate) }

    /// Gives the machine's own tasks a few turns to run, until `condition` holds.
    func waitUntil(_ condition: @MainActor () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<500 where !condition() { await Task.yield() }
        XCTAssertTrue(condition(), "timed out waiting; state is \(state)", file: file, line: line)
    }

    // Shortcuts for the three states most tests start from.

    /// Probe found nothing: resting at `offerCreate`.
    static func offering(registrar attempts: [Result<PasskeyRegistration, RegistrationFailure>] = [.success(registration)], crossCheck: CrossCheckResult = .match) async -> World {
        let world = World(registrar: attempts, crossCheck: crossCheck)
        await world.machine.start()
        return world
    }

    /// A new wallet created and saved: resting at `askName`.
    static func atAskName(crossCheck: CrossCheckResult = .match) async -> World {
        let world = await offering(crossCheck: crossCheck)
        await world.machine.createWallet()
        return world
    }
}

extension OnboardingState {
    var isWaiting: Bool { if case .waitingForICloud = self { return true }; return false }
    var isRegistering: Bool { self == .registering }
    var isReady: Bool { if case .ready = self { return true }; return false }
    var isFatal: Bool { if case .fatalAddressMismatch = self { return true }; return false }
    var isConflict: Bool { if case .descriptorConflict = self { return true }; return false }
    var isOffer: Bool { if case .offerCreate = self { return true }; return false }
}
