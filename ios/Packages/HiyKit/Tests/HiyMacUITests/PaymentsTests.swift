import CryptoKit
import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

private func address(_ seed: String) -> StellarAddress {
    try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
}

private func payment(
    _ direction: Payment.Direction = .sent, state: ClaimState = .open, created: TimeInterval = 1_000, lifetime: TimeInterval = 86_400,
    counterpart: StellarAddress? = nil
) -> Payment {
    Payment(
        claimID: .random(), direction: direction, counterpart: counterpart, amount: try! USDCAmount(parsing: "12"), reason: "Taxi",
        createdAt: Date(timeIntervalSince1970: created), expiresAt: Date(timeIntervalSince1970: created + lifetime), state: state)
}

final class PaymentCardStatusTests: XCTestCase {
    private let created = 1_000.0
    private func at(_ seconds: TimeInterval) -> Date { Date(timeIntervalSince1970: created + seconds) }

    func testASentOpenPaymentWaitsUntilItsExpiryAndThenIsRefunding() {
        let p = payment(created: created)
        XCTAssertEqual(p.cardStatus(now: at(0)), .waiting(expiresAt: at(86_400)))
        XCTAssertEqual(p.cardStatus(now: at(86_399)), .waiting(expiresAt: at(86_400)))
        XCTAssertEqual(p.cardStatus(now: at(86_400)), .refunding, "at the expiry second the contract refuses a claim")
        XCTAssertEqual(p.cardStatus(now: at(200_000)), .refunding)
    }

    func testAReceivedOpenPaymentIsIncomingUntilItsExpiryAndThenExpired() {
        let p = payment(.received, created: created)
        XCTAssertEqual(p.cardStatus(now: at(0)), .incoming)
        XCTAssertEqual(p.cardStatus(now: at(86_399)), .incoming)
        XCTAssertEqual(p.cardStatus(now: at(86_400)), .expired)
    }

    func testTheContractsStateWinsOverTheClock() {
        let late = at(500_000)
        XCTAssertEqual(payment(.sent, state: .claimed, created: created).cardStatus(now: late), .accepted)
        XCTAssertEqual(payment(.sent, state: .declined, created: created).cardStatus(now: late), .declined)
        XCTAssertEqual(payment(.sent, state: .refunded, created: created).cardStatus(now: at(0)), .notClaimed, "refunded is refunded, whatever this Mac's clock says")
        XCTAssertEqual(payment(.received, state: .claimed, created: created).cardStatus(now: late), .accepted)
        XCTAssertEqual(payment(.received, state: .declined, created: created).cardStatus(now: late), .declined)
        XCTAssertEqual(payment(.received, state: .refunded, created: created).cardStatus(now: at(0)), .expired)
    }
}

final class PaymentFromRecordTests: XCTestCase {
    private func records() throws -> [ClaimRecord] {
        let sample = try RelaySample("claims-list")
        return try JSONDecoder().decode(ClaimsList.self, from: sample.response).claims
    }

    private struct ClaimsList: Decodable { let claims: [ClaimRecord] }

    func testTheSenderSeesSentPaymentsWithThePhoneRecipientUnknown() throws {
        let sent = try records().compactMap { Payment($0, as: EscrowRig.sender) }
        XCTAssertEqual(sent.count, 3)
        XCTAssertTrue(sent.allSatisfy { $0.direction == .sent })
        XCTAssertNil(sent[0].counterpart, "a phone claim has no recipient address")
        XCTAssertEqual(sent[1].counterpart, EscrowRig.recipient)
        XCTAssertEqual(sent.map(\.state), [.open, .claimed, .refunded])
        XCTAssertEqual(sent[0].expiresAt.timeIntervalSince(sent[0].createdAt), 86_400)
        XCTAssertEqual(sent[0].amount.dollarsDisplay, "$2.50")
        XCTAssertEqual(sent[0].reason, "Dinner on Friday")
    }

    func testTheRecipientSeesAReceivedPaymentFromTheSender() throws {
        let received = try records().compactMap { Payment($0, as: EscrowRig.recipient) }
        XCTAssertEqual(received.count, 1)
        XCTAssertEqual(received[0].direction, .received)
        XCTAssertEqual(received[0].counterpart, EscrowRig.sender)
    }

    func testAnAccountThatIsNeitherSideHasNone() throws {
        XCTAssertTrue(try records().compactMap { Payment($0, as: address("stranger")) }.isEmpty)
    }
}

