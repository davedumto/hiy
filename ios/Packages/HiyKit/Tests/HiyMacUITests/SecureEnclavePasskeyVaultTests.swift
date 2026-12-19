import CryptoKit
import HiyCore
import HiyOnboarding
import HiyPasskey
import XCTest
@testable import HiyMacUI

/// A software stand-in for the Secure Enclave: the "blob" is the raw private key, so a reopened key signs for the same public key.
private struct FakeEnclaveKey: HardwareKey {
    let privateKey: P256.Signing.PrivateKey
    var publicKey65: Data { privateKey.publicKey.x963Representation }
    func signDER(_ message: Data, reason: String) async throws -> Data { try privateKey.signature(for: message).derRepresentation }
}

private struct FakeEnclaveFactory: HardwareKeyFactory {
    var failCreate = false
    func create() throws -> (blob: Data, key: any HardwareKey) {
        if failCreate { throw SecureEnclaveKeyError.unavailable }
        let key = P256.Signing.PrivateKey()
        return (key.rawRepresentation, FakeEnclaveKey(privateKey: key))
    }
    func open(blob: Data) throws -> any HardwareKey { FakeEnclaveKey(privateKey: try P256.Signing.PrivateKey(rawRepresentation: blob)) }
}

final class SecureEnclavePasskeyVaultTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-enclave-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: directory) }

    private func vault(failCreate: Bool = false) -> SecureEnclavePasskeyVault {
        SecureEnclavePasskeyVault(directory: directory, factory: FakeEnclaveFactory(failCreate: failCreate))
    }

    private func writeDescriptorMarker() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: directory.appendingPathComponent("wallet-descriptor.json"))
    }

    func testNothingStoredIsNone() async {
        let result = await vault().findExisting()
        XCTAssertEqual(result, .none)
    }

    func testRegisterThenAFreshVaultFindsTheSameKeyAndSignsWithIt() async throws {
        let registration = try await vault().register()
        try writeDescriptorMarker()

        let second = vault()
        let found = await second.findExisting()
        XCTAssertEqual(found, .found(credentialID: registration.credentialID))
        let signer = try await second.currentSigner()
        let assertion = try await signer.sign(challenge: Data(repeating: 7, count: 32))
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: assertion.signature, publicKey65: registration.publicKey65,
            authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON))
        XCTAssertEqual(assertion.credentialID, registration.credentialID)
    }

    func testTheKindIsSecureEnclave() { XCTAssertEqual(vault().kind, .secureEnclave) }

    func testAKeyWithoutADescriptorIsNotAWallet() async throws {
        _ = try await vault().register()
        let result = await vault().findExisting()
        XCTAssertEqual(result, .none, "the app quit before the wallet was saved: create a new one")
    }

    func testTheKeyFileIsPrivateAndHoldsNoPublicSecret() async throws {
        _ = try await vault().register()
        let url = directory.appendingPathComponent(SecureEnclavePasskeyVault.fileName)
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { $0.hasSuffix(".tmp") }
        XCTAssertTrue(leftovers.isEmpty)
    }

    func testACorruptKeyFileIsAnErrorNotANewWallet() async throws {
        try writeDescriptorMarker()
        try Data("garbage".utf8).write(to: directory.appendingPathComponent(SecureEnclavePasskeyVault.fileName))
        let result = await vault().findExisting()
        guard case .error = result else { return XCTFail("\(result)") }
    }

    func testAnUnreadableKeyBlobIsAnErrorNotANewWallet() async throws {
        try writeDescriptorMarker()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let bad = #"{"credentialId":"01020304","keyBlob":"00"}"#
        try Data(bad.utf8).write(to: directory.appendingPathComponent(SecureEnclavePasskeyVault.fileName))
        let result = await vault().findExisting()
        guard case .error = result else { return XCTFail("\(result)") }
    }

    func testRegisteringFailsInWordsWhenTheEnclaveIsUnavailable() async {
        do {
            _ = try await vault(failCreate: true).register()
            XCTFail("registered without a key")
        } catch { guard case .other = error else { return XCTFail("\(error)") } }
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent(SecureEnclavePasskeyVault.fileName).path),
                       "a failed key leaves no file behind")
    }

    func testSigningWithoutAKeyThrows() async {
        do {
            _ = try await vault().currentSigner()
            XCTFail("expected a throw")
        } catch { XCTAssertEqual(error as? VaultError, .noKey) }
    }

    // MARK: Which vault a Mac uses

    private func touch(_ name: String) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: directory.appendingPathComponent(name))
    }

    func testANewWalletOnAMacWithAnEnclaveUsesTheEnclave() {
        XCTAssertEqual(MacPasskeyVault.choose(directory: directory, enclaveAvailable: true, factory: FakeEnclaveFactory()).kind, .secureEnclave)
    }

    func testANewWalletOnAMacWithoutAnEnclaveUsesTheSoftwareKey() {
        XCTAssertEqual(MacPasskeyVault.choose(directory: directory, enclaveAvailable: false, factory: FakeEnclaveFactory()).kind, .software)
    }

    func testAnExistingSoftwareWalletKeepsItsKeyEvenWhenAnEnclaveExists() throws {
        try touch(SoftwarePasskeyVault.fileName)
        XCTAssertEqual(MacPasskeyVault.choose(directory: directory, enclaveAvailable: true, factory: FakeEnclaveFactory()).kind, .software,
                       "a wallet made before Touch ID is never moved to a new key, which would be a new address")
    }

    func testAnExistingEnclaveWalletKeepsItsKey() throws {
        try touch(SecureEnclavePasskeyVault.fileName)
        XCTAssertEqual(MacPasskeyVault.choose(directory: directory, enclaveAvailable: false, factory: FakeEnclaveFactory()).kind, .secureEnclave,
                       "the key file is there, so it is not silently swapped for a software one")
    }

    func testBothFilesPreferTheEnclave() throws {
        try touch(SecureEnclavePasskeyVault.fileName)
        try touch(SoftwarePasskeyVault.fileName)
        XCTAssertEqual(MacPasskeyVault.choose(directory: directory, enclaveAvailable: true, factory: FakeEnclaveFactory()).kind, .secureEnclave)
    }

    // MARK: The real Secure Enclave, as far as a test can go without a person at the sensor

    func testTheRealEnclaveMakesAKeyWithAValidPublicKeyIfThisBuildMay() throws {
        guard SecureEnclaveKey.isAvailable else { throw XCTSkip("no Secure Enclave on this machine") }
        let created: (blob: Data, key: any HardwareKey)
        do { created = try SecureEnclaveKey().create() } catch { throw XCTSkip("this build may not create Enclave keys: \(error)") }
        XCTAssertEqual(created.key.publicKey65.count, 65)
        XCTAssertEqual(created.key.publicKey65.first, 0x04)
        XCTAssertNoThrow(try P256.Signing.PublicKey(x963Representation: created.key.publicKey65))
        let reopened = try SecureEnclaveKey().open(blob: created.blob)
        XCTAssertEqual(reopened.publicKey65, created.key.publicKey65, "the stored handle opens the same key")
        XCTAssertFalse(created.blob.isEmpty)
    }
}
