import CryptoKit
import HiyCore
import HiyOnboarding
import HiyPasskey
import XCTest
@testable import HiyMacUI

final class SoftwarePasskeyVaultTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-vault-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: directory) }

    private func writeDescriptorMarker() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: directory.appendingPathComponent("wallet-descriptor.json"))
    }

    func testNothingStoredIsNone() async {
        let vault = SoftwarePasskeyVault(directory: directory)
        let result = await vault.findExisting()
        XCTAssertEqual(result, .none)
    }

    func testRegisterThenAFreshVaultFindsTheSameKeyAndSignsWithIt() async throws {
        let first = SoftwarePasskeyVault(directory: directory)
        let registration = try await first.register()
        try writeDescriptorMarker()

        let second = SoftwarePasskeyVault(directory: directory)
        let found = await second.findExisting()
        XCTAssertEqual(found, .found(credentialID: registration.credentialID))
        let signer = try await second.passkeySigner()
        XCTAssertEqual(signer.publicKey65, registration.publicKey65)
        XCTAssertEqual(signer.credentialID, registration.credentialID)

        let assertion = try await signer.sign(challenge: Data(repeating: 7, count: 32))
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: registration.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
    }

    func testAKeyWithoutADescriptorIsNotAWallet() async throws {
        _ = try await SoftwarePasskeyVault(directory: directory).register()
        let result = await SoftwarePasskeyVault(directory: directory).findExisting()
        XCTAssertEqual(result, .none, "the app quit before the wallet was saved: create a new one")
    }

    func testKeyFileIsPrivate() async throws {
        _ = try await SoftwarePasskeyVault(directory: directory).register()
        let attributes = try FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent("software-passkey.json").path)
        XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)
    }

    func testRegisteringAgainReplacesTheKeyAtomically() async throws {
        let vault = SoftwarePasskeyVault(directory: directory)
        let a = try await vault.register()
        let b = try await vault.register()
        XCTAssertNotEqual(a.credentialID, b.credentialID)
        let signer = try await SoftwarePasskeyVault(directory: directory).passkeySigner()
        XCTAssertEqual(signer.credentialID, b.credentialID)
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { $0.hasSuffix(".tmp") }
        XCTAssertTrue(leftovers.isEmpty)
    }

    func testCorruptKeyFileIsAnErrorNotANewWallet() async throws {
        try writeDescriptorMarker()
        try Data("garbage".utf8).write(to: directory.appendingPathComponent("software-passkey.json"))
        let result = await SoftwarePasskeyVault(directory: directory).findExisting()
        guard case .error = result else { return XCTFail("\(result)") }
    }

    func testPasskeySignerWithoutAKeyThrows() async {
        do {
            _ = try await SoftwarePasskeyVault(directory: directory).passkeySigner()
            XCTFail("expected a throw")
        } catch { XCTAssertEqual(error as? VaultError, .noKey) }
    }
}
