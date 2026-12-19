import HiyCore
import XCTest
@testable import HiyStellar

final class DropIDTests: XCTestCase {
    func testParsesLowercaseHexAndRoundTrips() throws {
        let id = try DropID(hex: Sample.drop1)
        XCTAssertEqual(id.hex, Sample.drop1)
        XCTAssertEqual(id.description, Sample.drop1)
        XCTAssertEqual(id.data.count, 32)
        XCTAssertEqual(id.data.hexString, Sample.drop1)
        XCTAssertEqual(try DropID(data: id.data), id)
    }

    func testRejectsEveryMalformedHex() {
        let valid = Sample.drop1
        let cases: [(String, String, DropIDError)] = [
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
            XCTAssertThrowsError(try DropID(hex: text), label) { XCTAssertEqual($0 as? DropIDError, expected, label) }
        }
    }

    func testRejectsTheWrongByteCount() {
        for count in [0, 1, 31, 33, 64] {
            XCTAssertThrowsError(try DropID(data: Data(count: count))) { XCTAssertEqual($0 as? DropIDError, .wrongByteCount(count)) }
        }
    }

    func testRandomIdsAre32BytesAndDistinct() throws {
        let ids = (0..<200).map { _ in DropID.random() }
        XCTAssertEqual(Set(ids).count, 200)
        for id in ids {
            XCTAssertEqual(id.data.count, 32)
            XCTAssertEqual(id.hex.count, 64)
            XCTAssertEqual(try DropID(hex: id.hex), id, "a generated id survives its own strict parser")
        }
    }

    func testRandomWithAGeneratorIsDeterministic() {
        struct Counter: RandomNumberGenerator {
            var state: UInt64
            mutating func next() -> UInt64 { state &+= 0x9E37_79B9_7F4A_7C15; return state }
        }
        var first = Counter(state: 1), second = Counter(state: 1), third = Counter(state: 2)
        XCTAssertEqual(DropID.random(using: &first), DropID.random(using: &second))
        XCTAssertNotEqual(DropID.random(using: &first), DropID.random(using: &third))
    }

    func testCodableAsAHexString() throws {
        let id = try DropID(hex: Sample.drop2)
        let encoded = try JSONEncoder().encode(id)
        XCTAssertEqual(String(decoding: encoded, as: UTF8.self), "\"\(Sample.drop2)\"")
        XCTAssertEqual(try JSONDecoder().decode(DropID.self, from: encoded), id)
        let nested = try JSONEncoder().encode(["id": id])
        XCTAssertEqual(try JSONDecoder().decode([String: DropID].self, from: nested), ["id": id])
    }

    func testDecodingIsAsStrictAsTheInitialiser() {
        for bad in ["\"\(Sample.drop1.uppercased())\"", "\"abc\"", "\"\"", "12", "null", "[]", "{\"hex\":\"\(Sample.drop1)\"}"] {
            XCTAssertThrowsError(try JSONDecoder().decode(DropID.self, from: Data(bad.utf8)), bad)
        }
    }

    func testIsHashable() throws {
        let a = try DropID(hex: Sample.drop1), b = try DropID(hex: Sample.drop1), c = try DropID(hex: Sample.drop2)
        XCTAssertEqual(Set([a, b, c]).count, 2)
    }
}

final class EscrowIntentTests: XCTestCase {
    private let sender = try! StellarAddress(Sample.sender)
    private let recipient = try! StellarAddress(Sample.recipient)
    private let account = try! StellarAddress(Sample.otherAccount)
    private let drop = try! DropID(hex: Sample.drop1)
    private let amount = try! USDCAmount(baseUnits: 1)

    func testValidIntentsPass() throws {
        try EscrowIntent.create(from: sender, dropID: drop, recipient: nil, amount: amount).validate()
        try EscrowIntent.create(from: sender, dropID: drop, recipient: recipient, amount: amount).validate()
        try EscrowIntent.create(from: sender, dropID: drop, recipient: account, amount: amount).validate()
        try EscrowIntent.claim(account: recipient, dropID: drop).validate()
        try EscrowIntent.decline(account: recipient, dropID: drop).validate()
    }

    func testTheSignerMustBeAContract() {
        for intent in [
            EscrowIntent.create(from: account, dropID: drop, recipient: nil, amount: amount),
            .claim(account: account, dropID: drop), .decline(account: account, dropID: drop),
        ] {
            XCTAssertThrowsError(try intent.validate()) { XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract) }
        }
    }

    func testACreatedAmountMustBePositive() {
        XCTAssertThrowsError(try EscrowIntent.create(from: sender, dropID: drop, recipient: nil, amount: .zero).validate()) {
            XCTAssertEqual($0 as? EscrowIntentError, .amountNotPositive)
        }
    }

    func testTheAccountIsCheckedBeforeTheAmount() {
        XCTAssertThrowsError(try EscrowIntent.create(from: account, dropID: drop, recipient: nil, amount: .zero).validate()) {
            XCTAssertEqual($0 as? EscrowIntentError, .accountNotContract)
        }
    }

    func testAccessors() {
        XCTAssertEqual(EscrowIntent.create(from: sender, dropID: drop, recipient: recipient, amount: amount).account, sender)
        XCTAssertEqual(EscrowIntent.claim(account: recipient, dropID: drop).account, recipient)
        XCTAssertEqual(EscrowIntent.decline(account: recipient, dropID: drop).account, recipient)
        for intent in [
            EscrowIntent.create(from: sender, dropID: drop, recipient: nil, amount: amount),
            .claim(account: recipient, dropID: drop), .decline(account: recipient, dropID: drop),
        ] {
            XCTAssertEqual(intent.dropID, drop)
        }
    }

    func testEquality() {
        XCTAssertEqual(EscrowIntent.claim(account: recipient, dropID: drop), .claim(account: recipient, dropID: drop))
        XCTAssertNotEqual(EscrowIntent.claim(account: recipient, dropID: drop), .decline(account: recipient, dropID: drop))
        XCTAssertNotEqual(
            EscrowIntent.create(from: sender, dropID: drop, recipient: nil, amount: amount),
            .create(from: sender, dropID: drop, recipient: recipient, amount: amount))
    }
}
