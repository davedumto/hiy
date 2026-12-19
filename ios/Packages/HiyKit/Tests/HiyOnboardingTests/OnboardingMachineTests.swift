import HiyCore
import XCTest
@testable import HiyOnboarding

/// One test per numbered transition in docs/flows/onboarding.md (T1 to T30), then the rules around them.
@MainActor
final class OnboardingMachineTransitionTests: XCTestCase {
    private let credential = World.credentialID
    private let valid = World.descriptor()

    // MARK: Launch and probing (T1 to T8)

    func testT1_aDescriptorOnThisDeviceIsReadyWithoutAskingThePasskeySheet() async {
        let w = World(stored: valid)
        await w.machine.start()
        XCTAssertEqual(w.state, .ready(valid))
        XCTAssertEqual(w.history, [.launching, .ready(valid)])
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 0, "no passkey sheet on a normal launch")
        XCTAssertFalse(w.registered)
        await w.machine.settle()
        XCTAssertEqual(w.machine.crossCheck, .matched, "the relay is still asked, in the background")
        XCTAssertTrue(w.machine.canSend)
    }

    func testT2_noDescriptorGoesToProbing() async {
        let w = World(probe: [.none])
        await w.machine.start()
        XCTAssertEqual(Array(w.history.prefix(2)), [.launching, .probing])
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 1)
    }

    func testT3_foundWithAMatchingDescriptorIsReady() async {
        let w = World(probe: [.found(credentialID: credential)])
        w.store.stored.withLock { $0 = nil }
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 2 { store.stored.withLock { $0 = World.descriptor() } } } }
        await w.machine.start()
        XCTAssertEqual(w.history, [.launching, .probing, .ready(valid)])
        XCTAssertFalse(w.registered)
    }

    func testT3_theSavedNameComesBackWithTheWallet() async {
        let w = World(stored: valid, profileName: "Maya")
        await w.machine.start()
        XCTAssertEqual(w.machine.displayName, "Maya")
    }

    func testT4_foundWithoutADescriptorWaitsForICloudAndNeverRegisters() async {
        let w = World(probe: [.found(credentialID: credential)])
        await w.machine.start()
        XCTAssertEqual(w.state, .waitingForICloud(credentialID: credential, stalled: true))
        XCTAssertFalse(w.everWas { $0.isRegistering }, "a found credential never reaches registration")
        XCTAssertFalse(w.everWas { $0.isOffer })
        XCTAssertFalse(w.registered)
        XCTAssertEqual(w.history[1...3].map { $0 }, [.probing, .waitingForICloud(credentialID: credential, stalled: false), .waitingForICloud(credentialID: credential, stalled: true)])
    }

    func testT5_foundWithADescriptorForAnotherCredentialIsAConflict() async {
        let w = World(probe: [.found(credentialID: credential)])
        // Load 1 is the launch check (nothing yet); the other credential's descriptor is there by load 2, after the probe.
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 2 { store.stored.withLock { $0 = World.descriptor(credentialID: World.otherCredentialID) } } } }
        await w.machine.start()
        XCTAssertEqual(w.state, .descriptorConflict(foundCredentialID: credential, storedCredentialID: World.otherCredentialID))
        XCTAssertFalse(w.registered)
    }

    func testT5_aDescriptorAlreadyOnTheDeviceAtLaunchIsTheWalletWhicheverCredentialItNames() async {
        let w = World(probe: [.found(credentialID: credential)], stored: World.descriptor(credentialID: World.otherCredentialID))
        await w.machine.start()
        XCTAssertEqual(w.state, .ready(World.descriptor(credentialID: World.otherCredentialID)))
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 0, "the fast path never asks the probe, so no conflict can arise")
    }

    func testT6_foundWithTheRightCredentialButAWrongAddressIsFatal() async {
        let wrong = World.descriptor(address: World.otherAddress)
        let w = World(probe: [.found(credentialID: credential)], stored: wrong)
        await w.machine.start()
        XCTAssertEqual(w.state, .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .storedDescriptor))
        XCTAssertFalse(w.machine.canSend)
    }

    func testT6_theFastPathChecksTheAddressToo() async {
        let w = World(stored: World.descriptor(address: World.otherAddress))
        await w.machine.start()
        XCTAssertEqual(w.state, .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .storedDescriptor))
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 0)
    }

    func testT7_nothingFoundOffersToCreate() async {
        let w = World(probe: [.none])
        await w.machine.start()
        XCTAssertEqual(w.state, .offerCreate(problem: nil))
    }

    func testT8_aFailedProbeOffersToCreateAndIsLoggedWithoutABanner() async {
        let w = World(probe: [.error("canceled: no credential available, or the user closed the sheet")])
        await w.machine.start()
        XCTAssertEqual(w.state, .offerCreate(problem: nil), "no banner")
        XCTAssertTrue(w.logText.contains("probe failed"))
        XCTAssertTrue(w.logText.contains("canceled"))
    }

    // MARK: Waiting for iCloud (T9 to T12, T30)

    func testT9_theDescriptorArrivesOnTheThirdRetry() async {
        let w = World(probe: [.found(credentialID: credential)])
        // Loads: 1 = fast path, 2 = after the probe, 3 to 7 = after each wait. It arrives on the 5th.
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 5 { store.stored.withLock { $0 = World.descriptor() } } } }
        await w.machine.start()
        XCTAssertEqual(w.state, .ready(valid))
        XCTAssertEqual(w.sleptSeconds, [1, 2, 4])
        XCTAssertFalse(w.history.contains(.waitingForICloud(credentialID: credential, stalled: true)))
    }

    func testT10_theWaitIsOneTwoFourEightFifteenSecondsThenStalled() async {
        let w = World(probe: [.found(credentialID: credential)])
        await w.machine.start()
        XCTAssertEqual(w.sleptSeconds, [1, 2, 4, 8, 15])
        XCTAssertEqual(w.sleptSeconds.reduce(0, +), 30)
        XCTAssertEqual(w.state, .waitingForICloud(credentialID: credential, stalled: true))
        XCTAssertEqual(w.store.loadCalls.withLock { $0 }, 2 + 5, "fast path, after the probe, and once after each wait")
    }

    func testT11_aDescriptorForAnotherCredentialArrivingLaterIsAConflict() async {
        let w = World(probe: [.found(credentialID: credential)])
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 4 { store.stored.withLock { $0 = World.descriptor(credentialID: World.otherCredentialID) } } } }
        await w.machine.start()
        XCTAssertEqual(w.state, .descriptorConflict(foundCredentialID: credential, storedCredentialID: World.otherCredentialID))
        XCTAssertEqual(w.sleptSeconds, [1, 2])
    }

    func testT12_aDescriptorWithAWrongAddressArrivingLaterIsFatal() async {
        let w = World(probe: [.found(credentialID: credential)])
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 3 { store.stored.withLock { $0 = World.descriptor(address: World.otherAddress) } } } }
        await w.machine.start()
        XCTAssertEqual(w.state, .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .storedDescriptor))
    }

    func testT30_retryOnTheStalledScreenLooksAgainWithoutTheProbeAndRestartsTheWindow() async {
        let w = World(probe: [.found(credentialID: credential)])
        await w.machine.start()
        XCTAssertEqual(w.state, .waitingForICloud(credentialID: credential, stalled: true))
        w.store.stored.withLock { $0 = nil }
        w.store.beforeLoad.withLock { $0 = { call, store in if call == 9 { store.stored.withLock { $0 = World.descriptor() } } } }
        await w.machine.retry()
        XCTAssertEqual(w.state, .ready(valid), "arrived on the second look of the new window")
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 1, "no second passkey sheet")
        XCTAssertEqual(w.sleptSeconds, [1, 2, 4, 8, 15, 1, 2])
        XCTAssertFalse(w.registered)
    }

    func testT30_aRetryThatFindsNothingStallsAgain() async {
        let w = World(probe: [.found(credentialID: credential)])
        await w.machine.start()
        await w.machine.retry()
        XCTAssertEqual(w.state, .waitingForICloud(credentialID: credential, stalled: true))
        XCTAssertEqual(w.sleptSeconds.count, 10)
    }

    // MARK: Creating (T13 to T20)

    func testT13_T14_tappingCreateRegistersOnceAndGoesOnToDerivingAndSaving() async {
        let w = await World.offering()
        await w.machine.createWallet()
        XCTAssertEqual(w.history, [.launching, .probing, .offerCreate(problem: nil), .registering, .derivingAddress, .savingDescriptor, .askName])
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 1)
    }

    func testT15_cancellingTheSheetIsNotAnErrorAndWritesNothing() async {
        let w = await World.offering(registrar: [.failure(.userCancelled)])
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .offerCreate(problem: nil), "no banner")
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 0, "no descriptor written")
        XCTAssertNil(w.store.stored.withLock { $0 })
        XCTAssertEqual(w.deriver.deriveCalls.withLock { $0 }, 0)
        XCTAssertEqual(w.deriver.crossCheckCalls.withLock { $0 }, 0)
    }

    func testT15_afterACancelTheUserCanTryAgain() async {
        let w = await World.offering(registrar: [.failure(.userCancelled), .success(World.registration)])
        await w.machine.createWallet()
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .askName)
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 2)
    }

    func testT16_T19_iCloudKeychainOffShowsHelpAndRetryChecksForAWalletAgain() async {
        let w = await World.offering(registrar: [.failure(.keychainUnavailable)])
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .iCloudKeychainOff)
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 0)
        await w.machine.retry()
        XCTAssertEqual(w.state, .offerCreate(problem: nil))
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 2, "retry goes back through the probe, not straight to creation")
    }

    func testT17_T20_noPasscodeShowsHelpAndRetryChecksForAWalletAgain() async {
        let w = await World.offering(registrar: [.failure(.noPasscode)])
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .passcodeRequired)
        await w.machine.retry()
        XCTAssertEqual(w.state, .offerCreate(problem: nil))
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 2)
    }

    func testT19_turningICloudKeychainOnCanBringTheExistingWalletInAndNothingIsCreated() async {
        let w = World(probe: [.none, .found(credentialID: credential)], registrar: [.failure(.keychainUnavailable)])
        await w.machine.start()
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .iCloudKeychainOff)
        w.store.stored.withLock { $0 = World.descriptor() }
        await w.machine.retry()
        XCTAssertEqual(w.state, .ready(valid))
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 1, "the one failed attempt; no second wallet")
    }

    func testT18_anyOtherRegistrationErrorOffersCreateWithAShortMessage() async {
        let w = await World.offering(registrar: [.failure(.other("ASAuthorizationError 1004: the operation couldn't be completed (secret detail)"))])
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .offerCreate(problem: .registrationFailed("Couldn't create your wallet. Please try again.")))
        XCTAssertTrue(w.logText.contains("secret detail"), "the detail goes to the log")
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 0)
    }

    func testT18_aRegistrationThatReturnsAnUnusableKeyIsTreatedAsAFailure() async {
        let bad = PasskeyRegistration(credentialID: World.credentialID, publicKey65: Data(repeating: 4, count: 64))
        let w = await World.offering(registrar: [.success(bad)])
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .offerCreate(problem: .registrationFailed("Couldn't create your wallet. Please try again.")))
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 0)
    }

    // MARK: Deriving and saving (T21 to T26)

    func testT21_theDescriptorHoldsTheLocallyDerivedAddressAndTheCrossCheckStarts() async {
        let w = await World.atAskName()
        let saved = w.store.stored.withLock { $0 }
        XCTAssertEqual(saved, World.descriptor())
        XCTAssertEqual(saved?.cAddress, World.address)
        XCTAssertEqual(saved?.network, "testnet")
        XCTAssertEqual(saved?.createdAt, World.now)
        XCTAssertEqual(saved?.credentialID, World.credentialID)
        XCTAssertEqual(saved?.publicKey65, World.publicKey65)
        await w.machine.settle()
        XCTAssertEqual(w.deriver.crossCheckCalls.withLock { $0 }, 1)
        XCTAssertEqual(w.machine.crossCheck, .matched)
    }

    func testT22_T23_aFailedDerivationOffersRetryAndDoesNotRegisterAgain() async {
        let w = await World.offering()
        w.deriver.deriveFailures.withLock { $0 = 1 }
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .derivationFailed)
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 0)
        await w.machine.retry()
        XCTAssertEqual(w.state, .askName)
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 1, "the passkey that exists is reused")
        XCTAssertEqual(w.store.stored.withLock { $0 }, World.descriptor())
    }

    func testT24_savedMeansAskName() async {
        let w = await World.atAskName()
        XCTAssertEqual(w.state, .askName)
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 1)
    }

    func testT25_T26_aFailedSaveKeepsTheWalletInMemoryAndRetrySavesIt() async {
        let w = await World.offering()
        w.store.saveFailures.withLock { $0 = [.keychain(-25299)] }
        await w.machine.createWallet()
        XCTAssertEqual(w.state, .saveFailed)
        XCTAssertNil(w.store.stored.withLock { $0 })
        await w.machine.retry()
        XCTAssertEqual(w.state, .askName)
        XCTAssertEqual(w.store.stored.withLock { $0 }, World.descriptor())
        XCTAssertEqual(w.registrar.calls.withLock { $0 }, 1)
        XCTAssertEqual(w.store.saveCalls.withLock { $0 }, 2)
    }

    func testT25_aSaveThatKeepsFailingStaysOnSaveFailed() async {
        let w = await World.offering()
        w.store.saveFailures.withLock { $0 = [.keychain(-1), .keychain(-1)] }
        await w.machine.createWallet()
        await w.machine.retry()
        XCTAssertEqual(w.state, .saveFailed)
    }

    // MARK: The name (T27)

    func testT27_aNameIsTrimmedSavedAndShown() async {
        let w = await World.atAskName()
        w.machine.submitName("  Maya \n")
        XCTAssertEqual(w.state, .ready(World.descriptor()))
        XCTAssertEqual(w.profile.name.withLock { $0 }, "Maya")
        XCTAssertEqual(w.machine.displayName, "Maya")
    }

    func testT27_skippingStoresNothing() async {
        let w = await World.atAskName()
        w.machine.skipName()
        XCTAssertEqual(w.state, .ready(World.descriptor()))
        XCTAssertNil(w.profile.name.withLock { $0 })
        XCTAssertNil(w.machine.displayName)
    }

    func testT27_aNameOfOnlySpacesIsASkip() async {
        let w = await World.atAskName()
        w.machine.submitName("   \n\t ")
        XCTAssertTrue(w.state.isReady)
        XCTAssertNil(w.profile.name.withLock { $0 })
    }

    func testT27_aVeryLongNameIsCutNotRefused() async {
        let w = await World.atAskName()
        w.machine.submitName(String(repeating: "é", count: 100))
        XCTAssertEqual(w.profile.name.withLock { $0 }?.count, 40)
        XCTAssertTrue(w.state.isReady)
    }

    // MARK: The relay cross-check (T28)

    private func mismatch(from state: @MainActor (World) async -> Void, expectState: @MainActor (OnboardingState) -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        let w = World(registrar: [.success(World.registration)], crossCheck: .mismatch(relay: World.otherAddress))
        let gate = Gate()
        w.deriver.crossCheckGate.withLock { $0 = gate }
        await w.machine.start()
        await state(w)
        XCTAssertTrue(expectState(w.state), "precondition: \(w.state)", file: file, line: line)
        gate.open()
        await w.machine.settle()
        XCTAssertEqual(w.state, .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .relay), file: file, line: line)
        XCTAssertEqual(w.machine.crossCheck, .mismatched, file: file, line: line)
        XCTAssertFalse(w.machine.canSend, file: file, line: line)
    }

    func testT28_aMismatchWhileSavingBlocksEverything() async {
        let w = World(registrar: [.success(World.registration)], crossCheck: .mismatch(relay: World.otherAddress))
        let saveGate = Gate()
        w.store.saveGate.withLock { $0 = saveGate }
        await w.machine.start()
        let creating = Task { await w.machine.createWallet() }
        await w.waitUntil { w.state == .savingDescriptor }
        await w.machine.settle()
        XCTAssertEqual(w.state, .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .relay))
        saveGate.open()
        await creating.value
        XCTAssertTrue(w.state.isFatal, "finishing the save does not move the machine on")
        XCTAssertFalse(w.everWas { $0 == .askName || $0.isReady })
    }

    func testT28_aMismatchOnTheNameQuestionBlocksReady() async {
        await mismatch(from: { await $0.machine.createWallet() }, expectState: { $0 == .askName })
    }

    func testT28_aMismatchAfterASaveFailureBlocksTheRetry() async {
        await mismatch(
            from: { w in
                w.store.saveFailures.withLock { $0 = [.keychain(-1)] }
                await w.machine.createWallet()
            },
            expectState: { $0 == .saveFailed })
    }

    func testT28_aMismatchAfterReadyBlocksSending() async {
        await mismatch(
            from: { w in
                await w.machine.createWallet()
                w.machine.skipName()
            },
            expectState: { $0.isReady })
    }

    func testT28_aMismatchBlocksReadyForAnExistingWalletToo() async {
        let w = World(stored: valid, crossCheck: .mismatch(relay: World.otherAddress))
        await w.machine.start()
        await w.machine.settle()
        XCTAssertEqual(w.history, [.launching, .ready(valid), .fatalAddressMismatch(local: World.address, other: World.otherAddress, source: .relay)])
        XCTAssertFalse(w.machine.canSend)
    }

    func testT28_aMismatchThatArrivesAfterTheWholeFlowCannotBeUndoneByTheName() async {
        let w = await World.atAskName(crossCheck: .mismatch(relay: World.otherAddress))
        await w.machine.settle()
        XCTAssertTrue(w.state.isFatal)
        w.machine.submitName("Maya")
        XCTAssertTrue(w.state.isFatal, "the name step is gone")
        XCTAssertNil(w.profile.name.withLock { $0 })
    }

    func testAnUnavailableRelayIsNotAMismatch() async {
        let w = World(stored: valid, crossCheck: .unavailable("offline"))
        await w.machine.start()
        await w.machine.settle()
        XCTAssertEqual(w.state, .ready(valid))
        XCTAssertEqual(w.machine.crossCheck, .unavailable("offline"))
        XCTAssertTrue(w.machine.canSend)
        XCTAssertTrue(w.logText.contains("unavailable"))

        w.deriver.crossCheckResult.withLock { $0 = .match }
        await w.machine.retryCrossCheck()
        XCTAssertEqual(w.machine.crossCheck, .matched)
    }

    func testARetriedCrossCheckThatNowDisagreesBlocksSending() async {
        let w = World(stored: valid, crossCheck: .unavailable("offline"))
        await w.machine.start()
        await w.machine.settle()
        w.deriver.crossCheckResult.withLock { $0 = .mismatch(relay: World.otherAddress) }
        await w.machine.retryCrossCheck()
        XCTAssertTrue(w.state.isFatal)
        XCTAssertFalse(w.machine.canSend)
    }

    // MARK: Try again after a conflict (T29)

    func testT29_tryAgainOnAConflictChecksTheProbeAgain() async {
        let w = World(probe: [.found(credentialID: credential), .found(credentialID: credential)])
        w.store.beforeLoad.withLock { $0 = { call, store in if call >= 2 { store.stored.withLock { $0 = World.descriptor(credentialID: World.otherCredentialID) } } } }
        await w.machine.start()
        XCTAssertTrue(w.state.isConflict)
        await w.machine.retry()
        XCTAssertTrue(w.state.isConflict, "still the same conflict")
        XCTAssertEqual(w.probe.calls.withLock { $0 }, 2)
        XCTAssertFalse(w.registered)
    }

    func testT29_theConflictClearsWhenTheStoredDescriptorIsTheFoundCredentialsOnRetry() async {
        let w = World(probe: [.found(credentialID: credential), .found(credentialID: credential)])
        w.store.beforeLoad.withLock { $0 = { call, store in
            if call == 2 { store.stored.withLock { $0 = World.descriptor(credentialID: World.otherCredentialID) } }
            if call == 3 { store.stored.withLock { $0 = World.descriptor() } }
        } }
        await w.machine.start()
        XCTAssertTrue(w.state.isConflict)
        await w.machine.retry()
        XCTAssertEqual(w.state, .ready(valid))
    }
}
