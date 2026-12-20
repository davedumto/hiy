import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private final class FakeDirectory: DirectoryService, @unchecked Sendable {
    private let lock = NSLock()
    var tags: [String: StellarAddress] = [:]
    var own: String?
    var reserveResult: Result<String, DirectoryFailure> = .success("kemi")
    var changeResult: Result<String, DirectoryFailure> = .success("kemi2")
    var testMoney: Result<USDCAmount, any Error> = .success(try! USDCAmount(parsing: "20"))
    var lookupFails = false
    private(set) var lookups: [String] = []
    private(set) var reserved: [String] = []
    private(set) var changed: [String] = []
    private(set) var testMoneyCalls = 0
    private(set) var registerCalls = 0
    var registerFails = false
    var ownTagFails = false

    func lookup(tag: String) async throws -> TagMatch? {
        let (fails, found) = lock.withLock { lookups.append(tag); return (lookupFails, tags[tag]) }
        if fails { throw URLError(.notConnectedToInternet) }
        return found.map { TagMatch(tag: tag, address: $0) }
    }
    func ownTag() async throws -> String? {
        let (own, fails) = lock.withLock { (own, ownTagFails) }
        if fails { throw URLError(.notConnectedToInternet) }
        return own
    }
    func register() async throws {
        let fails = lock.withLock { registerCalls += 1; return registerFails }
        if fails { throw URLError(.notConnectedToInternet) }
    }
    func reserve(tag: String) async throws(DirectoryFailure) -> String {
        let result = lock.withLock { reserved.append(tag); return reserveResult }
        return try result.get()
    }
    func change(tag: String) async throws(DirectoryFailure) -> String {
        let result = lock.withLock { changed.append(tag); return changeResult }
        return try result.get()
    }
    func requestTestMoney() async throws -> USDCAmount {
        let result = lock.withLock { testMoneyCalls += 1; return testMoney }
        return try result.get()
    }
}

private struct DirBalance: BalanceReading {
    let value: Locked<USDCAmount>
    func balance(of holder: StellarAddress) async throws -> USDCAmount { value.withLock { $0 } }
}

