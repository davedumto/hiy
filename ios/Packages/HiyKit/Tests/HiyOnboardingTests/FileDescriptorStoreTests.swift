import CryptoKit
import HiyCore
import XCTest
@testable import HiyOnboarding

final class FileDescriptorStoreTests: XCTestCase {
    private var directory: URL!
    private let descriptor = try! WalletDescriptor(
        credentialID: Data([1]), publicKey65: P256.Signing.PrivateKey().publicKey.x963Representation,
        cAddress: try! StellarAddress(kind: .contract, payload: Data(repeating: 3, count: 32)), network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))

    override func setUp() { directory = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-\(UUID().uuidString)") }
    override func tearDown() { try? FileManager.default.removeItem(at: directory) }

    func testSaveCreatesDirectoriesAndLoadReturnsTheSame() async throws {
        let store = FileDescriptorStore(url: directory.appendingPathComponent("a/b/wallet.json"))
        let empty = try await store.load()
        XCTAssertNil(empty)
        try await store.save(descriptor)
        let loaded = try await store.load()
        XCTAssertEqual(loaded, descriptor)
    }

    func testASecondSaveNeverOverwrites() async throws {
        let store = FileDescriptorStore(url: directory.appendingPathComponent("wallet.json"))
        try await store.save(descriptor)
        do { try await store.save(descriptor); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .alreadyExists) }
    }

    func testCorruptAndNewerFilesAreReportedNotCrashed() async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("wallet.json")
        let store = FileDescriptorStore(url: url)
        try Data("nope".utf8).write(to: url)
        do { _ = try await store.load(); XCTFail() } catch { guard case .corrupt? = error as? DescriptorStoreError else { return XCTFail("\(error)") } }
        try Data(#"{"version":5}"#.utf8).write(to: url)
        do { _ = try await store.load(); XCTFail() } catch { XCTAssertEqual(error as? DescriptorStoreError, .unsupportedVersion(5)) }
    }
}
