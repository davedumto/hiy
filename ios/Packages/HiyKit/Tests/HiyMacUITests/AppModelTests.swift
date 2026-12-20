import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private struct FakeBalance: BalanceReading {
    let result: Locked<Result<USDCAmount, BalanceError>>
    func balance(of holder: StellarAddress) async throws -> USDCAmount { try result.withLock { try $0.get() } }
}

private actor ScriptedSend: SendService {
    private var results: [Result<SendReceipt, SendFailure>]
    private(set) var keys: [String] = []
    init(_ results: [Result<SendReceipt, SendFailure>]) { self.results = results }
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        keys.append(idempotencyKey)
        let next = results.isEmpty ? .success(SendReceipt(txHash: String(repeating: "c", count: 64), confirmed: true)) : results.removeFirst()
        return try next.get()
    }
}

@MainActor
final class AppModelTests: XCTestCase {
    private let address = try! StellarAddress(kind: .contract, payload: Data(repeating: 0xAA, count: 32))
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation

    private func descriptor() throws -> WalletDescriptor {
        try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: address, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
    }

    private struct Rig {
        let model: AppModel
        let balance: Locked<Result<USDCAmount, BalanceError>>
        let copied: Locked<[String]>
        let send: ScriptedSend
    }

    private func rig(ready: Bool = true, balance: String = "100", sends: [Result<SendReceipt, SendFailure>] = [], picture: NSImage? = nil) async throws -> Rig {
        let stored = ready ? try descriptor() : nil
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: ready ? .found(credentialID: Data([1, 2, 3])) : .none),
            registrar: FakePasskeyRegistrar([]), store: FakeDescriptorStore(stored),
            deriver: FakeAddressDeriver(derived: address, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let balanceBox = Locked<Result<USDCAmount, BalanceError>>(.success(try USDCAmount(parsing: balance)))
        let copied = Locked<[String]>([])
        let send = ScriptedSend(sends)
        let model = AppModel(
            machine: machine,
            services: MacServices(
                balance: FakeBalance(result: balanceBox), makeSendService: { _ in send },
                copyToPasteboard: { text in copied.withLock { $0.append(text) } }, openSystemSettings: {},
                accountPicture: { picture }))
        return Rig(model: model, balance: balanceBox, copied: copied, send: send)
    }

    private func pay(_ model: AppModel, to person: Person, amount: String = "12", reason: String = "Taxi from the airport") async {
        XCTAssertTrue(model.beginHiy(to: person))
        let flow = model.send!
        for c in amount { flow.entry.press(c == "." ? .point : .digit(Int(String(c))!)) }
        flow.amountNext(); flow.reason = reason; flow.reasonNext(); flow.confirm()
        await flow.waitUntilSettled()
    }

    func testReadyWalletExposesItsAddressAndReadsTheBalance() async throws {
        let r = try await rig(balance: "112")
        XCTAssertEqual(r.model.address, address)
        r.model.refreshBalance()
        await r.model.waitForBalance()
        XCTAssertEqual(r.model.balance, .loaded(try USDCAmount(parsing: "112")))
        XCTAssertEqual(r.model.displayedBalance?.dollarsDisplay, "$112.00")
    }

    func testFailedBalanceReadKeepsTheLastKnownValue() async throws {
        let r = try await rig(balance: "5")
        r.model.refreshBalance(); await r.model.waitForBalance()
        r.balance.withLock { $0 = .failure(.transport("offline")) }
        r.model.refreshBalance(); await r.model.waitForBalance()
        XCTAssertEqual(r.model.balance, .failed)
        XCTAssertEqual(r.model.displayedBalance?.baseUnits, 50_000_000)
    }

    func testNoWalletNoBalanceRead() async throws {
        let r = try await rig(ready: false)
        r.model.refreshBalance()
        XCTAssertEqual(r.model.balance, .unknown)
        XCTAssertNil(r.model.address)
    }

    func testCopyAddressUsesThePasteboardService() async throws {
        let r = try await rig()
        r.model.copyAddress()
        XCTAssertEqual(r.copied.withLock { $0 }, [address.string])
    }

    func testHiyIsRefusedWithoutAReadyWallet() async throws {
        let r = try await rig(ready: false)
        XCTAssertFalse(r.model.beginHiy(to: SampleData.tobi))
        XCTAssertNil(r.model.send)
        XCTAssertNotNil(r.model.sendUnavailableReason)
    }

    func testARealSendAppearsInTheThreadAndTheWalletAndRefreshesTheBalance() async throws {
        let r = try await rig(balance: "100")
        await pay(r.model, to: SampleData.tobi)
        let thread = r.model.threads["tobi"] ?? []
        let cards = thread.compactMap { item -> HiyCard? in if case .hiy(let c) = item { return c } else { return nil } }
        XCTAssertEqual(cards.count, 1)
        XCTAssertEqual(cards.first?.status, .sent)
        XCTAssertEqual(cards.first?.isSample, false)
        XCTAssertEqual(cards.first?.amount.baseUnits, 120_000_000)
        XCTAssertEqual(r.model.walletHistory.first?.amountText, "−$12.00")
        XCTAssertEqual(r.model.walletHistory.first?.title, "To Tobi")
    }

