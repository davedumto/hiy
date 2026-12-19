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
        let payment = OutgoingPayment(
            from: descriptor.cAddress, route: .address(recipient), amount: try USDCAmount(parsing: "1.5"), reason: "live test", claimID: .random())
        let receipt = try await service.send(payment, idempotencyKey: RelayClient.newIdempotencyKey())
        print("LIVE sent tx=\(receipt.txHash) confirmed=\(receipt.confirmed)")
        XCTAssertTrue(receipt.confirmed)

        // 4. Balances on chain.
        let after = try await reader.balance(of: descriptor.cAddress)
        let recipientAfter = try await reader.balance(of: recipient)
        XCTAssertEqual(after.baseUnits, 35_000_000)
        XCTAssertEqual(recipientAfter.baseUnits - recipientBefore.baseUnits, 15_000_000)

        // 5. Sending more than is held fails in words, and moves nothing.
        let tooMuch = OutgoingPayment(
            from: descriptor.cAddress, route: .address(recipient), amount: try USDCAmount(parsing: "100"), reason: "live test", claimID: .random())
        do {
            _ = try await service.send(tooMuch, idempotencyKey: RelayClient.newIdempotencyKey())
            XCTFail("an overdraft was sent")
        } catch {
            print("LIVE overdraft refused: \(error.message) (\(error.reason))")
        }
        let final = try await reader.balance(of: descriptor.cAddress)
        XCTAssertEqual(final.baseUnits, 35_000_000)
    }

    // MARK: Escrow, end to end through the app model

    private struct LiveWallet {
        let descriptor: WalletDescriptor
        let signer: AuthEntrySigner
        let service: RelaySendService
        let repository: RelayPaymentsRepository
    }

    @MainActor
    private func liveWallet(_ network: NetworkConfig, _ relay: RelayClient, relayer: any RelayerClient) async throws -> LiveWallet {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-live-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let vault = SoftwarePasskeyVault(directory: directory)
        let machine = OnboardingMachine(
            probe: vault, registrar: vault, store: FileDescriptorStore(url: directory.appendingPathComponent("wallet-descriptor.json")),
            deriver: LocalAddressDeriver(network: network, relay: relay), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: network.name))
        await machine.start()
        await machine.createWallet()
        machine.skipName()
        let state = machine.state
        let descriptor = try XCTUnwrap(state.descriptor, "wallet not ready: \(state)")
        let signer = AuthEntrySigner(
            network: network,
            signer: try WebAuthnSigner(verifier: network.webauthnVerifier, publicKey65: descriptor.publicKey65, credentialID: descriptor.credentialID),
            passkey: try await vault.passkeySigner())
        let service = RelaySendService(
            relay: relay, signer: signer, account: .init(credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65), relayer: relayer)
        let repository = RelayPaymentsRepository(
            relay: relay, relayer: relayer, identity: .init(credentialID: descriptor.credentialID, publicKey65: descriptor.publicKey65), makeSigner: { signer })
        return LiveWallet(descriptor: descriptor, signer: signer, service: service, repository: repository)
    }

    /// Needs a relay started with HIY_DEV_SKIP_ATTEST=true, HIY_DEV_OTP=true and HIY_DEV_OTP_PATH, the escrow deployed and the
    /// attester key in relay/.env. HIY_LIVE_OTP_FILE is that OTP path.
    @MainActor
    func testEscrowRoundTripThroughTheAppModelOnTestnet() async throws {
        guard let urlText = ProcessInfo.processInfo.environment["HIY_LIVE_RELAY"], let relayURL = URL(string: urlText) else {
            throw XCTSkip("HIY_LIVE_RELAY is not set")
        }
        guard let otpPath = ProcessInfo.processInfo.environment["HIY_LIVE_OTP_FILE"] else { throw XCTSkip("HIY_LIVE_OTP_FILE is not set") }
        let network = try NetworkConfig.bundledTestnet()
        XCTAssertNotNil(network.escrowContract, "the bundled testnet config has the deployed escrow")
        let relay = RelayClient(baseURL: relayURL, network: network)
        let log = SponsorshipLog()
        let relayer = HiyRelayerClient(relay: relay, log: log)
        let reader = USDCBalanceReader(network: network)

        // The Mac user (me) and a face standing in for another Hiy user.
        let me = try await liveWallet(network, relay, relayer: relayer)
        let face = try await liveWallet(network, relay, relayer: relayer)
        try fund(me.descriptor.cAddress, usdc: "5")
        try fund(face.descriptor.cAddress, usdc: "5")

        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: me.descriptor.credentialID)), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(me.descriptor), deriver: FakeAddressDeriver(derived: me.descriptor.cAddress, crossCheck: .match),
            profile: InMemoryProfileStore(), configuration: OnboardingConfiguration(networkName: network.name))
        await machine.start()
        let model = AppModel(machine: machine, services: MacServices(
            balance: reader, makeSendService: { _ in me.service }, makePayments: { _ in me.repository },
            copyToPasteboard: { _ in }, openSystemSettings: {}))
        func balance() async throws -> Int64 { try await reader.balance(of: me.descriptor.cAddress).baseUnits }
        let amount = try USDCAmount(parsing: "1.5")

        // 1. A face pays me. It shows as an incoming card; accepting releases it to me.
        let incoming = ClaimID.random()
        _ = try await face.service.send(
            OutgoingPayment(from: face.descriptor.cAddress, route: .hiyAccount(me.descriptor.cAddress), amount: amount, reason: "Taxi", claimID: incoming),
            idempotencyKey: RelayClient.newIdempotencyKey())
        let start = try await balance()
        model.refreshPayments(); await model.waitForPayments()
        let conversationID = try XCTUnwrap(model.paymentConversations.first?.id)
        let card = try XCTUnwrap((model.threads[conversationID] ?? []).compactMap { item -> PaymentCard? in if case .payment(let c) = item { c } else { nil } }.first)
        XCTAssertEqual(card.status, .incoming)
        model.acceptIncoming(id: card.id); await model.waitForSettlements()
        let afterAccept = try await balance()
        print("LIVE accept: balance \(start) -> \(afterAccept)")
        XCTAssertEqual(afterAccept - start, amount.baseUnits, "accepting released the money to me")

        // 2. The face pays me again; I decline and it goes back to the face.
        let declined = ClaimID.random()
        let faceBefore = try await reader.balance(of: face.descriptor.cAddress).baseUnits
        _ = try await face.service.send(
            OutgoingPayment(from: face.descriptor.cAddress, route: .hiyAccount(me.descriptor.cAddress), amount: amount, reason: "Lunch", claimID: declined),
            idempotencyKey: RelayClient.newIdempotencyKey())
        model.refreshPayments(); await model.waitForPayments()
        model.declineIncoming(id: PaymentCard.id(for: declined)); await model.waitForSettlements()
        let faceAfter = try await reader.balance(of: face.descriptor.cAddress).baseUnits
        XCTAssertEqual(faceAfter, faceBefore, "declining returned the money to the sender")
        let afterDecline = try await balance()
        XCTAssertEqual(afterDecline, afterAccept, "and it never touched my balance")

        // 3. I pay a phone number. The money is locked (my balance claims), the card waits, a code claims it for the face.
        let phone = "+2348012345678"
        let locked = ClaimID.random()
        let beforeLock = try await balance()
        _ = try await me.service.send(
            OutgoingPayment(from: me.descriptor.cAddress, route: .phone(phone), amount: amount, reason: "Dinner", claimID: locked),
            idempotencyKey: RelayClient.newIdempotencyKey())
        let afterLock = try await balance()
        XCTAssertEqual(afterLock, beforeLock - amount.baseUnits, "the escrow holds it")
        model.refreshPayments(); await model.waitForPayments()
        let waiting = (model.threads.values.flatMap { $0 }.compactMap { item -> PaymentCard? in if case .payment(let c) = item { c } else { nil } })
            .first { $0.claimID == locked }
        guard case .waiting(let expiresAt)? = waiting?.status else { return XCTFail("not waiting: \(String(describing: waiting?.status))") }
        XCTAssertEqual(expiresAt.timeIntervalSinceNow, 86_400, accuracy: 120, "24 hours from creation")

        try await relay.phoneStart(claimID: locked, phone: phone)
        let code = try XCTUnwrap(
            try String(contentsOfFile: otpPath, encoding: .utf8).split(separator: "\n").last.flatMap {
                (try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])?["code"] as? String
            }, "the development OTP file has no code")
        let faceBeforeClaim = try await reader.balance(of: face.descriptor.cAddress).baseUnits
        try await face.repository.settleWithPhone(.accept, claimID: locked, phone: phone, code: code, as: face.descriptor.cAddress)
        let faceAfterClaim = try await reader.balance(of: face.descriptor.cAddress).baseUnits
        XCTAssertEqual(faceAfterClaim - faceBeforeClaim, amount.baseUnits, "the phone code claimed it")

        let sponsored = await log.entries.map(\.kind)
        print("LIVE sponsored: \(sponsored)")
        XCTAssertTrue(sponsored.contains(.create) && sponsored.contains(.claim) && sponsored.contains(.decline))
    }
}
