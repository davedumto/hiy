import HiyCore
import XCTest
@testable import HiyStellar

/// A call counter a `@Sendable` closure can use.
private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func increment() { lock.lock(); value += 1; lock.unlock() }
    var count: Int { lock.lock(); defer { lock.unlock() }; return value }
}

final class RelayerClientTests: XCTestCase {
    private var world: EscrowWorld!
    private var chain: VectorChain!
    private let now = Date(timeIntervalSince1970: 1_797_553_800)
    private let key = "7a1f0c9e-2b44-4d3e-8c15-6e9d0a3b5f72"

    override func setUpWithError() throws {
        world = try EscrowWorld()
        chain = try VectorChain()
    }

    private func make(_ replies: [MockTransport.Reply]) -> (HiyRelayerClient, MockTransport, SponsorshipLog) {
        let transport = MockTransport(replies)
        let log = SponsorshipLog(now: { [now] in now })
        let relay = RelayClient(baseURL: URL(string: "https://relay.example")!, network: world.network, transport: transport)
        return (HiyRelayerClient(relay: relay, log: log), transport, log)
    }

    private func reply(_ json: String, status: Int = 200) -> MockTransport.Reply { .init(status: status, body: Data(json.utf8)) }

    private func submitReply(_ status: String, hash: String = Sample.tx1) -> MockTransport.Reply {
        reply(#"{"txHash":"\#(hash)","status":"\#(status)"}"#)
    }

    private func signed() -> SignedAuthEntry {
        SignedAuthEntry(entryXDR: "AAAA", signatureExpirationLedger: 6_324_200, digest: chain.digest, assertion: chain.assertion)
    }

    private func prepared(_ intent: EscrowIntent) -> PreparedInvocation {
        PreparedInvocation(
            prepared: PreparedHiy(preparedID: "prep_1", authEntryXDR: "AAAA", latestLedger: 1, networkPassphrase: world.network.passphrase),
            intent: intent)
    }

    // MARK: HiyRelayerClient

    func testPrepareDelegatesToTheV2EndpointAndKeepsTheIntent() async throws {
        let sample = try RelayFixture("prepare-create", directory: "relay-v2")
        let (relayer, transport, log) = make([sample.replying()])
        let result = try await relayer.prepare(world.createPhone(), recipientPhone: Sample.phone, reason: "Dinner on Friday", idempotencyKey: key)
        XCTAssertEqual(result.intent, world.createPhone())
        XCTAssertEqual(result.preparedID, "prep_01J2ESCROWCREATE0000000001")
        XCTAssertEqual(result.latestLedger, 6_324_100)
        XCTAssertFalse(result.authEntryXDR.isEmpty)
        let requests = await transport.requests
        XCTAssertEqual(requests.first?.url?.path, "/v1/claims/prepare")
        let logged = await log.entries
        XCTAssertEqual(logged, [], "preparing costs nothing")
    }

    func testSubmitLogsTheSponsoredCreate() async throws {
        let (relayer, transport, log) = make([submitReply("success")])
        let result = try await relayer.submit(prepared(world.createPhone()), signed: signed())
        XCTAssertEqual(result.txHash, Sample.tx1)
        XCTAssertEqual(result.status, .success)
        let requests = await transport.requests
        XCTAssertEqual(requests.first?.url?.path, "/v1/claims/submit")

        let entries = await log.entries
        XCTAssertEqual(entries, [SponsoredTransaction(kind: .create, account: world.sender, claimID: world.claimID, txHash: Sample.tx1, date: now)])
        let viaClient = await relayer.sponsoredLog()
        XCTAssertEqual(viaClient, entries)
    }

    func testSubmitLogsClaimAndDeclineWithTheRecipientAccount() async throws {
        let (relayer, _, log) = make([submitReply("success", hash: Sample.tx1), submitReply("pending", hash: Sample.tx2)])
        _ = try await relayer.submit(prepared(world.accept()), signed: signed())
        _ = try await relayer.submit(prepared(world.decline()), signed: signed())
        let entries = await log.entries
        XCTAssertEqual(entries.map(\.kind), [.accept, .decline])
        XCTAssertEqual(entries.map(\.account), [world.recipient, world.recipient])
        XCTAssertEqual(entries.map(\.txHash), [Sample.tx1, Sample.tx2])
        XCTAssertEqual(entries.map(\.claimID), [world.claimID, world.claimID])
    }

    func testAPendingTransactionIsLoggedAndAFailedOneIsNot() async throws {
        let (relayer, _, log) = make([submitReply("pending"), submitReply("failed"), submitReply("rejected"), submitReply("prepared")])
        let results = [
            try await relayer.submit(prepared(world.createPhone()), signed: signed()),
            try await relayer.submit(prepared(world.createPhone()), signed: signed()),
            try await relayer.submit(prepared(world.createPhone()), signed: signed()),
            try await relayer.submit(prepared(world.createPhone()), signed: signed()),
        ]
        XCTAssertEqual(results.map(\.status), [.pending, .failed, .rejected, .prepared], "the caller still sees what happened")
        let entries = await log.entries
        XCTAssertEqual(entries.count, 1)
        XCTAssertEqual(entries.first?.kind, .create)
    }

    func testNothingIsLoggedWhenACallFails() async throws {
        let body = #"{"error":{"code":"simulation_failed","message":"no","cause":"Error(Contract, #5)"}}"#
        let (relayer, _, log) = make([reply(body, status: 422), reply(body, status: 409), reply("<html>", status: 502), reply(#"{"txHash":"short","status":"success"}"#)])
        let attestation = try ClaimAttestation(signature: Data(count: 64), validUntil: 1, op: .accept)
        await XCTAssertThrowsAsync(try await relayer.submit(prepared(world.createPhone()), signed: signed())) { XCTAssertTrue($0 is RelayError) }
        await XCTAssertThrowsAsync(try await relayer.refund(claimID: world.claimID, idempotencyKey: key)) { XCTAssertTrue($0 is RelayError) }
        await XCTAssertThrowsAsync(try await relayer.submitAttested(claimID: world.claimID, recipient: world.recipient, attestation: attestation, idempotencyKey: key)) {
            XCTAssertEqual($0 as? RelayError, .unexpectedStatus(502))
        }
        await XCTAssertThrowsAsync(try await relayer.refund(claimID: world.claimID, idempotencyKey: key)) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
        let entries = await log.entries
        XCTAssertEqual(entries, [])
    }

    func testNothingIsLoggedForATransportFailureOrABadRequest() async throws {
        let transport = MockTransport(failing: URLError(.timedOut))
        let log = SponsorshipLog()
        let relayer = HiyRelayerClient(relay: RelayClient(baseURL: URL(string: "https://relay.example")!, network: world.network, transport: transport), log: log)
        await XCTAssertThrowsAsync(try await relayer.refund(claimID: world.claimID, idempotencyKey: key)) {
            guard case .transport? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
        await XCTAssertThrowsAsync(try await relayer.refund(claimID: world.claimID, idempotencyKey: "bad key")) { XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey) }
        await XCTAssertThrowsAsync(try await relayer.prepare(world.createKnown(), recipientPhone: nil, reason: nil, idempotencyKey: key)) {
            XCTAssertEqual($0 as? ClaimRequestError, .reasonMissing)
        }
        let entries = await log.entries
        XCTAssertEqual(entries, [])
    }

    func testAttestedAcceptAndDeclineAreLoggedWithTheirOp() async throws {
        let (relayer, transport, log) = make([submitReply("success", hash: Sample.tx2), submitReply("success", hash: Sample.tx3)])
        let claim = try ClaimAttestation(signature: Data(repeating: 1, count: 64), validUntil: 5, op: .accept)
        let decline = try ClaimAttestation(signature: Data(repeating: 2, count: 64), validUntil: 5, op: .decline)
        _ = try await relayer.submitAttested(claimID: world.claimID, recipient: world.recipient, attestation: claim, idempotencyKey: key)
        _ = try await relayer.submitAttested(claimID: world.claimID, recipient: world.recipient, attestation: decline, idempotencyKey: key)
        let entries = await log.entries
        XCTAssertEqual(entries.map(\.kind), [.accept, .decline])
        XCTAssertEqual(entries.map(\.account), [world.recipient, world.recipient])
        let requests = await transport.requests
        XCTAssertEqual(requests.map { $0.url?.path }, ["/v1/claims/accept", "/v1/claims/accept"])
    }

    func testRefundIsLoggedWithoutAnAccount() async throws {
        let (relayer, transport, log) = make([submitReply("success", hash: Sample.tx3)])
        let result = try await relayer.refund(claimID: world.claimID, idempotencyKey: key)
        XCTAssertEqual(result.txHash, Sample.tx3)
        let requests = await transport.requests
        XCTAssertEqual(requests.first?.url?.path, "/v1/claims/refund")
        let entries = await log.entries
        XCTAssertEqual(entries, [SponsoredTransaction(kind: .refund, account: nil, claimID: world.claimID, txHash: Sample.tx3, date: now)])
    }

    func testTheLogKeepsOrderAcrossKinds() async throws {
        let (relayer, _, _) = make([submitReply("success", hash: Sample.tx1), submitReply("success", hash: Sample.tx2), submitReply("success", hash: Sample.tx3)])
        _ = try await relayer.submit(prepared(world.createPhone()), signed: signed())
        _ = try await relayer.submit(prepared(world.accept()), signed: signed())
        _ = try await relayer.refund(claimID: world.claimID, idempotencyKey: key)
        let entries = await relayer.sponsoredLog()
        XCTAssertEqual(entries.map(\.kind), [.create, .accept, .refund])
        XCTAssertEqual(entries.map(\.txHash), [Sample.tx1, Sample.tx2, Sample.tx3])
    }

    // MARK: SponsorshipLog

    func testTheLogRefusesAnythingButATransactionHash() async {
        let log = SponsorshipLog()
        let bad = ["", "abc", String(repeating: "A", count: 64), String(repeating: "g", count: 64), String(repeating: "a", count: 65), "SBXSAZ" + String(repeating: "a", count: 58)]
        for text in bad {
            let recorded = await log.record(kind: .create, account: nil, claimID: nil, txHash: text)
            XCTAssertFalse(recorded, text)
        }
        let entries = await log.entries
        XCTAssertEqual(entries, [])
        let ok = await log.record(kind: .create, account: nil, claimID: nil, txHash: Sample.tx1)
        XCTAssertTrue(ok)
    }

    func testTheLogForgetsTheOldestPastItsCapacity() async {
        let log = SponsorshipLog(capacity: 3)
        let hashes = ["1", "2", "3", "4", "5"].map { String(repeating: $0, count: 64) }
        for hash in hashes { await log.record(kind: .refund, account: nil, claimID: nil, txHash: hash) }
        let entries = await log.entries
        XCTAssertEqual(entries.map(\.txHash), Array(hashes.suffix(3)))
    }

    func testACapacityOfZeroStillKeepsTheLatest() async {
        let log = SponsorshipLog(capacity: 0)
        await log.record(kind: .refund, account: nil, claimID: nil, txHash: Sample.tx1)
        await log.record(kind: .refund, account: nil, claimID: nil, txHash: Sample.tx2)
        let entries = await log.entries
        XCTAssertEqual(entries.map(\.txHash), [Sample.tx2])
    }

    func testTheLogIsSafeUnderConcurrentWrites() async {
        let log = SponsorshipLog()
        await withTaskGroup(of: Void.self) { group in
            for index in 0..<100 {
                group.addTask { await log.record(kind: .create, account: nil, claimID: nil, txHash: String(format: "%064x", index)) }
            }
        }
        let entries = await log.entries
        XCTAssertEqual(entries.count, 100)
        XCTAssertEqual(Set(entries.map(\.txHash)).count, 100)
    }

    func testTheDefaultClockStampsEntriesWithTheCurrentTime() async {
        let log = SponsorshipLog()
        let before = Date()
        await log.record(kind: .create, account: nil, claimID: nil, txHash: Sample.tx1)
        let entries = await log.entries
        let date = entries.first?.date ?? .distantPast
        XCTAssertGreaterThanOrEqual(date, before)
        XCTAssertLessThanOrEqual(date, Date())
    }

    // MARK: Public data only

    func testALogEntryHasExactlyTheDocumentedPublicFields() throws {
        let entry = SponsoredTransaction(kind: .create, account: world.sender, claimID: world.claimID, txHash: Sample.tx1, date: now)
        let labels = Mirror(reflecting: entry).children.compactMap(\.label)
        XCTAssertEqual(labels, ["kind", "account", "claimID", "txHash", "date"])
        for (label, value) in Mirror(reflecting: entry).children {
            let typeName = String(describing: type(of: value))
            XCTAssertTrue(["SponsoredKind", "Optional<StellarAddress>", "Optional<ClaimID>", "String", "Date"].contains(typeName), "\(label ?? "?"): \(typeName)")
        }
        let forbidden = ["key", "secret", "token", "seed", "phone", "code", "reason", "attestation", "signature", "password"]
        for label in labels {
            for word in forbidden { XCTAssertFalse(label.lowercased().contains(word), "\(label) looks like secret material") }
        }
    }

    func testTheEncodedLogHoldsNoSecretOrPrivateValueFromTheFlow() async throws {
        let (relayer, _, log) = make([submitReply("success", hash: Sample.tx1), submitReply("success", hash: Sample.tx2)])
        let signedEntry = signed()
        let attestation = try ClaimAttestation(signature: try Data(hexString: Sample.attestationHex), validUntil: 1_797_640_200, op: .accept)
        _ = try await relayer.submit(prepared(world.createPhone()), signed: signedEntry)
        _ = try await relayer.submitAttested(claimID: world.claimID, recipient: world.recipient, attestation: attestation, idempotencyKey: key)

        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let text = String(decoding: try encoder.encode(await log.entries), as: UTF8.self)
        let privateValues = [Sample.phone, "Dinner on Friday", Sample.attestationHex, signedEntry.entryXDR, key, "123456", signedEntry.assertion.signature.hexString]
        for value in privateValues { XCTAssertFalse(text.contains(value), "the log leaked \(value)") }
        XCTAssertFalse(text.contains("\"S"), "no secret seed")
        XCTAssertTrue(text.contains(Sample.tx1) && text.contains(Sample.sender) && text.contains(Sample.claim1), "public data is there: \(text)")
        XCTAssertEqual(try JSONDecoder.iso8601.decode([SponsoredTransaction].self, from: Data(text.utf8)).count, 2, "and it round-trips")
    }

    func testKindsMatchTheRelaysSponsoredKinds() {
        XCTAssertEqual([SponsoredKind.create, .accept, .decline, .refund].map(\.rawValue), ["create", "accept", "decline", "refund"])
    }

    // MARK: ManagedRelayerClient

    func testTheManagedPlaceholderFailsClosedOnEveryOperation() async throws {
        let calls = Counter()
        let managed = ManagedRelayerClient(baseURL: URL(string: "https://managed.example")!, apiKey: { calls.increment(); return "unit-test-key-0000" })
        let attestation = try ClaimAttestation(signature: Data(count: 64), validUntil: 1, op: .accept)

        func assertNotConfigured(_ label: String, _ operation: () async throws -> Void) async {
            do {
                try await operation()
                XCTFail("\(label): must throw")
            } catch {
                guard case .notConfigured(let message)? = error as? RelayerError else { return XCTFail("\(label): \(error)") }
                XCTAssertTrue(message.contains("API key"), message)
                XCTAssertTrue(message.contains("D-042"), message)
                XCTAssertEqual(message, ManagedRelayerClient.notConfiguredMessage)
            }
        }
        await assertNotConfigured("prepare") { _ = try await managed.prepare(self.world.createPhone(), recipientPhone: Sample.phone, reason: "x", idempotencyKey: self.key) }
        await assertNotConfigured("submit") { _ = try await managed.submit(self.prepared(self.world.accept()), signed: self.signed()) }
        await assertNotConfigured("attested") {
            _ = try await managed.submitAttested(claimID: self.world.claimID, recipient: self.world.recipient, attestation: attestation, idempotencyKey: self.key)
        }
        await assertNotConfigured("refund") { _ = try await managed.refund(claimID: self.world.claimID, idempotencyKey: self.key) }
        XCTAssertEqual(calls.count, 0, "the key provider is never called: the placeholder never reads the key")
        let entries = await managed.sponsoredLog()
        XCTAssertEqual(entries, [])
    }

    func testTheManagedPlaceholderNeverPrintsTheKey() {
        let managed = ManagedRelayerClient(baseURL: URL(string: "https://managed.example")!, apiKey: { "unit-test-key-0000" })
        XCTAssertFalse(String(describing: managed).contains("unit-test-key-0000"))
        XCTAssertFalse(String(reflecting: managed).contains("unit-test-key-0000"))
        XCTAssertFalse(RelayerError.notConfigured(ManagedRelayerClient.notConfiguredMessage).description.contains("unit-test-key-0000"))
    }

    func testRelayerErrorsDescribeThemselves() {
        let error = RelayerError.notConfigured("why")
        XCTAssertEqual(error.description, "relayer not configured: why")
        XCTAssertEqual(error.errorDescription, error.description)
        XCTAssertEqual(error.localizedDescription, error.description)
    }

    // MARK: One interface

    func testBothImplementationsAreUsedThroughTheSameInterface() async throws {
        let hiy = make([try RelayFixture("refund", directory: "relay-v2").replying()]).0
        let managed = ManagedRelayerClient(baseURL: URL(string: "https://managed.example")!, apiKey: { nil })
        let relayers: [any RelayerClient] = [hiy, managed]
        var outcomes = [String]()
        for relayer in relayers {
            do {
                _ = try await relayer.refund(claimID: world.claimID, idempotencyKey: key)
                outcomes.append("ok")
            } catch is RelayerError {
                outcomes.append("notConfigured")
            }
        }
        XCTAssertEqual(outcomes, ["ok", "notConfigured"])
    }
}

private extension JSONDecoder {
    static var iso8601: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
