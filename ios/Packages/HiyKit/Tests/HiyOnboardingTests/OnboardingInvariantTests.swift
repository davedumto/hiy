import HiyCore
import XCTest
@testable import HiyOnboarding

/// The rules that must hold whatever the order of events: above all, one wallet per Apple ID.
@MainActor
final class OnboardingInvariantTests: XCTestCase {
    private let credential = World.credentialID

    // MARK: A found credential never reaches registration

    func testAFoundCredentialWithAnUnreadableDescriptorStillNeverRegisters() async {
        let failures: [DescriptorStoreError] = [.corrupt("bad json"), .unsupportedVersion(7), .keychain(-25308)]
        for failure in failures {
            let w = World(probe: [.found(credentialID: credential)])
            w.store.loadFailures.withLock { $0 = Array(repeating: failure, count: 20) }
            await w.machine.start()
            XCTAssertEqual(w.state, .waitingForICloud(credentialID: credential, stalled: true), "\(failure)")
            XCTAssertFalse(w.everWas { $0.isRegistering || $0.isOffer }, "\(failure)")
            XCTAssertFalse(w.registered, "\(failure)")
            XCTAssertTrue(w.logText.contains("loading the descriptor failed"), "\(failure)")
        }
    }

    func testCreateWalletDoesNothingWhereverTheFlowIsNotOfferingIt() async {
        // waiting for iCloud (stalled)
        let waiting = World(probe: [.found(credentialID: credential)])
        await waiting.machine.start()
        await waiting.machine.createWallet()
        XCTAssertEqual(waiting.state, .waitingForICloud(credentialID: credential, stalled: true))
        XCTAssertFalse(waiting.registered)

        // ready
        let ready = World(stored: World.descriptor())
        await ready.machine.start()
        await ready.machine.createWallet()
        XCTAssertTrue(ready.state.isReady)
        XCTAssertFalse(ready.registered)

        // conflict, fatal, help screens, launching
        let conflict = World(probe: [.found(credentialID: credential)])
        conflict.store.beforeLoad.withLock { $0 = { call, store in if call >= 2 { store.stored.withLock { $0 = World.descriptor(credentialID: World.otherCredentialID) } } } }
        await conflict.machine.start()
        await conflict.machine.createWallet()
        XCTAssertTrue(conflict.state.isConflict)

        let fatal = World(stored: World.descriptor(address: World.otherAddress))
        await fatal.machine.start()
        await fatal.machine.createWallet()
        XCTAssertTrue(fatal.state.isFatal)

        let help = await World.offering(registrar: [.failure(.keychainUnavailable)])
        await help.machine.createWallet()
        await help.machine.createWallet()
        XCTAssertEqual(help.state, .iCloudKeychainOff)
        XCTAssertEqual(help.registrar.calls.withLock { $0 }, 1)

        let fresh = World()
        await fresh.machine.createWallet()
        XCTAssertEqual(fresh.state, .launching)

        for w in [fatal, conflict, waiting, ready, fresh] { XCTAssertFalse(w.registered) }
    }