final class PersonRouteTests: XCTestCase {
    func testAHiyAccountGoesThroughTheEscrowWithItsOwnSignature() {
        let p = Person(id: "x", name: "X", tintKey: "Cash", address: address("x"), phone: "+2348012340009", isOnHiy: true)
        XCTAssertEqual(p.route, .hiyAccount(address("x")), "the account wins over the phone: no code is needed")
        XCTAssertTrue(p.route!.usesEscrow)
    }

    func testAPersonNotOnHiyIsReachedByPhone() {
        let p = Person(id: "x", name: "X", tintKey: "Cash", address: nil, phone: "+2348012340009")
        XCTAssertEqual(p.route, .phone("+2348012340009"))
        XCTAssertTrue(p.route!.usesEscrow)
    }

    func testAPastedAddressIsAPlainHiy() {
        let p = Person(id: "x", name: "X", tintKey: "Cash", address: address("x"))
        XCTAssertEqual(p.route, .address(address("x")))
        XCTAssertFalse(p.route!.usesEscrow)
    }

    func testAPhoneBeatsAnAddressForSomeoneNotOnHiy() {
        // The sample people: an address nobody holds a key for, and a phone. Sending to the address would lose the money.
        XCTAssertEqual(SampleData.tobi.route, .phone("+2348012340001"))
        XCTAssertEqual(SampleData.ama.route, .phone("+2348012340002"))
        XCTAssertEqual(SampleData.rin.route, .address(SampleData.rin.address!))
    }

    func testNobodyIsReachedWithoutAnyFace() {
        XCTAssertNil(Person(id: "x", name: "X", tintKey: "Cash", address: nil).route)
    }

    func testAnAccountAddressIsOnlyAHiyAccountWhenItIsAContract() throws {
        let g = try StellarAddress(kind: .account, payload: Data(repeating: 7, count: 32))
        XCTAssertEqual(Person(id: "g", name: "G", tintKey: "Cash", address: g, isOnHiy: true).route, .address(g))
    }

    func testKnownPersonIsNamedByAShortAddress() {
        let p = Person.known(address: EscrowRig.sender)
        XCTAssertEqual(p.name, "CC5RG…XOXJ")
        XCTAssertEqual(p.id, EscrowRig.sender.string)
        XCTAssertEqual(p.route, .hiyAccount(EscrowRig.sender))
    }
}

final class CountdownTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 10_000)
    private func text(_ seconds: TimeInterval) -> String { Countdown.refundsIn(now.addingTimeInterval(seconds), now: now) }

    func testRoundsUpSoANewPaymentSays24h() {
        XCTAssertEqual(text(86_400), "24h")
        XCTAssertEqual(text(86_399), "24h")
        XCTAssertEqual(text(86_340), "23h 59m")
        XCTAssertEqual(text(86_280), "23h 58m")
    }

    func testHoursAndMinutes() {
        XCTAssertEqual(text(5 * 3600 + 12 * 60), "5h 12m")
        XCTAssertEqual(text(3600), "1h")
        XCTAssertEqual(text(59 * 60), "59m")
    }

    func testNeverSaysZero() {
        XCTAssertEqual(text(1), "1m")
        XCTAssertEqual(text(0), "1m")
        XCTAssertEqual(text(-50), "1m", "past the expiry the card moves on; the text never shows a negative time")
    }
}

final class DayLabelTests: XCTestCase {
    func testTodayYesterdayAndADate() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let now = Date(timeIntervalSince1970: 1_797_600_000)
        XCTAssertEqual(DayLabel.text(for: now.addingTimeInterval(-3600), now: now, calendar: calendar), "Today")
        XCTAssertEqual(DayLabel.text(for: now.addingTimeInterval(-86_400), now: now, calendar: calendar), "Yesterday")
        XCTAssertFalse(["Today", "Yesterday"].contains(DayLabel.text(for: now.addingTimeInterval(-5 * 86_400), now: now, calendar: calendar)))
    }
}

final class PaymentNotesStoreTests: XCTestCase {
    func testTheFileStoreRoundTripsAndToleratesAMissingOrBrokenFile() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-notes-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FilePaymentNotes(url: dir.appendingPathComponent("notes.json"))
        XCTAssertTrue(store.load().isEmpty, "no file yet")
        let note = RecipientNote(personID: "tobi", name: "Tobi", tintKey: "Tobi", phone: "+2348012340001")
        store.save(["abc": note])
        XCTAssertEqual(store.load(), ["abc": note])
        try Data("not json".utf8).write(to: dir.appendingPathComponent("notes.json"))
        XCTAssertTrue(store.load().isEmpty, "a file that cannot be read is treated as empty")
    }
}
