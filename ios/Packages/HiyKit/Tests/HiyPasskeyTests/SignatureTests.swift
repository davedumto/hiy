import CryptoKit
import XCTest
@testable import HiyPasskey
import HiyCore

final class P256SignatureTests: XCTestCase {
    private let n = P256Signature.order
    private let half = P256Signature.halfOrder

    private func be32(_ value: UInt8) -> [UInt8] { [UInt8](repeating: 0, count: 31) + [value] }

    /// n - x for a 32-byte big-endian x, independent of the implementation under test.
    private func orderMinus(_ x: [UInt8]) -> [UInt8] {
        var out = [UInt8](repeating: 0, count: 32)
        var borrow = 0
        for i in stride(from: 31, through: 0, by: -1) {
            var d = Int(n[i]) - Int(x[i]) - borrow
            borrow = d < 0 ? 1 : 0
            if d < 0 { d += 256 }
            out[i] = UInt8(d)
        }
        return out
    }

    // MARK: Constants

    func testHalfOrderIsFloorOfOrderOverTwo() {
        // n is odd, so n = 2*half + 1.
        var doubled = [UInt8](repeating: 0, count: 32)
        var carry = 0
        for i in stride(from: 31, through: 0, by: -1) {
            let v = Int(half[i]) * 2 + carry
            doubled[i] = UInt8(v & 0xff)
            carry = v >> 8
        }
        XCTAssertEqual(carry, 0)
        var plusOne = doubled
        var i = 31
        while true { // add 1
            if plusOne[i] == 0xff { plusOne[i] = 0; i -= 1 } else { plusOne[i] += 1; break }
        }
        XCTAssertEqual(plusOne, n)
    }

    /// If (r, s) verifies then (r, n - s) verifies too, but only when n is the true group order.
    /// That makes CryptoKit an independent check on the hard-coded constant.
    func testHardCodedOrderIsTheRealCurveOrder() throws {
        let key = P256.Signing.PrivateKey()
        let message = Data("order check".utf8)
        let raw = try key.signature(for: message).rawRepresentation
        let r = Array(raw.prefix(32)), s = Array(raw.suffix(32))
        let flipped = try P256.Signing.ECDSASignature(rawRepresentation: Data(r + orderMinus(s)))
        XCTAssertTrue(key.publicKey.isValidSignature(flipped, for: message))
    }

    // MARK: Fixed vectors