    func testTwoTapsOnCreateRegisterOnce() async {
        let w = await World.offering()
        async let first: Void = w.machine.createWallet()
        async let second: Void = w.machine.createWallet()
        _ = await (first, second)
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 1)
        XCTAssertEqual(w.state, .askName)
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 1)
    }

    func testStartingTwiceDoesNothingTheSecondTime() async {
        let w = World(probe: [.none])
        async let first: Void = w.machine.start()
        async let second: Void = w.machine.start()
        _ = await (first, second)
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 1)
        XCTAssertEqual(w.history.filter { $0 == .probing }.count, 1)
    }

    // MARK: Actions in the wrong state do nothing

    func testNameAndRetryActionsAreIgnoredOutsideTheirScreens() async {
        let w = World(stored: World.descriptor())
        await w.machine.start()
        w.machine.submitName("Maya")
        w.machine.skipName()
        await w.machine.retry()
        XCTAssertEqual(w.state, .ready(World.descriptor()))
        XCTAssertNil(w.profile.name.withLock { $0 })

        let offering = await World.offering()
        offering.machine.submitName("Maya")
        await offering.machine.retry()
        XCTAssertEqual(offering.state, .offerCreate(problem: nil))
        XCTAssertEqual(offering.probe.calls.withLock { $0 }, 1)
    }

    func testRetryDuringTheFirstThirtySecondsDoesNothing() async {
        // Retry is only offered once the wait is stalled; before that the machine looks again by itself.
        let w = World(probe: [.found(credentialID: credential)])
        let waits = Gate()
        let machine = OnboardingMachine(
            probe: w.probe, registrar: w.registrar, store: w.store, deriver: w.deriver, profile: w.profile,
            configuration: OnboardingConfiguration(networkName: World.network),
            sleep: { _ in await waits.wait() })
        let starting = Task { await machine.start() }
        await w.waitUntil { machine.state == .waitingForICloud(credentialID: World.credentialID, stalled: false) }
        let loadsBefore = w.store.loadCalls.withLock { $0 }

        await machine.retry()
        XCTAssertEqual(machine.state, .waitingForICloud(credentialID: World.credentialID, stalled: false))
        XCTAssertEqual(w.store.loadCalls.withLock { $0 }, loadsBefore, "no extra look")

        waits.open()
        await starting.value
        XCTAssertEqual(machine.state, .waitingForICloud(credentialID: World.credentialID, stalled: true))
        XCTAssertFalse(w.registered)
    }

    // MARK: A descriptor is never overwritten

    func testASaveThatFindsAnotherWalletsDescriptorFailsClosedInsteadOfOverwriting() async {
        let other = World.descriptor(credentialID: World.otherCredentialID, address: World.otherAddress)
        let w = await World.offering()
        // After the launch check found nothing, another device's descriptor arrives before ours is saved.
        w.store.stored.withLock { $0 = other }
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .descriptorConflict(foundCredentialID: World.credentialID, storedCredentialID: World.otherCredentialID))
        XCTAssertEqual(w.store.stored.withLock { $0 }, other, "the stored descriptor is untouched")
    }

    func testASaveThatFindsOurOwnDescriptorAlreadyThereIsFine() async {
        // The first save landed but its answer was lost: the retry finds the same descriptor.
        let w = await World.offering()
        w.store.saveFailures.withLock { $0 = [.alreadyExists] }
        w.store.stored.withLock { $0 = World.descriptor() }
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .askName)
    }

    func testADescriptorForAnotherNetworkIsTreatedAsNotArrived() async {
        let w = World(probe: [.none], stored: World.descriptor(network: "mainnet"))
        await w.machine.start()
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 1, "the fast path did not accept it")
        XCTAssertTrue(w.logText.contains("another network"))
        XCTAssertFalse(w.state.isReady)
    }

    // MARK: Cancellation and re-entrancy

    func testCancellingTheWaitLeavesTheMachineWaiting() async {
        let w = World(probe: [.found(credentialID: credential)])
        let cancelling = OnboardingMachine(
            probe: w.probe, registrar: w.registrar, store: w.store, deriver: w.deriver, profile: w.profile,
            configuration: OnboardingConfiguration(networkName: World.network),
            sleep: { _ in throw CancellationError() })
        await cancelling.start()
        XCTAssertEqual(cancelling.state, .waitingForICloud(credentialID: credential, stalled: false))
        XCTAssertFalse(w.registered)
    }

    func testTheHappyPathVisitsExactlyTheseStates() async {
        let w = await World.atAskName()
        w.machine.skipName()
        XCTAssertEqual(w.history, [
            .launching, .probing, .offerCreate(problem: nil), .registering, .derivingAddress, .savingDescriptor, .askName,
            .ready(World.descriptor()),
        ])
    }

    func testTheDescriptorIsWrittenBeforeTheNameIsAsked() async {
        let w = await World.atAskName()
        XCTAssertEqual(w.state, .askName)
        XCTAssertNotNil(w.store.stored.withLock { $0 }, "saved before the question")
        XCTAssertNil(w.profile.name.withLock { $0 })
    }

    func testTheLogNeverHoldsKeysOrNames() async {
        let w = await World.atAskName()
        w.machine.submitName("Maya")
        await w.machine.settle()
        XCTAssertFalse(w.logText.contains("Maya"))
        XCTAssertFalse(w.logText.contains(World.publicKey65.hexString))
    }
}
