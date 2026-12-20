import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private final class ListHiys: HiysRepository, @unchecked Sendable {
    private let lock = NSLock()
    private var direct: [DirectHiy] = []
    func setDirect(_ list: [DirectHiy]) { lock.withLock { direct = list } }
    func hiys(for account: StellarAddress) async throws -> [Hiy] { [] }
    func directHiys(for account: StellarAddress) async throws -> [DirectHiy] { lock.withLock { direct } }
    func settle(_ op: SettleOp, claimID: ClaimID, as account: StellarAddress) async throws(SendFailure) {}
    func settleWithPhone(_ op: SettleOp, claimID: ClaimID, phone: String, code: String, as account: StellarAddress) async throws(SendFailure) {}
}

private final class TagDirectory: DirectoryService, @unchecked Sendable {
    private let lock = NSLock()
    var tags: [StellarAddress: String] = [:]
    var failing = false
    private(set) var asked: [StellarAddress] = []
    func lookup(tag: String) async throws -> TagMatch? { nil }
    func ownTag() async throws -> String? { nil }
    func register() async throws {}
    func reserve(tag: String) async throws(DirectoryFailure) -> String { throw .other }
    func change(tag: String) async throws(DirectoryFailure) -> String { throw .other }
    func requestTestMoney() async throws -> USDCAmount { try USDCAmount(parsing: "10") }
    func tag(of account: StellarAddress) async throws -> String? {
        let (fails, tag) = lock.withLock { asked.append(account); return (failing, tags[account]) }
        if fails { throw URLError(.notConnectedToInternet) }
        return tag
    }
}

private struct InboxBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { try USDCAmount(parsing: "0") }
}

