import CryptoKit
import HiyCore
import XCTest
@testable import HiyOnboarding

final class WalletDescriptorTests: XCTestCase {
    private let key = P256.Signing.PrivateKey().publicKey.x963Representation
    private let address = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x11, count: 32))

    private func make(
        credentialID: Data = Data([1, 2, 3]), publicKey: Data? = nil, address: StellarAddress? = nil, createdAt: Date = Date(timeIntervalSince1970: 1_766_000_000)
    ) throws -> WalletDescriptor {
        try WalletDescriptor(
            credentialID: credentialID, publicKey65: publicKey ?? key, cAddress: address ?? self.address, network: "testnet", createdAt: createdAt)
    }

    func testRoundTripsThroughItsStoredForm() throws {
        let descriptor = try make()
        XCTAssertEqual(try WalletDescriptor.decode(try descriptor.encoded()), descriptor)
        XCTAssertEqual(descriptor.version, 1)
    }

    /// The format is shared with other app versions through iCloud Keychain, so it is pinned byte for byte.
    func testTheStoredFormIsPinned() throws {
        let descriptor = try make()
        let json = String(decoding: try descriptor.encoded(), as: UTF8.self)
        let expected =
            #"{"cAddress":"\#(address.string)","createdAt":1766000000,"credentialId":"010203","network":"testnet","publicKey":"\#(key.hexString)","version":1}"#
        XCTAssertEqual(json, expected)
    }

    func testTheDateIsKeptInWholeSeconds() throws {
        let descriptor = try make(createdAt: Date(timeIntervalSince1970: 1_766_000_000.987))
        XCTAssertEqual(descriptor.createdAt.timeIntervalSince1970, 1_766_000_000)
        XCTAssertEqual(try WalletDescriptor.decode(try descriptor.encoded()), descriptor)
    }

    func testRefusesWhatCannotBeAWallet() {
        XCTAssertThrowsError(try make(credentialID: Data())) { XCTAssertEqual($0 as? WalletDescriptorError, .emptyCredentialID) }
        XCTAssertThrowsError(try make(publicKey: key.dropLast())) { XCTAssertEqual($0 as? WalletDescriptorError, .publicKeyLength(64)) }
        XCTAssertThrowsError(try make(publicKey: Data([0x02]) + key.dropFirst())) { XCTAssertEqual($0 as? WalletDescriptorError, .publicKeyLength(65)) }
        XCTAssertThrowsError(try make(publicKey: Data([0x04]) + Data(repeating: 1, count: 64))) { XCTAssertEqual($0 as? WalletDescriptorError, .publicKeyNotOnCurve) }
        let account = try! StellarAddress(kind: .account, payload: Data(repeating: 2, count: 32))
        XCTAssertThrowsError(try make(address: account)) { XCTAssertEqual($0 as? WalletDescriptorError, .addressNotContract) }
    }

    func testANewerVersionIsRefusedNotMisread() throws {
        let json = #"{"version":2,"somethingNew":true}"#
        XCTAssertThrowsError(try WalletDescriptor.decode(Data(json.utf8))) { XCTAssertEqual($0 as? WalletDescriptorError, .unsupportedVersion(2)) }
        XCTAssertThrowsError(try WalletDescriptor.decode(Data(#"{"version":0}"#.utf8))) { XCTAssertEqual($0 as? WalletDescriptorError, .unsupportedVersion(0)) }
    }

    func testGarbageIsMalformed() throws {
        for text in ["", "not json", "[]", #"{"version":1}"#, #"{"version":"1"}"#] {
            XCTAssertThrowsError(try WalletDescriptor.decode(Data(text.utf8)), text) { XCTAssertTrue($0 is WalletDescriptorError, "\(text): \($0)") }
        }
        var json = try make().encoded()
        json = Data(String(decoding: json, as: UTF8.self).replacingOccurrences(of: "010203", with: "01020").utf8)
        XCTAssertThrowsError(try WalletDescriptor.decode(json), "odd-length hex")
    }

    func testADescriptorWithAnAccountAddressInStorageIsRefused() throws {
        let account = try! StellarAddress(kind: .account, payload: Data(repeating: 2, count: 32))
        let json = String(decoding: try make().encoded(), as: UTF8.self).replacingOccurrences(of: address.string, with: account.string)
        XCTAssertThrowsError(try WalletDescriptor.decode(Data(json.utf8)))
    }
}
