import CryptoKit
import HiyCore
import Security
import XCTest
@testable import HiyOnboarding

/// The real `SecItem` calls are not exercised here (a synchronizable item needs the iCloud Keychain
/// entitlement of a signed app): the tests assert what is asked of the Keychain, and how its answers are read.
final class KeychainDescriptorStoreTests: XCTestCase {
    private let descriptor = try! WalletDescriptor(
        credentialID: Data([1, 2, 3, 4]), publicKey65: P256.Signing.PrivateKey().publicKey.x963Representation,
        cAddress: try! StellarAddress(kind: .contract, payload: Data(repeating: 0x22, count: 32)), network: "testnet",
        createdAt: Date(timeIntervalSince1970: 1_766_000_000))

    func testTheSavedItemIsASynchronizableGenericPasswordAvailableAfterFirstUnlock() async throws {
        let backend = InMemoryKeychainBackend()
        try await KeychainDescriptorStore(backend: backend).save(descriptor)
        let attributes = try XCTUnwrap(backend.addedAttributes.withLock { $0.first })
        XCTAssertEqual(attributes[kSecClass as String] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(attributes[kSecAttrService as String] as? String, "app.hiy.wallet-descriptor")
        XCTAssertEqual(attributes[kSecAttrAccount as String] as? String, "wallet")
        XCTAssertEqual(attributes[kSecAttrSynchronizable as String] as? Bool, true)
        XCTAssertEqual(attributes[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlock as String)
        XCTAssertEqual(attributes[kSecValueData as String] as? Data, try descriptor.encoded())
        XCTAssertNil(attributes[kSecAttrAccessControl as String], "no biometric gate: reading the descriptor must not need Face ID")
        XCTAssertNil(attributes[kSecAttrAccessGroup as String])
    }

    func testTheItemHoldsOnlyPublicData() throws {
        let json = String(decoding: try descriptor.encoded(), as: UTF8.self)
        XCTAssertFalse(json.lowercased().contains("secret"))
        XCTAssertFalse(json.lowercased().contains("private"))
        XCTAssertEqual(Set(try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]).keys),
                       ["version", "credentialId", "publicKey", "cAddress", "network", "createdAt"])
    }

    func testLoadAsksForTheItemWhetherOrNotItHasSyncedYet() async throws {
        let backend = InMemoryKeychainBackend()
        _ = try await KeychainDescriptorStore(backend: backend).load()
        let query = try XCTUnwrap(backend.queries.withLock { $0.first })
        XCTAssertEqual(query[kSecAttrSynchronizable as String] as? String, kSecAttrSynchronizableAny as String)
        XCTAssertEqual(query[kSecAttrService as String] as? String, "app.hiy.wallet-descriptor")
        XCTAssertEqual(query[kSecReturnData as String] as? Bool, true)
        XCTAssertEqual(query[kSecMatchLimit as String] as? String, kSecMatchLimitOne as String)
    }

    func testSaveThenLoadReturnsTheSameDescriptor() async throws {
        let store = KeychainDescriptorStore(backend: InMemoryKeychainBackend())
        let before = try await store.load()
        XCTAssertNil(before)
        try await store.save(descriptor)
        let after = try await store.load()
        XCTAssertEqual(after, descriptor)
    }

    func testSaveNeverOverwritesAndDoesNotEvenTryToAdd() async throws {
        let backend = InMemoryKeychainBackend()
        let store = KeychainDescriptorStore(backend: backend)
        try await store.save(descriptor)
        do {
            try await store.save(descriptor)
            XCTFail("a second save must fail")
        } catch {
            XCTAssertEqual(error as? DescriptorStoreError, .alreadyExists)
        }
        XCTAssertEqual(backend.addedAttributes.withLock { $0.count }, 1, "the second save stopped at the existence check")
    }

    func testAnItemThisVersionCannotReadStillBlocksASave() async throws {
        let backend = InMemoryKeychainBackend()
        backend.items.withLock { $0 = [Data(#"{"version":9}"#.utf8)] }
        let store = KeychainDescriptorStore(backend: backend)
        do { try await store.save(descriptor); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .alreadyExists) }
        do { _ = try await store.load(); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .unsupportedVersion(9)) }
    }

    func testADuplicateReportedByTheKeychainIsAlreadyExists() async {
        let backend = InMemoryKeychainBackend()
        backend.copyStatuses.withLock { $0 = [errSecItemNotFound] }
        backend.addStatuses.withLock { $0 = [errSecDuplicateItem] }
        do { try await KeychainDescriptorStore(backend: backend).save(descriptor); XCTFail() } catch {
            XCTAssertEqual(error as? DescriptorStoreError, .alreadyExists)
        }
    }

    func testOtherKeychainFailuresCarryTheirStatus() async {
        let backend = InMemoryKeychainBackend()
        backend.copyStatuses.withLock { $0 = [errSecItemNotFound, errSecInteractionNotAllowed] }
        backend.addStatuses.withLock { $0 = [errSecMissingEntitlement] }
        let store = KeychainDescriptorStore(backend: backend)
        do { try await store.save(descriptor); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .keychain(errSecMissingEntitlement)) }
        do { _ = try await store.load(); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .keychain(errSecInteractionNotAllowed)) }
    }

    func testCorruptDataIsCorruptNotACrash() async {
        let backend = InMemoryKeychainBackend()
        backend.items.withLock { $0 = [Data("not json".utf8)] }
        do { _ = try await KeychainDescriptorStore(backend: backend).load(); XCTFail() } catch {
            guard case .corrupt? = error as? DescriptorStoreError else { return XCTFail("\(error)") }
        }
    }

    func testASaveThatFailsToReadItsExistenceCheckStillAttemptsTheAdd() async throws {
        // An unreadable existence check must not block creating a wallet; the add itself reports a duplicate.
        let backend = InMemoryKeychainBackend()
        backend.copyStatuses.withLock { $0 = [errSecInteractionNotAllowed] }
        try await KeychainDescriptorStore(backend: backend).save(descriptor)
        XCTAssertEqual(backend.addedAttributes.withLock { $0.count }, 1)
    }
}