@MainActor
final class AppModelDirectoryTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private let ama = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xBB, count: 32))
    private let amaNew = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xCC, count: 32))
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation

    private struct Rig {
        let model: AppModel
        let directory: FakeDirectory
        let prefs: MemoryPreferences
        let faces: MemoryFaces
        let balance: Locked<USDCAmount>
        let machine: OnboardingMachine
    }

    private func rig(done: Bool = false, faces: [Face] = [], ready: Bool = true, remembered: String? = nil) async throws -> Rig {
        let descriptor = try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: ready ? .found(credentialID: Data([1, 2, 3])) : .none), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(ready ? descriptor : nil), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let directory = FakeDirectory()
        let prefs = MemoryPreferences([PrefKey.tagStepDone: done], strings: remembered.map { [PrefKey.rememberedTag(for: me.string): $0] } ?? [:])
        let store = MemoryFaces(faces)
        let balance = Locked(try USDCAmount(parsing: "0"))
        let model = AppModel(machine: machine, services: MacServices(
            balance: DirBalance(value: balance), makeSendService: { _ in NoSend() }, makeDirectory: { _ in directory }, preferences: prefs, faces: store,
            copyToPasteboard: { _ in }, openSystemSettings: {}, readyScreenDuration: .zero))
        return Rig(model: model, directory: directory, prefs: prefs, faces: store, balance: balance, machine: machine)
    }

    private func face(tag: String? = "ama", address: StellarAddress? = nil, phone: String? = nil, name: String = "Ama") -> Face {
        Face(id: "face-\(name)", name: name, tintKey: "Ama", tag: tag, address: (address ?? ama).string, phone: phone)
    }

    // MARK: The tag step

    func testTheTagStepShowsForAReadyWalletUntilItIsDone() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.showsTagStep)
        r.model.skipTagStep()
        XCTAssertFalse(r.model.showsTagStep)
        XCTAssertTrue(r.prefs.bool(PrefKey.tagStepDone), "remembered for the next launch")
    }

    func testTheTagStepIsNotShownAgainOnceDoneOrBeforeAWalletExists() async throws {
        let done = try await rig(done: true)
        XCTAssertFalse(done.model.showsTagStep)
        let none = try await rig(ready: false)
        XCTAssertFalse(none.model.showsTagStep, "no wallet, no tag step")
    }

    func testReservingATagDoneIsTheEndOfTheStep() async throws {
        let r = try await rig()
        r.model.reserveTag("@Kemi")
        await r.model.waitForTag()
        XCTAssertEqual(r.directory.reserved, ["@Kemi"])
        XCTAssertEqual(r.model.myTag, "kemi")
        XCTAssertEqual(r.model.tagStatus, .idle)
        XCTAssertFalse(r.model.showsTagStep)
        XCTAssertTrue(r.prefs.bool(PrefKey.tagStepDone))
    }

    func testATakenTagKeepsTheStepAndSaysSo() async throws {
        let r = try await rig()
        r.directory.reserveResult = .failure(.taken("kemi"))
        r.model.reserveTag("kemi")
        await r.model.waitForTag()
        guard case .failed(let message) = r.model.tagStatus else { return XCTFail("\(r.model.tagStatus)") }
        XCTAssertTrue(message.hasPrefix("@kemi is taken. Try @kemi"), message)
        XCTAssertTrue(r.model.showsTagStep)
        XCTAssertNil(r.model.myTag)
    }

    func testABadTagNeverReachesTheDirectory() async throws {
        let r = try await rig()
        r.model.reserveTag("no")
        await r.model.waitForTag()
        XCTAssertTrue(r.directory.reserved.isEmpty)
        XCTAssertEqual(r.model.tagStatus, .failed(DirectoryFailure.invalid.message))
    }

    func testACancelledTouchIDIsNotAnError() async throws {
        let r = try await rig()
        r.directory.reserveResult = .failure(.cancelled)
        r.model.reserveTag("kemi")
        await r.model.waitForTag()
        XCTAssertEqual(r.model.tagStatus, .idle)
        XCTAssertTrue(r.model.showsTagStep)
    }

    func testEveryFailureHasWordsAPersonCanRead() {
        for failure: DirectoryFailure in [.invalid, .taken("kemi"), .reserved, .alreadyHasTag, .changeLater, .tooMany, .offline, .cancelled, .other] {
            XCTAssertFalse(failure.message.isEmpty)
            XCTAssertFalse(failure.message.contains("{"), "an unfilled placeholder in \(failure)")
        }
    }

    func testAWalletThatAlreadyHasATagSkipsTheStep() async throws {
        let r = try await rig()
        r.directory.own = "already"
        await r.model.onboardingStateChanged(from: .launching, to: r.machine.state)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(r.model.myTag, "already")
        XCTAssertFalse(r.model.showsTagStep)
    }

    // MARK: Reconnecting a wallet the relay does not know

    private func launch(_ r: Rig) async {
        await r.model.onboardingStateChanged(from: .launching, to: r.machine.state)
        await r.model.waitForTag()
    }

    private func remembered(_ r: Rig) -> String? { r.prefs.string(PrefKey.rememberedTag(for: me.string)) }

    func testAWalletTheRelayLostIsRegisteredAndItsRememberedTagIsReservedAgain() async throws {
        let r = try await rig(done: true, remembered: "kemi")
        r.directory.own = nil
        r.directory.reserveResult = .success("kemi")
        await launch(r)
        XCTAssertEqual(r.directory.registerCalls, 1, "the relay is told the wallet exists")
        XCTAssertEqual(r.directory.reserved, ["kemi"], "the remembered tag, once")
        XCTAssertEqual(r.model.myTag, "kemi")
        XCTAssertFalse(r.model.showsTagStep)
        XCTAssertEqual(remembered(r), "kemi")
        XCTAssertNotNil(r.model.descriptor, "the same wallet; no second one was made")
    }

    func testARelayThatStillHasTheTagIsNotAskedToReserveIt() async throws {
        let r = try await rig(done: true, remembered: "old")
        r.directory.own = "kemi"
        await launch(r)
        XCTAssertEqual(r.directory.registerCalls, 1)
        XCTAssertEqual(r.directory.reserved, [])
        XCTAssertEqual(r.model.myTag, "kemi")
        XCTAssertEqual(remembered(r), "kemi", "what the relay says wins")
    }

    func testATagTakenMeanwhileIsDroppedAndTheTagStepIsOfferedAgainWithTheSameWallet() async throws {
        let r = try await rig(done: true, remembered: "kemi")
        r.directory.reserveResult = .failure(.taken("kemi"))
        await launch(r)
        XCTAssertNil(r.model.myTag)
        XCTAssertNil(remembered(r))
        XCTAssertTrue(r.model.showsTagStep, "choose another tag; the wallet is the same")
        XCTAssertFalse(r.prefs.bool(PrefKey.tagStepDone))
        XCTAssertNotNil(r.model.descriptor)
    }

    func testCancellingTouchIDKeepsTheRememberedTagForTheNextLaunch() async throws {
        let r = try await rig(done: true, remembered: "kemi")
        r.directory.reserveResult = .failure(.cancelled)
        await launch(r)
        XCTAssertNil(r.model.myTag)
        XCTAssertEqual(remembered(r), "kemi")
        XCTAssertFalse(r.model.showsTagStep, "nothing is shown for a cancelled prompt")
    }

    func testOfflineChangesNothingAndNeverReservesBlind() async throws {
        let r = try await rig(done: true, remembered: "kemi")
        r.directory.registerFails = true
        r.directory.ownTagFails = true
        await launch(r)
        XCTAssertEqual(r.directory.reserved, [], "not knowing is not the same as the relay having no tag")
        XCTAssertEqual(remembered(r), "kemi")
        XCTAssertNil(r.model.myTag)
    }

    func testAFailedRegistrationDoesNotStopTheTagLookup() async throws {
        let r = try await rig(done: true)
        r.directory.registerFails = true
        r.directory.own = "kemi"
        await launch(r)
        XCTAssertEqual(r.model.myTag, "kemi")
    }

    func testNothingRememberedAndNothingOnTheRelayReservesNothing() async throws {
        let r = try await rig(done: true)
        await launch(r)
        XCTAssertEqual(r.directory.registerCalls, 1)
        XCTAssertEqual(r.directory.reserved, [])
        XCTAssertNil(r.model.myTag)
    }

    func testAWalletOnlyReservesItsOwnRememberedTag() async throws {
        let r = try await rig(done: true, remembered: "kemi")
        r.prefs.setString("someone-elses", for: PrefKey.rememberedTag(for: ama.string))
        r.directory.reserveResult = .success("kemi")
        await launch(r)
        XCTAssertEqual(r.directory.reserved, ["kemi"])
    }

    func testReservingOrChangingATagRemembersIt() async throws {
        let r = try await rig()
        r.model.reserveTag("@Kemi")
        await r.model.waitForTag()
        XCTAssertEqual(remembered(r), "kemi")
        r.model.changeTag("kemi2")
        await r.model.waitForTag()
        XCTAssertEqual(remembered(r), "kemi2")
    }

    // MARK: hiy:// links

    private func openLink(_ r: Rig, _ text: String) async { await r.model.open(URL(string: text)!) }

    func testASendLinkOpensTheAmountSheetFilledInAndSendsNothing() async throws {
        let r = try await rig(done: true)
        r.directory.tags["ama"] = ama
        await openLink(r, "hiy://send?to=@ama&amount=12.50&reason=Dinner")
        XCTAssertEqual(r.model.path.last, .send)
        let flow = try XCTUnwrap(r.model.send)
        XCTAssertEqual(flow.recipient.tag, "ama")
        XCTAssertEqual(flow.mode, .hiy)
        XCTAssertEqual(flow.entry.text, "12.50")
        XCTAssertEqual(flow.reason, "Dinner")
        XCTAssertEqual(flow.step, .amount, "still the first screen: nothing was reviewed or confirmed")
    }

    func testAnAskLinkOpensTheSheetInAskMode() async throws {
        let r = try await rig(done: true)
        r.directory.tags["ama"] = ama
        await openLink(r, "hiy://ask?from=ama&amount=3")
        let flow = try XCTUnwrap(r.model.send)
        XCTAssertEqual(flow.mode, .ask)
        XCTAssertEqual(flow.entry.text, "3")
    }

    func testALinkToAnUnknownTagOrAFailedLookupOpensTheWhoScreen() async throws {
        let r = try await rig(done: true)
        await openLink(r, "hiy://send?to=nobody&amount=5")
        XCTAssertEqual(r.model.path.last, .choosePayee)
        XCTAssertNil(r.model.send)
        let offline = try await rig(done: true)
        offline.directory.lookupFails = true
        await openLink(offline, "hiy://send?to=ama")
        XCTAssertEqual(offline.model.path.last, .choosePayee)
    }

    func testALinkThatIsNotOursIsIgnored() async throws {
        let r = try await rig(done: true)
        await openLink(r, "https://example.com/send?to=ama")
        await openLink(r, "hiy://nonsense")
        XCTAssertTrue(r.model.path.isEmpty)
        XCTAssertNil(r.model.send)
    }

    func testALinkThatArrivesBeforeTheWalletIsReadyWaitsForIt() async throws {
        let r = try await rig(done: true, ready: false)
        r.directory.tags["ama"] = ama
        await openLink(r, "hiy://send?to=ama&amount=4")
        XCTAssertNil(r.model.send, "no wallet, nothing opens")
        XCTAssertNotNil(r.model.pendingLink)
    }

    func testALinkNeverOverwritesWhatThePersonHasAlreadyTyped() async throws {
        let r = try await rig(done: true)
        r.directory.tags["ama"] = ama
        await openLink(r, "hiy://send?to=ama&amount=5&reason=First")
        let flow = try XCTUnwrap(r.model.send)
        flow.entry.press(.digit(9))
        // A second link while the sheet is open starts the sheet for that link; it does not append to the first.
        await openLink(r, "hiy://send?to=ama&amount=7")
        XCTAssertNotEqual(r.model.send?.entry.text, "57")
    }

    func testChangingATag() async throws {
        let r = try await rig(done: true)
        r.model.changeTag("kemi2")
        await r.model.waitForTag()
        XCTAssertEqual(r.model.myTag, "kemi2")
        r.directory.changeResult = .failure(.changeLater)
        r.model.changeTag("kemi3")
        await r.model.waitForTag()
        XCTAssertEqual(r.model.tagStatus, .failed(DirectoryFailure.changeLater.message))
        XCTAssertEqual(r.model.myTag, "kemi2", "a refused change keeps the old tag")
    }

    // MARK: Test money

    func testANewWalletGetsTestMoneyOnceAndTheBalanceIsReadAgain() async throws {
        let r = try await rig()
        r.balance.withLock { $0 = try! USDCAmount(parsing: "20") }
        await r.model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        await r.model.waitForTestMoney()
        await r.model.waitForBalance()
        XCTAssertEqual(r.model.testMoney, .received(try USDCAmount(parsing: "20")))
        XCTAssertEqual(r.directory.testMoneyCalls, 1)
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$20.00")
        await r.model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        await r.model.waitForTestMoney()
        XCTAssertEqual(r.directory.testMoneyCalls, 1, "once")
    }

    func testAWalletThatAlreadyExistedIsNotGivenTestMoney() async throws {
        let r = try await rig()
        await r.model.onboardingStateChanged(from: .launching, to: .ready(r.machine.state.descriptor!))
        await r.model.waitForTestMoney()
        XCTAssertEqual(r.directory.testMoneyCalls, 0)
        XCTAssertEqual(r.model.testMoney, .notAsked)
    }

    func testARefusedFaucetIsNotAnError() async throws {
        let r = try await rig()
        r.directory.testMoney = .failure(DirectoryFailure.other)
        await r.model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        await r.model.waitForTestMoney()
        XCTAssertEqual(r.model.testMoney, .unavailable)
    }

    // MARK: Search

    func testATagIsLookedUpExactlyAndFound() async throws {
        let r = try await rig()
        r.directory.tags["ama"] = ama
        let results = await r.model.recipients(matching: "@Ama")
        XCTAssertEqual(r.directory.lookups, ["ama"])
        XCTAssertEqual(results.tagged?.address, ama)
        XCTAssertEqual(results.tagged?.tag, "ama")
        XCTAssertEqual(results.tagged?.name, "@ama")
        XCTAssertTrue(results.tagged?.isOnHiy ?? false)
        XCTAssertNil(results.tagNotFound)
    }

    func testAKnownFaceKeepsItsNameWhenFoundByTag() async throws {
        let r = try await rig(faces: [face()])
        r.directory.tags["ama"] = ama
        let results = await r.model.recipients(matching: "@ama")
        XCTAssertEqual(results.tagged?.name, "Ama")
        XCTAssertEqual(results.tagged?.id, "face-Ama")
    }

    func testAnUnknownTagIsSaidSoAndAnOfflineLookupIsNotTheSameThing() async throws {
        let r = try await rig()
        let none = await r.model.recipients(matching: "@nobody")
        XCTAssertEqual(none.tagNotFound, "nobody")
        XCTAssertFalse(none.lookupFailed)
        r.directory.lookupFails = true
        let offline = await r.model.recipients(matching: "@nobody")
        XCTAssertNil(offline.tagNotFound, "offline is not 'nobody has it'")
        XCTAssertTrue(offline.lookupFailed)
    }

    func testOnlyATagReachesTheDirectory() async throws {
        let r = try await rig(faces: [face()])
        for text in ["", "ama", "Am", "+2348012345678", "kemi_01", "@", "@a"] { _ = await r.model.recipients(matching: text) }
        XCTAssertTrue(r.directory.lookups.isEmpty, "\(r.directory.lookups)")
    }

    func testAPhoneNumberInFullBecomesARecipientWhoIsNotOnHiy() async throws {
        let r = try await rig()
        let results = await r.model.recipients(matching: "+234 801 234 5678")
        XCTAssertEqual(results.phone?.phone, "+2348012345678")
        XCTAssertEqual(results.phone?.route, .phone("+2348012345678"))
        XCTAssertTrue(results.phone?.route?.usesEscrow ?? false)
    }

    func testWhatIsNotAFullPhoneNumberIsNotOne() {
        for text in ["", "0801 234 5678", "+0123456789", "+23480", "+234801234567890123", "+234abc5678901", "ama", "@ama"] {
            XCTAssertNil(AppModel.phoneNumber(text), text)
        }
        XCTAssertEqual(AppModel.phoneNumber("+1 (415) 555-0100"), "+14155550100")
    }

    func testFacesAreFoundByNameTagOrPhone() async throws {
        let r = try await rig(faces: [face(), face(tag: nil, phone: "+2348011112222", name: "Tobi")])
        XCTAssertEqual(r.model.faces(matching: "am").map(\.name), ["Ama"])
        XCTAssertEqual(r.model.faces(matching: "@ama").map(\.name), ["Ama"])
        XCTAssertEqual(r.model.faces(matching: "+234801").map(\.name), ["Tobi"])
        XCTAssertEqual(r.model.faces(matching: "").count, 2)
        XCTAssertTrue(r.model.faces(matching: "zzz").isEmpty)
    }

    // MARK: Faces and the change of wallet

    func testAFaceIsSavedWhenAHiyToThemStartsAndNotDuplicated() async throws {
        let r = try await rig()
        let person = Person(id: "tag-ama", name: "@ama", tintKey: "Cash", address: ama, isOnHiy: true, tag: "ama")
        r.model.saveFace(person)
        r.model.saveFace(person)
        XCTAssertEqual(r.model.faces.count, 1)
        XCTAssertEqual(r.faces.load(), r.model.faces, "kept on this Mac")
        XCTAssertEqual(r.model.faces[0].tag, "ama")
        XCTAssertEqual(r.model.faces[0].address, ama.string)
    }

    func testAFaceThatLaterGetsATagIsTheSameFace() async throws {
        let r = try await rig()
        r.model.saveFace(Person(id: "phone-1", name: "Tobi", tintKey: "Tobi", address: nil, phone: "+2348011112222"))
        r.model.saveFace(Person(id: "tag-tobi", name: "@tobi", tintKey: "Cash", address: ama, phone: "+2348011112222", isOnHiy: true, tag: "tobi"))
        XCTAssertEqual(r.model.faces.count, 1, "found again by phone")
        XCTAssertEqual(r.model.faces[0].name, "Tobi", "the name the person gave is kept")
        XCTAssertEqual(r.model.faces[0].tag, "tobi")
    }

    func testAPastedAddressIsNeverRemembered() async throws {
        let r = try await rig()
        r.model.saveFace(Person(id: "pasted-\(ama.string)", name: "CAB…", tintKey: "Cash", address: ama))
        XCTAssertTrue(r.model.faces.isEmpty)
    }

    func testAFaceWhoseTagNowPointsElsewhereBlocksTheHiyUntilConfirmed() async throws {
        let r = try await rig(faces: [face()])
        r.directory.tags["ama"] = amaNew
        let person = face().person()
        await r.model.chooseRecipient(person)
        XCTAssertNil(r.model.send, "nothing is sent while the warning is up")
        let change = try XCTUnwrap(r.model.addressChange)
        XCTAssertEqual(change.person.address, amaNew)
        XCTAssertEqual(change.face.address, ama.string)

        r.model.cancelAddressChange()
        XCTAssertNil(r.model.addressChange)
        XCTAssertNil(r.model.send)
        XCTAssertEqual(r.model.faces[0].address, ama.string, "cancelling keeps the old wallet")

        await r.model.chooseRecipient(person)
        r.model.confirmAddressChange()
        XCTAssertNotNil(r.model.send, "after the warning the hiy goes on")
        XCTAssertEqual(r.model.send?.recipient.address, amaNew)
        XCTAssertEqual(r.model.faces[0].address, amaNew.string, "the face now has the new wallet")
        XCTAssertNil(r.model.addressChange)
    }

    func testAFaceWhoseTagIsUnchangedGoesStraightToTheAmount() async throws {
        let r = try await rig(faces: [face()])
        r.directory.tags["ama"] = ama
        await r.model.chooseRecipient(face().person())
        XCTAssertNil(r.model.addressChange)
        XCTAssertNotNil(r.model.send)
    }

    func testAnOfflineLookupDoesNotBlockAFaceYouAlreadyKnow() async throws {
        let r = try await rig(faces: [face()])
        r.directory.lookupFails = true
        await r.model.chooseRecipient(face().person())
        XCTAssertNil(r.model.addressChange)
        XCTAssertNotNil(r.model.send, "the saved wallet is used")
    }
}