    func testHighSIsReplacedByOrderMinusS() throws {
        let r = be32(1)
        let highS = orderMinus(be32(1)) // n - 1, the highest valid s
        let raw = try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: r, s: highS))
        XCTAssertEqual(Array(raw.prefix(32)), r)
        XCTAssertEqual(Array(raw.suffix(32)), be32(1))
    }

    func testLowSIsLeftAlone() throws {
        let raw = try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: be32(5), s: be32(9)))
        XCTAssertEqual(Array(raw.suffix(32)), be32(9))
    }

    func testBoundaryAtHalfOrder() throws {
        let r = be32(7)
        // s == floor(n/2) is already low.
        let atHalf = try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: r, s: half))
        XCTAssertEqual(Array(atHalf.suffix(32)), half)
        XCTAssertTrue(try P256Signature.isLowS(raw: atHalf))
        // s == floor(n/2) + 1 is high; n - (half + 1) == half.
        var halfPlusOne = half
        halfPlusOne[31] += 1
        let above = try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: r, s: halfPlusOne))
        XCTAssertEqual(Array(above.suffix(32)), half)
        XCTAssertTrue(try P256Signature.isLowS(raw: above))
    }

    func testShortComponentsAreLeftPaddedTo32Bytes() throws {
        let raw = try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: [0x80], s: [0x7f]))
        XCTAssertEqual(raw.count, 64)
        XCTAssertEqual(Array(raw.prefix(32)), [UInt8](repeating: 0, count: 31) + [0x80])
        XCTAssertEqual(Array(raw.suffix(32)), be32(0x7f))
    }

    func testRoundTripOfComponentsWithLeadingZeroByteInDER() throws {
        // r has its top bit set (and is below n), so DER prepends 0x00 and r is 33 bytes on the wire.
        let r = [0x80] + [UInt8](repeating: 0x11, count: 31)
        let der = Fixtures.derSignature(r: r, s: be32(3))
        XCTAssertEqual(der[3], 33)
        XCTAssertEqual(Array(try P256Signature.rawLowS(fromDER: der).prefix(32)), r)
    }

    // MARK: Against CryptoKit

    func testManyCryptoKitSignaturesConvertToVerifiableLowSRawSignatures() throws {
        let key = P256.Signing.PrivateKey()
        var sawHighS = false
        for index in 0..<300 {
            let message = Data("message \(index)".utf8)
            let der = try key.signature(for: message).derRepresentation
            let rawBefore = try P256.Signing.ECDSASignature(derRepresentation: der).rawRepresentation
            if try !P256Signature.isLowS(raw: rawBefore) { sawHighS = true }

            let raw = try P256Signature.rawLowS(fromDER: der)
            XCTAssertEqual(raw.count, 64)
            XCTAssertTrue(try P256Signature.isLowS(raw: raw), "iteration \(index)")
            let signature = try P256.Signing.ECDSASignature(rawRepresentation: raw)
            XCTAssertTrue(key.publicKey.isValidSignature(signature, for: message), "iteration \(index)")
        }
        // About half of random signatures have a high s; if none did, this test proved nothing.
        XCTAssertTrue(sawHighS, "no high-S signature was generated in 300 tries")
    }

    // MARK: Malformed DER

    func testRejectsMalformedDER() throws {
        let good = Array(Fixtures.derSignature(r: be32(5), s: be32(9)))
        let cases: [(String, [UInt8])] = [
            ("empty", []),
            ("wrong outer tag", [0x31] + good.dropFirst()),
            ("truncated", Array(good.dropLast())),
            ("trailing byte after sequence", good + [0x00]),
            ("long-form length", [0x30, 0x81, UInt8(good.count - 2)] + good.dropFirst(2)),
            ("wrong integer tag", Array(good.prefix(2)) + [0x03] + good.dropFirst(3)),
            ("only one integer", [0x30, 0x03, 0x02, 0x01, 0x05]),
            ("three integers", [0x30, 0x09, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02, 0x02, 0x01, 0x03]),
            ("empty integer", [0x30, 0x04, 0x02, 0x00, 0x02, 0x00]),
            ("negative r", [0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x01]),
            ("length overruns", [0x30, 0x06, 0x02, 0x09, 0x01, 0x02, 0x01, 0x01]),
        ]
        for (name, bytes) in cases {
            XCTAssertThrowsError(try P256Signature.rawLowS(fromDER: Data(bytes)), name) {
                guard case .malformedDER? = $0 as? SignatureError else { return XCTFail("\(name): \($0)") }
            }
        }
    }

    func testRejectsZeroAndOutOfRangeComponents() {
        let zero = [UInt8](repeating: 0, count: 32)
        let tooBig33 = [UInt8(1)] + [UInt8](repeating: 0, count: 32) // 2^256
        let cases: [(String, [UInt8], [UInt8])] = [
            ("r = 0", zero, be32(1)),
            ("s = 0", be32(1), zero),
            ("r = n", n, be32(1)),
            ("s = n", be32(1), n),
            ("r above 32 bytes", tooBig33, be32(1)),
        ]
        for (name, r, s) in cases {
            XCTAssertThrowsError(try P256Signature.rawLowS(fromDER: Fixtures.derSignature(r: r, s: s)), name) {
                XCTAssertEqual($0 as? SignatureError, .componentOutOfRange, name)
            }
        }
    }

    func testIsLowSRejectsWrongLength() {
        XCTAssertThrowsError(try P256Signature.isLowS(raw: Data(count: 63))) {
            XCTAssertEqual($0 as? SignatureError, .wrongRawLength(63))
        }
    }
}