    func testFailedSendShowsAFailedCardAndOneCountInTheFooter() async throws {
        let failure = SendFailure(reason: .other, message: "The hiy didn't go through. Try again.")
        let r = try await rig(sends: [.failure(failure)])
        await pay(r.model, to: SampleData.tobi)
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 1)
        r.model.retryFailedHiy()
        await r.model.send?.waitUntilSettled()
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 0)
        let keys = await r.send.keys
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1], "the retry of an unknown outcome keeps the idempotency key")
    }

    func testCardKeepsOneIdentityAcrossARetryThatChangesTheKey() async throws {
        let closed = SendFailure(reason: .closedByRelay, message: "closed")
        let r = try await rig(sends: [.failure(closed)])
        await pay(r.model, to: SampleData.tobi)
        r.model.retryFailedHiy()
        await r.model.send?.waitUntilSettled()
        let cards = (r.model.threads["tobi"] ?? []).compactMap { item -> HiyCard? in if case .hiy(let c) = item { return c } else { return nil } }
        XCTAssertEqual(cards.count, 1, "the retry updates the same card, it does not add another")
        XCTAssertEqual(cards.first?.status, .sent)
    }

    func testAHiyThatFailedOfflineGoesAgainWhenTheNetworkReturns() async throws {
        let offline = SendFailure(reason: .offline, message: "You're offline. Hiy will send when you're back.")
        let r = try await rig(sends: [.failure(offline)])
        r.model.setOnline(false)
        await pay(r.model, to: SampleData.tobi)
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 1)
        r.model.setOnline(true)
        await r.model.send?.waitUntilSettled()
        XCTAssertEqual(r.model.failedHiyCount(in: "tobi"), 0)
        let keys = await r.send.keys
        XCTAssertEqual(keys.count, 2)
    }

    func testFinishSendReturnsToTheRecipientsConversation() async throws {
        let r = try await rig()
        await pay(r.model, to: SampleData.ama)
        r.model.finishSend()
        XCTAssertEqual(r.model.selectedConversationID, "ama")
        XCTAssertTrue(r.model.path.isEmpty)
        XCTAssertNil(r.model.send)
        XCTAssertTrue(r.model.sampleDataOn, "the conversation the card sits in has to be visible")
    }

    func testAFreshWalletShowsNoSampleThreadsOrHistory() async throws {
        let r = try await rig()
        XCTAssertFalse(r.model.sampleDataOn)
        XCTAssertTrue(r.model.threads.values.allSatisfy(\.isEmpty), "no made-up Tobi hiy or messages")
        XCTAssertTrue(r.model.selectedThread.isEmpty)
        XCTAssertTrue(r.model.walletHistory.isEmpty, "no made-up Sunday lunch or bank deposit")
        XCTAssertTrue(r.model.conversations.isEmpty)
    }

    func testSampleDataComesAndGoesWithTheSwitch() async throws {
        let r = try await rig()
        r.model.sampleDataOn = true
        XCTAssertFalse(r.model.walletHistory.isEmpty)
        guard case .hiy? = r.model.threads["me"]?.first else { return XCTFail("the sample incoming card is there") }
        r.model.sampleDataOn = false
        XCTAssertTrue(r.model.walletHistory.isEmpty)
        XCTAssertTrue(r.model.threads.values.allSatisfy(\.isEmpty))
        r.model.sampleDataOn = true
        XCTAssertEqual(r.model.threads["me"]?.count, SampleData.initialThreads()["me"]?.count, "turning it on again does not double it")
    }

    func testAcceptingTheSampleIncomingCardIsLocalAndOnlyOnce() async throws {
        let r = try await rig()
        r.model.sampleDataOn = true
        r.model.selectedConversationID = "me"
        let id = SampleData.incomingCard().id
        r.model.acceptIncoming(id: id)
        r.model.acceptIncoming(id: id)
        r.model.declineIncoming(id: id)
        XCTAssertEqual(r.model.walletHistory.filter { $0.id == "wallet-\(id)" }.count, 1)
        guard case .hiy(let card)? = r.model.threads["me"]?.first else { return XCTFail() }
        XCTAssertEqual(card.status, .accepted)
        XCTAssertTrue(card.isSample)
    }

    func testPayingTheSampleShareSettlesTheSampleBillOnly() async throws {
        let r = try await rig()
        XCTAssertEqual(r.model.hiyve.settled.dollarsDisplay, "$36.00")
        r.model.paySampleShare()
        r.model.paySampleShare()
        XCTAssertEqual(r.model.hiyve.settled.dollarsDisplay, "$84.00")
        XCTAssertEqual(r.model.walletHistory.filter { $0.id == "wallet-hiyve" }.count, 1)
        let keys = await r.send.keys
        XCTAssertTrue(keys.isEmpty, "no hiy reached the network")
    }

    func testNotesGoToTheSelectedConversationAndEmptyOnesAreIgnored() async throws {
        let r = try await rig()
        r.model.sampleDataOn = true
        r.model.selectedConversationID = "tobi"
        XCTAssertTrue(r.model.showsNoteComposer(in: "tobi"), "the sample conversation keeps its box")
        let before = r.model.selectedThread.count
        r.model.sendNote("   ")
        XCTAssertEqual(r.model.selectedThread.count, before)
        r.model.sendNote("  hello  ")
        guard case .text(_, let fromThem, let text)? = r.model.selectedThread.last else { return XCTFail() }
        XCTAssertFalse(fromThem)
        XCTAssertEqual(text, "hello")
    }

    func testARealConversationHasNoPlainNoteBox() async throws {
        let r = try await rig()
        XCTAssertFalse(r.model.showsNoteComposer(in: "tobi"), "sample data is off: no sample conversation has it either")
        let person = Person(id: "real-friend", name: "Kemi", tintKey: "Cash", address: nil, isOnHiy: true)
        r.model.ensureConversation("real-friend", for: person)
        XCTAssertFalse(r.model.showsNoteComposer(in: "real-friend"), "a real conversation does not offer a note that nobody would receive")
        r.model.selectedConversationID = "real-friend"
        r.model.sendNote("hello")
        XCTAssertTrue(r.model.selectedThread.isEmpty, "and a note typed anyway is not kept")
    }

    func testExpandAndCollapseNotifyOnceEach() async throws {
        let r = try await rig()
        var events = [Bool]()
        r.model.onExpandedChanged = { events.append($0) }
        r.model.setExpanded(true); r.model.setExpanded(true)
        r.model.setExpanded(false); r.model.setExpanded(false)
        XCTAssertEqual(events, [true, false])
    }

    func testSelectingAConversationClosesOpenScreens() async throws {
        let r = try await rig()
        r.model.push(.wallet); r.model.push(.settings)
        r.model.select(SampleData.sundayLunch)
        XCTAssertTrue(r.model.path.isEmpty)
        XCTAssertEqual(r.model.selectedConversationID, "sunday")
        r.model.pop()
        XCTAssertTrue(r.model.path.isEmpty)
    }

    func testLeavingAChatInThePopoverGoesToTheConversationListAndPickingOneComesBack() async throws {
        let r = try await rig()
        r.model.select(SampleData.sundayLunch)
        r.model.push(.conversations)
        XCTAssertEqual(r.model.path, [.conversations])
        r.model.select(SampleData.tobiConversation)
        XCTAssertTrue(r.model.path.isEmpty, "choosing a conversation leaves the list")
        XCTAssertEqual(r.model.selectedConversationID, "tobi")
    }

    func testBackFromTheConversationListReturnsToTheChat() async throws {
        let r = try await rig()
        r.model.select(SampleData.sundayLunch)
        r.model.push(.conversations)
        r.model.pop()
        XCTAssertTrue(r.model.path.isEmpty)
        XCTAssertEqual(r.model.selectedConversationID, "sunday", "going back keeps the same chat")
    }

    func testWalletOpenedFromTheConversationListBacksOutToTheList() async throws {
        let r = try await rig()
        r.model.push(.conversations); r.model.push(.wallet)
        r.model.pop()
        XCTAssertEqual(r.model.path, [.conversations])
    }

    func testOwnAvatarUsesTheMacAccountPictureWhenThereIsOne() async throws {
        let picture = NSImage(size: NSSize(width: 8, height: 8))
        let with = try await rig(picture: picture)
        XCTAssertTrue(with.model.accountPicture === picture)
        let without = try await rig()
        XCTAssertNil(without.model.accountPicture, "no picture falls back to the initial")
    }

    func testSampleConversationsAreHiddenUntilSwitchedOn() async throws {
        let r = try await rig()
        XCTAssertTrue(r.model.conversations.isEmpty)
        r.model.sampleDataOn = true
        XCTAssertEqual(r.model.conversations.count, SampleData.conversations.count)
    }

    func testEverySampleAddressIsAValidDistinctContractAddress() {
        let all = SampleData.people.map { SampleData.address(for: $0.id) }
        XCTAssertEqual(Set(all).count, all.count)
        for a in all {
            XCTAssertEqual(a.kind, .contract)
            XCTAssertNoThrow(try StellarAddress(a.string, expecting: .contract))
        }
    }
}
