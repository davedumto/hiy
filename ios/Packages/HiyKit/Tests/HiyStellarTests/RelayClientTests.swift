import HiyCore
import HiyPasskey
import HiyTestSupport
import XCTest
@testable import HiyStellar

/// Replies from a queue and records every request the client makes.
struct UnexpectedRequest: Error { let path: String }

actor MockTransport: HTTPTransport {
    struct Reply {
        var status = 200
        var body: Data
    }

    private var replies: [Reply]
    private(set) var requests: [URLRequest] = []
    private var failure: (any Error)?

    init(_ replies: [Reply] = [], failing failure: (any Error)? = nil) {
        self.replies = replies
        self.failure = failure
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        if let failure { throw failure }
        guard !replies.isEmpty else { throw UnexpectedRequest(path: request.url?.path ?? "") }
        let reply = replies.removeFirst()
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        return (reply.body, response)
    }
}

/// `docs/vectors/<directory>/<name>.json`: `{ "request": ..., "response": ... }`, shared with the relay's tests.
struct RelayFixture {
    let request: [String: Any]?
    let response: Data

    init(_ name: String, directory: String = "relay-v1") throws {
        let data = try Data(contentsOf: RepoFiles.repoFile("docs/vectors/\(directory)/\(name).json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        request = object["request"] as? [String: Any]
        response = try JSONSerialization.data(withJSONObject: try XCTUnwrap(object["response"]))
    }

    func replying(status: Int = 200) -> MockTransport.Reply { .init(status: status, body: response) }
}

final class RelayClientTests: XCTestCase {
    private var chain: VectorChain!
    private let base = URL(string: "https://relay.example")!

    override func setUpWithError() throws { chain = try VectorChain() }

    private func client(_ transport: MockTransport, base: URL? = nil) -> RelayClient {
        RelayClient(baseURL: base ?? self.base, network: chain.network, transport: transport)
    }

    private func body(of request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
    }

    private func onlyRequest(of transport: MockTransport) async throws -> URLRequest {
        let requests = await transport.requests
        XCTAssertEqual(requests.count, 1, "exactly one request")
        return try XCTUnwrap(requests.first)
    }

    private func assertSameJSON(_ actual: [String: Any], _ expected: [String: Any]?, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(actual as NSDictionary, (expected ?? [:]) as NSDictionary, file: file, line: line)
    }

    // MARK: Endpoints

    func testPredictAccount() async throws {
        let fixture = try RelayFixture("predict")
        let transport = MockTransport([fixture.replying()])
        let address = try await client(transport).predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)
        XCTAssertEqual(address.string, try chain.vector.string("inputs.smartAccount"))

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://relay.example/v1/accounts/predict")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        assertSameJSON(try body(of: request), fixture.request)
    }

    func testDeployAccountWithoutAHashWhenTheAccountWasAlreadyOnChain() async throws {
        let body = #"{"address":"\#(chain.network.accountFactory.string)","txHash":null}"#
        let transport = MockTransport([.init(status: 200, body: Data(body.utf8))])
        let deployed = try await client(transport).deployAccount(
            credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65, idempotencyKey: "k")
        XCTAssertEqual(deployed.address, chain.network.accountFactory)
        XCTAssertNil(deployed.txHash)
    }

    func testDeployAccount() async throws {
        let fixture = try RelayFixture("deploy")
        let transport = MockTransport([fixture.replying()])
        let key = try XCTUnwrap(fixture.request?["idempotencyKey"] as? String)
        let deployed = try await client(transport).deployAccount(
            credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65, idempotencyKey: key)
        XCTAssertEqual(deployed.address.string, try chain.vector.string("inputs.smartAccount"))
        XCTAssertEqual(deployed.txHash, try chain.vector.string("onChain.deployTx"))

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/accounts/deploy")
        assertSameJSON(try body(of: request), fixture.request)
    }

    func testPrepareTransfer() async throws {
        let fixture = try RelayFixture("prepare")
        let transport = MockTransport([fixture.replying()])
        let key = try XCTUnwrap(fixture.request?["idempotencyKey"] as? String)
        let prepared = try await client(transport).prepareTransfer(intent: try chain.intent(), idempotencyKey: key)
        XCTAssertEqual(prepared.preparedID, "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC")
        XCTAssertEqual(prepared.authEntryXDR, try chain.vector.string("recordedAuthEntry.xdrRecordedBySimulation"))
        XCTAssertEqual(prepared.latestLedger, 6_323_986)
        XCTAssertEqual(prepared.networkPassphrase, chain.network.passphrase)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/transfers/prepare")
        let sent = try body(of: request)
        assertSameJSON(sent, fixture.request)
        XCTAssertTrue(sent["amount"] is String, "the amount travels as a base-unit integer string, never a JSON number")
    }

    func testSubmitTransfer() async throws {
        let fixture = try RelayFixture("submit")
        let transport = MockTransport([fixture.replying()])
        let signed = SignedAuthEntry(
            entryXDR: try chain.vector.string("steps.12_signedAuthEntryXdr"), signatureExpirationLedger: chain.expiration,
            digest: chain.digest, assertion: chain.assertion)
        let submitted = try await client(transport).submitTransfer(preparedID: "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC", signed: signed)
        XCTAssertEqual(submitted.txHash, try chain.vector.string("onChain.transferTx"))
        XCTAssertEqual(submitted.status, .success)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/transfers/submit")
        assertSameJSON(try body(of: request), fixture.request)
    }

    func testTransferStatusSuccess() async throws {
        let transport = MockTransport([try RelayFixture("status-success").replying()])
        let status = try await client(transport).transferStatus(preparedID: "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC")
        XCTAssertEqual(status.status, .success)
        XCTAssertEqual(status.txHash, try chain.vector.string("onChain.transferTx"))
        XCTAssertNil(status.failure)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/transfers/prep_01HZX8Q4N0K2W7M3T5B9R6V1YC")
        XCTAssertNil(request.httpBody)
    }

    func testTransferStatusFailedCarriesTheDecodedCause() async throws {
        let fixture = try RelayFixture("status-failed")
        let transport = MockTransport([fixture.replying()])
        let status = try await client(transport).transferStatus(preparedID: "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC")
        XCTAssertEqual(status.status, .failed)
        let sample = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture.response) as? [String: Any])
        XCTAssertEqual(status.txHash, try XCTUnwrap(sample["txHash"] as? String), "a failed transfer was sent, so it has a hash")
        XCTAssertEqual(status.failure?.code, "transaction_failed")
        XCTAssertTrue(status.failure?.cause?.contains("invokeHostFunctionTrapped") == true)
    }

    func testTransferStatusRejectedHasNoTransactionAndNamesTheLastRejection() async throws {
        let transport = MockTransport([try RelayFixture("status-rejected").replying()])
        let status = try await client(transport).transferStatus(preparedID: "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC")
        XCTAssertEqual(status.status, .rejected)
        XCTAssertNil(status.txHash, "a rejected transfer was never sent")
        XCTAssertEqual(status.failure?.code, "simulation_failed")
        XCTAssertTrue(status.failure?.cause?.contains("#3114") == true)
    }

    func testSubmittingAClosedTransferIsAConflictTheCallerCanRecognise() async throws {
        let closed = Data(#"{"error":{"code":"conflict","message":"this prepared transfer was closed after 3 rejected submits; prepare a new one"}}"#.utf8)
        let transport = MockTransport([.init(status: 409, body: closed)])
        let signed = SignedAuthEntry(
            entryXDR: try chain.vector.string("steps.12_signedAuthEntryXdr"), signatureExpirationLedger: chain.expiration,
            digest: chain.digest, assertion: chain.assertion)
        await XCTAssertThrowsAsync(try await client(transport).submitTransfer(preparedID: "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC", signed: signed)) {
            guard case .server(let status, let code, let message, _)? = $0 as? RelayError else { return XCTFail("\($0)") }
            XCTAssertEqual(status, 409)
            XCTAssertEqual(code, "conflict")
            XCTAssertTrue(message.contains("closed after 3 rejected submits"))
        }
    }

    func testBaseURLWithAPathPrefix() async throws {
        let transport = MockTransport([try RelayFixture("predict").replying()])
        _ = try await client(transport, base: URL(string: "https://example.com/hiy/")!)
            .predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)
        let path = await transport.requests.first?.url?.path
        XCTAssertEqual(path, "/hiy/v1/accounts/predict")
    }

    // MARK: Errors

    func testServerErrorsCarryTheCode() async throws {
        let transport = MockTransport([try RelayFixture("error").replying(status: 422)])
        await XCTAssertThrowsAsync(try await client(transport).predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)) {
            guard case .server(let status, let code, let message, let cause)? = $0 as? RelayError else { return XCTFail("\($0)") }
            XCTAssertEqual(status, 422)
            XCTAssertEqual(code, "simulation_failed")
            XCTAssertFalse(message.isEmpty)
            XCTAssertTrue(cause?.contains("Error(Contract, #3114)") == true)
        }
    }

    func testAnErrorWithoutACauseHasNilCause() async throws {
        let json = Data(#"{"error":{"code":"rate_limited","message":"slow down"}}"#.utf8)
        let transport = MockTransport([.init(status: 429, body: json)])
        await XCTAssertThrowsAsync(try await client(transport).predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)) {
            XCTAssertEqual($0 as? RelayError, .server(status: 429, code: "rate_limited", message: "slow down", cause: nil))
        }
    }

    func testANonJSONErrorBodyIsAnUnexpectedStatus() async throws {
        let transport = MockTransport([.init(status: 502, body: Data("<html>Bad Gateway</html>".utf8))])
        await XCTAssertThrowsAsync(try await client(transport).predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)) {
            XCTAssertEqual($0 as? RelayError, .unexpectedStatus(502))
        }
    }

    func testTransportFailuresAreWrapped() async throws {
        let transport = MockTransport(failing: URLError(.notConnectedToInternet))
        await XCTAssertThrowsAsync(try await client(transport).predictAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65)) {
            guard case .transport? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    func testRefusesARelayOnAnotherNetwork() async throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: try RelayFixture("prepare").response) as? [String: Any])
        json["networkPassphrase"] = "Public Global Stellar Network ; September 2015"
        let transport = MockTransport([.init(body: try JSONSerialization.data(withJSONObject: json))])
        await XCTAssertThrowsAsync(try await client(transport).prepareTransfer(intent: try chain.intent(), idempotencyKey: "k1")) {
            XCTAssertEqual($0 as? RelayError, .networkMismatch(expected: self.chain.network.passphrase, actual: "Public Global Stellar Network ; September 2015"))
        }
    }

    func testRejectsMalformedSuccessBodies() async throws {
        let account = chain.network.usdcIssuer.string  // a G address where a C address is required
        let good = String(repeating: "a", count: 64)
        let cases: [(String, String, (RelayClient) async throws -> Void)] = [
            ("not json", "nope", { try await $0.predictAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65).asVoid() }),
            ("missing field", #"{}"#, { try await $0.predictAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65).asVoid() }),
            ("account instead of contract", #"{"address":"\#(account)"}"#, { try await $0.predictAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65).asVoid() }),
            ("garbage address", #"{"address":"CNOPE"}"#, { try await $0.predictAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65).asVoid() }),
            ("short tx hash", #"{"address":"\#(self.chain.network.accountFactory.string)","txHash":"abc"}"#, { try await $0.deployAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65, idempotencyKey: "k").asVoid() }),
            ("upper-case tx hash", #"{"address":"\#(self.chain.network.accountFactory.string)","txHash":"\#(good.uppercased())"}"#, { try await $0.deployAccount(credentialID: self.chain.signer.credentialID, publicKey65: self.chain.signer.publicKey65, idempotencyKey: "k").asVoid() }),
            ("unknown status", #"{"preparedId":"p1","status":"weird"}"#, { try await $0.transferStatus(preparedID: "p1").asVoid() }),
            ("status for another transfer", #"{"preparedId":"p2","status":"success","txHash":"\#(good)"}"#, { try await $0.transferStatus(preparedID: "p1").asVoid() }),
            ("number amount style ledger", #"{"preparedId":"p1","authEntryXdr":"AAAA","latestLedger":"123","networkPassphrase":"\#(self.chain.network.passphrase)"}"#, { try await $0.prepareTransfer(intent: try self.chain.intent(), idempotencyKey: "k").asVoid() }),
            ("empty entry", #"{"preparedId":"p1","authEntryXdr":"","latestLedger":1,"networkPassphrase":"\#(self.chain.network.passphrase)"}"#, { try await $0.prepareTransfer(intent: try self.chain.intent(), idempotencyKey: "k").asVoid() }),
            ("unsafe preparedId", #"{"preparedId":"../x","authEntryXdr":"AAAA","latestLedger":1,"networkPassphrase":"\#(self.chain.network.passphrase)"}"#, { try await $0.prepareTransfer(intent: try self.chain.intent(), idempotencyKey: "k").asVoid() }),
        ]
        for (label, json, call) in cases {
            let transport = MockTransport([.init(body: Data(json.utf8))])
            do {
                try await call(client(transport))
                XCTFail("\(label): must throw")
            } catch {
                guard case .invalidResponse? = error as? RelayError else { XCTFail("\(label): \(error)"); continue }
            }
        }
    }

    // MARK: Input validation: nothing is sent

    func testUnsafeIdempotencyKeysAreRefusedBeforeAnyRequest() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        for key in ["", String(repeating: "a", count: 129), "has space", "a/b", "../x", "..", ".", "_x", "a?b", "é", "a\nb"] {
            await XCTAssertThrowsAsync(try await relay.deployAccount(credentialID: chain.signer.credentialID, publicKey65: chain.signer.publicKey65, idempotencyKey: key)) {
                XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey, key)
            }
            await XCTAssertThrowsAsync(try await relay.prepareTransfer(intent: try chain.intent(), idempotencyKey: key)) {
                XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey, key)
            }
        }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testUnsafePreparedIDsAreRefusedBeforeAnyRequest() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        let signed = SignedAuthEntry(entryXDR: "AAAA", signatureExpirationLedger: 1, digest: chain.digest, assertion: chain.assertion)
        for id in ["", "a/b", ".", "..", ".hidden", "-x", "a?x=1", "a b", String(repeating: "a", count: 129)] {
            await XCTAssertThrowsAsync(try await relay.transferStatus(preparedID: id)) { XCTAssertEqual($0 as? RelayError, .invalidPreparedID, id) }
            await XCTAssertThrowsAsync(try await relay.submitTransfer(preparedID: id, signed: signed)) { XCTAssertEqual($0 as? RelayError, .invalidPreparedID, id) }
        }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testGeneratedIdempotencyKeysAreValidAndUnique() throws {
        let keys = (0..<50).map { _ in RelayClient.newIdempotencyKey() }
        XCTAssertEqual(Set(keys).count, 50)
        for key in keys { XCTAssertNoThrow(try RelayClient.validate(idempotencyKey: key)) }
    }
}

private extension Optional {
    /// Discards a value so heterogeneous calls fit one closure type.
    func asVoid() {}
}

private extension StellarAddress {
    func asVoid() {}
}

private extension DeployedAccount {
    func asVoid() {}
}

private extension PreparedTransfer {
    func asVoid() {}
}

private extension TransferStatus {
    func asVoid() {}
}
