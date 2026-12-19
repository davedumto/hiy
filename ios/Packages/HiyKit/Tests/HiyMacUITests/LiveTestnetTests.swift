import HiyCore
import HiyOnboarding
import HiyPasskey
import HiyStellar
import HiyTestSupport
import XCTest
@testable import HiyMacUI

/// The whole Mac money path on testnet, with nothing faked: a new wallet from the software passkey, funded from
/// the relay account, a real send through `RelaySendService` to a sample person's address, and the balances read
/// back from the chain. Runs only when HIY_LIVE_RELAY is set to a relay started with HIY_DEV_SKIP_ATTEST=true.
final class LiveTestnetTests: XCTestCase {
    private func fund(_ address: StellarAddress, usdc: String) throws {
        let relayDir = try RepoFiles.repoFile("relay")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["npm", "run", "--silent", "fund:wallet", "--", address.string, usdc]
        process.currentDirectoryURL = relayDir
        let out = Pipe()
        process.standardOutput = out
        process.standardError = out
        try process.run()
        process.waitUntilExit()
        let text = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        XCTAssertEqual(process.terminationStatus, 0, "funding failed: \(text.suffix(400))")
    }

    func testCreateFundSendAndReadBalances() async throws {
        guard let urlText = ProcessInfo.processInfo.environment["HIY_LIVE_RELAY"], let relayURL = URL(string: urlText) else {
            throw XCTSkip("HIY_LIVE_RELAY is not set")
        }
        let network = try NetworkConfig.bundledTestnet()
        let relay = RelayClient(baseURL: relayURL, network: network)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }

        // 1. A new wallet, through the same machine the app uses.
        let vault = SoftwarePasskeyVault(directory: directory)
        let machine = await MainActor.run {
            OnboardingMachine(
                probe: vault, registrar: vault, store: FileDescriptorStore(url: directory.appendingPathComponent("wallet-descriptor.json")),
                deriver: LocalAddressDeriver(network: network, relay: relay), profile: InMemoryProfileStore(),
                configuration: OnboardingConfiguration(networkName: network.name))
        }
        await machine.start()
        await machine.createWallet()
        await machine.skipName()
        let state = await machine.state
        guard let descriptor = state.descriptor else { return XCTFail("wallet not ready: \(state)") }
        let crossCheck = await machine.crossCheck
        print("LIVE wallet \(descriptor.cAddress.string) crossCheck=\(crossCheck)")

        // 2. Money in.
        let reader = USDCBalanceReader(network: network)
        let before = try await reader.balance(of: descriptor.cAddress)
        XCTAssertEqual(before, .zero, "a new wallet starts empty")
        try fund(descriptor.cAddress, usdc: "5")
        let funded = try await reader.balance(of: descriptor.cAddress)
        XCTAssertEqual(funded.baseUnits, 50_000_000)

        // 3. A real send, exactly as the app builds it.
        let passkey = try await vault.passkeySigner()
        let signer = try WebAuthnSigner(verifier: network.webauthnVerifier, publicKey65: descriptor.publicKey65, credentialID: descriptor.credentialID)
        let service = RelaySendService(
            relay: relay, signer: AuthEntrySigner(network: network, signer: signer, passkey: passkey),
            account: .init(credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65))
        let recipient = try XCTUnwrap(SampleData.tobi.address)
        let recipientBefore = try await reader.balance(of: recipient)
        let intent = try TransferIntent(from: descriptor.cAddress, to: recipient, amount: USDCAmount(parsing: "1.5"))
        let receipt = try await service.send(intent: intent, idempotencyKey: RelayClient.newIdempotencyKey())
        print("LIVE sent tx=\(receipt.txHash) confirmed=\(receipt.confirmed)")
        XCTAssertTrue(receipt.confirmed)

        // 4. Balances on chain.
        let after = try await reader.balance(of: descriptor.cAddress)
        let recipientAfter = try await reader.balance(of: recipient)
        XCTAssertEqual(after.baseUnits, 35_000_000)
        XCTAssertEqual(recipientAfter.baseUnits - recipientBefore.baseUnits, 15_000_000)

        // 5. Sending more than is held fails in words, and moves nothing.
        let tooMuch = try TransferIntent(from: descriptor.cAddress, to: recipient, amount: USDCAmount(parsing: "100"))
        do {
            _ = try await service.send(intent: tooMuch, idempotencyKey: RelayClient.newIdempotencyKey())
            XCTFail("an overdraft was sent")
        } catch {
            print("LIVE overdraft refused: \(error.message) (\(error.reason))")
        }
        let final = try await reader.balance(of: descriptor.cAddress)
        XCTAssertEqual(final.baseUnits, 35_000_000)
    }
}
