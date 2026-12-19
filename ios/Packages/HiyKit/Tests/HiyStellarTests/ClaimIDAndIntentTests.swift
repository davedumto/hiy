import HiyCore
import XCTest
@testable import HiyStellar

final class ClaimIDTests: XCTestCase {
    func testParsesLowercaseHexAndRoundTrips() throws {
        let id = try ClaimID(hex: Sample.claim1)
        XCTAssertEqual(id.hex, Sample.claim1)
        XCTAssertEqual(id.description, Sample.claim1)
        XCTAssertEqual(id.data.count, 32)
        XCTAssertEqual(id.data.hexString, Sample.claim1)
        XCTAssertEqual(try ClaimID(data: id.data), id)
    }

    func testRejectsEveryMalformedHex() {
        let valid = Sample.claim1
        let cases: [(String, String, ClaimIDError)] = [
            ("empty", "", .wrongLength(0)),
            ("63 characters", String(valid.dropLast()), .wrongLength(63)),
            ("65 characters", valid + "0", .wrongLength(65)),
            ("128 characters", valid + valid, .wrongLength(128)),
            ("upper case", valid.uppercased(), .notLowercaseHex),
            ("one upper-case digit", "A" + valid.dropFirst(), .notLowercaseHex),
            ("a 0x prefix, right length", "0x" + valid.dropLast(2), .notLowercaseHex),
            ("a non-hex letter", "g" + valid.dropFirst(), .notLowercaseHex),
            ("a space", " " + valid.dropFirst(), .notLowercaseHex),
            ("a dash", "-" + valid.dropFirst(), .notLowercaseHex),
            ("a newline", String(valid.dropLast()) + "\n", .notLowercaseHex),
            ("a non-ASCII digit", String(repeating: "٣", count: 64), .wrongLength(128)),
        ]
        for (label, text, expected) in cases {
            XCTAssertThrowsError(try ClaimID(hex: text), label) { XCTAssertEqual($0 as? ClaimIDError, expected, label) }
        }
    }

    func testRejectsTheWrongByteCount() {
        for count in [0, 1, 31, 33, 64] {
            XCTAssertThrowsError(try ClaimID(data: Data(count: count))) { XCTAssertEqual($0 as? ClaimIDError, .wrongByteCount(count)) }
        }
    }

    func testRandomIdsAre32BytesAndDistinct() throws {
        let ids = (0..<200).map { _ in ClaimID.random() }
        XCTAssertEqual(Set(ids).count, 200)
        for id in ids {
            XCTAssertEqual(id.data.count, 32)
            XCTAssertEqual(id.hex.count, 64)
            XCTAssertEqual(try ClaimID(hex: id.hex), id, "a generated id survives its own strict parser")
        }
    }

    func testRandomWithAGeneratorIsDeterministic() {
        struct Counter: RandomNumberGenerator {
            var state: UInt64
            mutating func next() -> UInt64 { state &+= 0x9E37_79B9_7F4A_7C15; return state }
        }
        var first = Counter(state: 1), second = Counter(state: 1), third = Counter(state: 2)
        XCTAssertEqual(ClaimID.random(using: &first), ClaimID.random(using: &second))
        XCTAssertNotEqual(ClaimID.random(using: &first), ClaimID.random(using: &third))
    }

    func testCodableAsAHexString() throws {
        let id = try ClaimID(hex: Sample.claim2)
        let encoded = try JSONEncoder().encode(id)
        XCTAssertEqual(String(decoding: encoded, as: UTF8.self), "\"\(Sample.claim2)\"")
        XCTAssertEqual(try JSONDecoder().decode(ClaimID.self, from: encoded), id)
        let nested = try JSONEncoder().encode(["id": id])
        XCTAssertEqual(try JSONDecoder().decode([String: ClaimID].self, from: nested), ["id": id])
    }

    func testDecodingIsAsStrictAsTheInitialiser() {
        for bad in ["\"\(Sample.claim1.uppercased())\"", "\"abc\"", "\"\"", "12", "null", "[]", "{\"hex\":\"\(Sample.claim1)\"}"] {
            XCTAssertThrowsError(try JSONDecoder().decode(ClaimID.self, from: Data(bad.utf8)), bad)
        }
    }

    func testIsHashable() throws {
        let a = try ClaimID(hex: Sample.claim1), b = try ClaimID(hex: Sample.claim1), c = try ClaimID(hex: Sample.claim2)
        XCTAssertEqual(Set([a, b, c]).count, 2)
    }
}

final class EscrowIntentTests: XCTestCase {
    private let sender = try! StellarAddress(Sample.sender)
    private let recipient = try! StellarAddress(Sample.recipient)
    private let account = try! StellarAddress(Sample.otherAccount)
    private let claim = try! ClaimID(hex: Sample.claim1)
    private let amount = try! USDCAmount(baseUnits: 1)

    func testValidIntentsPass() throws {
        try EscrowIntent.create(from: sender, claimID: claim, recipient: nil, amount: amount).validate()
        try EscrowIntent.create(from: sender, claimID: claim, recipient: recipient, amount: amount).validate()
        try EscrowIntent.create(from: sender, claimID: claim, recipient: account, amount: amount).validate()
        try EscrowIntent.accept(account: recipient, claimID: claim).validate()
        try EscrowIntent.decline(account: recipient, claimID: claim).validate()
    }

    func testTheSignerMustBeAContract() {
        for intent in [
            EscrowIntent.create(from: account, claimID: claim, recipient: nil, amount: amount),
            .accept(account: account, claimID: claim), .decline(account: account, claimID: claim),
        ] {
            XCTAssertThrowsError(try intent.validate()) { XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract) }
        }
    }

    func testACreatedAmountMustBePositive() {
        XCTAssertThrowsError(try EscrowIntent.create(from: sender, claimID: claim, recipient: nil, amount: .zero).validate()) {
            XCTAssertEqual($0 as? EscrowIntentError, .amountNotPositive)
        }
    }

    func testTheAccountIsCheckedBeforeTheAmount() {
        XCTAssertThrowsError(try EscrowIntent.create(from: account, claimID: claim, recipient: nil, amount: .zero).validate()) {
            XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract)
        }
    }

    func testAccessors() {
        XCTAssertEqual(EscrowIntent.create(from: sender, claimID: claim, recipient: recipient, amount: amount).account, sender)
        XCTAssertEqual(EscrowIntent.accept(account: recipient, claimID: claim).account, recipient)
        XCTAssertEqual(EscrowIntent.decline(account: recipient, claimID: claim).account, recipient)
        for intent in [
            EscrowIntent.create(from: sender, claimID: claim, recipient: nil, amount: amount),
            .accept(account: recipient, claimID: claim), .decline(account: recipient, claimID: claim),
        ] {
            XCTAssertEqual(intent.claimID, claim)
        }
    }

    func testEquality() {
        XCTAssertEqual(EscrowIntent.accept(account: recipient, claimID: claim), .accept(account: recipient, claimID: claim))
        XCTAssertNotEqual(EscrowIntent.accept(account: recipient, claimID: claim), .decline(account: recipient, claimID: claim))
        XCTAssertNotEqual(
            EscrowIntent.create(from: sender, claimID: claim, recipient: nil, amount: amount),
            .create(from: sender, claimID: claim, recipient: recipient, amount: amount))
    }
}