@MainActor
final class InboxAndHomeTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private let zoobz = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xBB, count: 32))
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation
    private let t0 = Date(timeIntervalSince1970: 1_797_000_000)

    private struct Rig {
        let model: AppModel
        let hiys: ListHiys
        let directory: TagDirectory
        let prefs: MemoryPreferences
        let faces: MemoryFaces
    }

    private func rig(notes: [String: RecipientNote] = [:], faces: [Face] = [], prefs: MemoryPreferences = MemoryPreferences()) async throws -> Rig {
        let descriptor = try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: t0)
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let hiys = ListHiys(), directory = TagDirectory(), store = MemoryFaces(faces)
        let model = AppModel(machine: machine, services: MacServices(
            balance: InboxBalance(), makeSendService: { _ in NoSend() }, makeHiys: { _ in hiys },
            hiyNotes: MemoryHiyNotes(notes), makeDirectory: { _ in directory }, preferences: prefs, faces: store, now: { [t0] in t0 }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        return Rig(model: model, hiys: hiys, directory: directory, prefs: prefs, faces: store)
    }

    private func direct(_ direction: Hiy.Direction, key: String, from other: StellarAddress? = nil, at: Date? = nil) -> DirectHiy {
        DirectHiy(id: DirectHiy.cardID(forKey: key), direction: direction, counterpart: other ?? zoobz, amount: try! USDCAmount(parsing: "5"), reason: key,
                  createdAt: at ?? t0, settled: true, txHash: String(repeating: "e", count: 64))
    }

    private func note(_ name: String = "Zoobz") -> RecipientNote { RecipientNote(personID: "person-zoobz", name: name, tintKey: "Cash", phone: nil) }

    private func cardReasons(_ model: AppModel, in id: String) -> [String] {
        (model.threads[id] ?? []).compactMap { if case .hiy(let c) = $0 { c.reason } else { nil } }
    }

    // MARK: Hiys received from someone this Mac sent to

    func testAHiyReceivedFromSomeoneIPaidLandsInThatPersonsChat() async throws {
        let r = try await rig(notes: [DirectHiy.cardID(forKey: "sent-1"): note()])
        r.hiys.setDirect([direct(.received, key: "back-1"), direct(.sent, key: "sent-1")])  // newest first, as the relay lists
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.count, 1, "one chat with this person, not one named by a wallet")
        XCTAssertEqual(r.model.hiyConversations[0].title, "Zoobz")
        XCTAssertEqual(Set(cardReasons(r.model, in: r.model.hiyConversations[0].id)), ["sent-1", "back-1"], "what I sent and what I received are in the same thread")
    }

    func testTheOrderTheRelayListsThemInStillMakesOneChat() async throws {
        let r = try await rig(notes: [DirectHiy.cardID(forKey: "sent-1"): note()])
        r.hiys.setDirect([direct(.sent, key: "sent-1"), direct(.received, key: "back-1")])  // the received one is the oldest
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.count, 1)
        XCTAssertEqual(cardReasons(r.model, in: r.model.hiyConversations[0].id).count, 2)
    }

    func testAHiyFromARememberedFaceUsesTheFace() async throws {
        let face = Face(id: "face-z", name: "Zoobz", tintKey: "Cash", tag: "zoobz", address: zoobz.string)
        let r = try await rig(faces: [face])
        r.hiys.setDirect([direct(.received, key: "back-1")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.map(\.title), ["Zoobz"])
        XCTAssertTrue(r.directory.asked.isEmpty, "a name this Mac has is not looked up again")
    }

    func testAStrangerIsNamedByTheirTagAndRemembered() async throws {
        let r = try await rig()
        r.directory.tags[zoobz] = "zoobz"
        r.hiys.setDirect([direct(.received, key: "hello")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.map(\.title), ["@zoobz"], "a tag, never a wallet address")
        XCTAssertEqual(r.faces.load().first?.tag, "zoobz", "remembered, so they are in the person chooser too")
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.directory.asked.count, 1, "asked once")
        XCTAssertEqual(r.model.hiyConversations.count, 1)
    }

    func testAStrangerWithNoTagKeepsTheShortAddressAndIsNotAskedAgain() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.received, key: "hello")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.map(\.title), [Person.known(address: zoobz).name])
        XCTAssertEqual(r.directory.asked.count, 1)
    }

    func testAFailedTagLookupIsRetriedOnTheNextRead() async throws {
        let r = try await rig()
        r.directory.failing = true
        r.hiys.setDirect([direct(.received, key: "hello")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.model.hiyConversations.count, 1, "the hiy still shows while offline")
        r.directory.failing = false
        r.directory.tags[zoobz] = "zoobz"
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertEqual(r.directory.asked.count, 2)
        XCTAssertEqual(r.faces.load().first?.tag, "zoobz")
    }

    // MARK: When a hiy was made

    func testTheRelayStampsADirectHiyInMilliseconds() throws {
        let record = DirectHiyRecord(
            preparedID: "p", idempotencyKey: "k", from: zoobz, to: me, amount: try USDCAmount(parsing: "1"), reason: "", state: .success,
            txHash: String(repeating: "a", count: 64), createdAt: 1_797_775_759_225)
        let hiy = try XCTUnwrap(DirectHiy(record, as: me))
        XCTAssertEqual(hiy.createdAt.timeIntervalSince1970, 1_797_775_759.225, accuracy: 0.001)
    }

    // MARK: Friendbot

    func testTestMoneyIsAFriendbotHiyNotAWallet() async throws {
        let r = try await rig()
        r.model.requestTestMoney()
        await r.model.waitForTestMoney()
        let chat = try XCTUnwrap(r.model.hiyConversations.first { $0.id == "friendbot" })
        XCTAssertEqual(chat.title, "Friendbot")
        let card = try XCTUnwrap((r.model.threads["friendbot"] ?? []).compactMap { if case .hiy(let c) = $0 { c } else { nil } }.first)
        XCTAssertEqual(card.counterpart, "Friendbot")
        XCTAssertEqual(card.amount.dollarsDisplay, "$10.00")
        XCTAssertEqual(card.direction, .received)
        let entry = try XCTUnwrap(r.model.walletHistory.first { $0.title == "From Friendbot" })
        XCTAssertEqual(entry.amountText, "+$10.00")
    }

    func testFriendbotMoneyIsStillThereAfterARestart() async throws {
        let first = try await rig()
        first.model.requestTestMoney()
        await first.model.waitForTestMoney()
        let second = try await rig(prefs: first.prefs)
        second.hiys.setDirect([])
        second.model.refreshHiys(); await second.model.waitForHiys()
        XCTAssertEqual((second.model.threads["friendbot"] ?? []).count, 2, "a day label and the card")
        XCTAssertEqual(second.model.walletHistory.filter { $0.title == "From Friendbot" }.count, 1)
        second.model.refreshHiys(); await second.model.waitForHiys()
        XCTAssertEqual((second.model.threads["friendbot"] ?? []).count, 2, "reading again does not add it twice")
    }

    // MARK: The home screen

    func testTheDropdownOpensOnTheListAndAThreadOnlyAfterOneIsChosen() async throws {
        let r = try await rig()
        r.hiys.setDirect([direct(.received, key: "hello")])
        r.model.refreshHiys(); await r.model.waitForHiys()
        XCTAssertTrue(r.model.showsConversations)
        XCTAssertFalse(r.model.threadOpen, "not somebody's chat")
        r.model.select(r.model.conversations[0])
        XCTAssertTrue(r.model.threadOpen)
        r.model.closeThread()
        XCTAssertFalse(r.model.threadOpen)
    }

    func testTheAskButtonOpensThePersonChooserForAnAsk() async throws {
        let r = try await rig()
        XCTAssertEqual(r.model.payeeMode, .hiy)
        r.model.choosePayee(asking: true)
        XCTAssertEqual(r.model.path.last, .choosePayee)
        XCTAssertEqual(r.model.payeeMode, .ask)
        r.model.pop()
        XCTAssertEqual(r.model.payeeMode, .hiy, "closing the chooser puts it back")
        r.model.choosePayee()
        XCTAssertEqual(r.model.payeeMode, .hiy)
    }

    func testAFreshWalletHasNoSampleChatsOnTheHomeList() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.conversations.isEmpty)
        XCTAssertFalse(r.model.sampleDataOn)
    }
}
