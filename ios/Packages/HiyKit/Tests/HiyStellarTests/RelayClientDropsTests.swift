import HiyCore
import HiyTestSupport
import XCTest
import stellarsdk
@testable import HiyStellar

/// The client side of `docs/relay-v2-drops.md`, against the same `docs/vectors/relay-v2/*.json` files the
/// TypeScript relay validates: the client must send exactly each `request` and decode each `response`.
final class RelayClientDropsTests: XCTestCase {
    private var world: EscrowWorld!
    private let base = URL(string: "https://relay.example")!

    override func setUpWithError() throws { world = try EscrowWorld() }

    private func client(_ transport: MockTransport) -> RelayClient {
        RelayClient(baseURL: base, network: world.network, transport: transport)
    }

    private func fixture(_ name: String) throws -> RelayFixture { try RelayFixture(name, directory: "relay-v2") }

    private func body(of request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
    }

    private func onlyRequest(of transport: MockTransport) async throws -> URLRequest {
        let requests = await transport.requests
        XCTAssertEqual(requests.count, 1, "exactly one request")
        return try XCTUnwrap(requests.first)
    }

    private func assertNothingSent(_ transport: MockTransport, _ label: String = "", file: StaticString = #filePath, line: UInt = #line) async {
        let count = await transport.requests.count
        XCTAssertEqual(count, 0, "nothing may be sent: \(label)", file: file, line: line)
    }

    private func assertSameJSON(_ actual: [String: Any], _ expected: [String: Any]?, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(actual as NSDictionary, (expected ?? [:]) as NSDictionary, file: file, line: line)
    }

    private func reply(_ json: String, status: Int = 200) -> MockTransport.Reply { .init(status: status, body: Data(json.utf8)) }

    private func hex(_ character: Character) -> String { String(repeating: character, count: 64) }

    private let create = "3f6c1a52-7d1e-4c0b-9a54-0e2b8c4d7a11"

    // MARK: prepare

    func testPrepareCreateForSomeoneNotYetOnHiy() async throws {
        let sample = try fixture("prepare-create")
        let transport = MockTransport([sample.replying()])
        let key = try XCTUnwrap(sample.request?["idempotencyKey"] as? String)
        let prepared = try await client(transport).prepareDrop(
            intent: world.createPhone(), recipientPhone: Sample.phone, reason: "Dinner on Friday", idempotencyKey: key)
        XCTAssertEqual(prepared.preparedID, "prep_01J2ESCROWCREATE0000000001")
        XCTAssertEqual(prepared.latestLedger, 6_324_100)
        XCTAssertEqual(prepared.networkPassphrase, world.network.passphrase)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://relay.example/v1/drops/prepare")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let sent = try body(of: request)
        assertSameJSON(sent, sample.request)
        XCTAssertTrue(sent["amount"] is String, "the amount travels as a base-unit integer string, never a JSON number")
        XCTAssertEqual(sent["amount"] as? String, "25000000")
        XCTAssertNil(sent["recipient"], "a phone drop has no recipient key")
    }

    func testTheSampleCreateEntryIsExactlyWhatTheGuardApproves() async throws {
        // The TypeScript relay can build the same entry and compare it with this one.
        let sample = try fixture("prepare-create")
        let response = try XCTUnwrap(JSONSerialization.jsonObject(with: sample.response) as? [String: Any])
        let entry = try SorobanAuthorizationEntryXDR(fromBase64: try XCTUnwrap(response["authEntryXdr"] as? String))
        XCTAssertNoThrow(try world.guardian().verify(entry, intent: world.createPhone()))
        XCTAssertEqual(try xdrBytes(entry), try xdrBytes(try world.createEntry(recipient: nil)), "the sample is what the test builder produces")
        XCTAssertThrowsError(try world.guardian().verify(entry, intent: world.createKnown()))
    }

    func testTheSampleClaimEntryIsExactlyWhatTheGuardApproves() async throws {
        let sample = try fixture("prepare-claim")
        let response = try XCTUnwrap(JSONSerialization.jsonObject(with: sample.response) as? [String: Any])
        let entry = try SorobanAuthorizationEntryXDR(fromBase64: try XCTUnwrap(response["authEntryXdr"] as? String))
        XCTAssertNoThrow(try world.guardian().verify(entry, intent: world.claim()))
        XCTAssertThrowsError(try world.guardian().verify(entry, intent: world.decline()))
        XCTAssertEqual(try xdrBytes(entry), try xdrBytes(try world.settleEntry("claim")))
    }

    func testTheSampleSignedEntryOnlyAddsTheSignature() async throws {
        let submit = try fixture("submit")
        let signedText = try XCTUnwrap(submit.request?["signedAuthEntryXdr"] as? String)
        let signed = try SorobanAuthorizationEntryXDR(fromBase64: signedText)
        guard case .addressV2(let credentials) = signed.credentials else { return XCTFail("not v2") }
        XCTAssertEqual(credentials.signatureExpirationLedger, UInt32(try XCTUnwrap(submit.request?["signatureExpirationLedger"] as? Int)))
        XCTAssertEqual(try xdrBytes(signed.rootInvocation), try xdrBytes(try world.createEntry(recipient: nil).rootInvocation))
        XCTAssertNoThrow(try world.guardian().verify(signed, intent: world.createPhone()))
    }

    func testPrepareCreateForAKnownRecipientSendsTheRecipientAndNoPhone() async throws {
        let transport = MockTransport([try fixture("prepare-create").replying()])
        _ = try await client(transport).prepareDrop(intent: world.createKnown(), reason: "Coffee", idempotencyKey: create)
        let sent = try body(of: try await onlyRequest(of: transport))
        assertSameJSON(sent, [
            "kind": "create", "account": Sample.sender, "dropId": Sample.drop1, "idempotencyKey": create,
            "amount": "25000000", "recipient": Sample.recipient, "reason": "Coffee",
        ])
    }

    func testPrepareCreateForAGAddressRecipient() async throws {
        let transport = MockTransport([try fixture("prepare-create").replying()])
        let account = try StellarAddress(Sample.otherAccount)
        let intent = EscrowIntent.create(from: world.sender, dropID: world.drop, recipient: account, amount: world.amount)
        _ = try await client(transport).prepareDrop(intent: intent, reason: "Rent", idempotencyKey: create)
        let sent = try body(of: try await onlyRequest(of: transport))
        XCTAssertEqual(sent["recipient"] as? String, Sample.otherAccount)
    }

    func testPrepareClaimAndDecline() async throws {
        let sample = try fixture("prepare-claim")
        let key = try XCTUnwrap(sample.request?["idempotencyKey"] as? String)
        let transport = MockTransport([sample.replying(), sample.replying()])
        let relay = client(transport)
        let prepared = try await relay.prepareDrop(intent: world.claim(), idempotencyKey: key)
        XCTAssertEqual(prepared.preparedID, "prep_01J2ESCROWCLAIM00000000001")
        _ = try await relay.prepareDrop(intent: world.decline(), idempotencyKey: key)

        let requests = await transport.requests
        XCTAssertEqual(requests.count, 2)
        assertSameJSON(try body(of: requests[0]), sample.request)
        var declineExpected = try XCTUnwrap(sample.request)
        declineExpected["kind"] = "decline"
        assertSameJSON(try body(of: requests[1]), declineExpected)
        for request in requests {
            XCTAssertEqual(request.url?.path, "/v1/drops/prepare")
            let sent = try body(of: request)
            for absent in ["amount", "recipient", "phone", "reason"] { XCTAssertNil(sent[absent], absent) }
        }
    }

    func testPrepareRefusesWhatTheRelayWouldRefuseWithoutSendingAnything() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        let long = String(repeating: "a", count: 141)
        let emoji141 = String(repeating: "😀", count: 71)  // 142 UTF-16 units
        let cases: [(String, EscrowIntent, String?, String?, DropRequestError)] = [
            ("no reason", world.createKnown(), nil, nil, .reasonMissing),
            ("empty reason", world.createKnown(), nil, "", .reasonMissing),
            ("blank reason", world.createKnown(), nil, " \n\t ", .reasonMissing),
            ("141 characters", world.createKnown(), nil, long, .reasonTooLong(141)),
            ("142 UTF-16 units", world.createKnown(), nil, emoji141, .reasonTooLong(142)),
            ("no phone for a phone drop", world.createPhone(), nil, "x", .phoneRequired),
            ("a phone for a known recipient", world.createKnown(), Sample.phone, "x", .phoneNotAllowed),
            ("a phone for a claim", world.claim(), Sample.phone, nil, .phoneNotAllowed),
            ("a phone for a decline", world.decline(), Sample.phone, nil, .phoneNotAllowed),
            ("a reason for a claim", world.claim(), nil, "x", .reasonNotAllowed),
            ("a reason for a decline", world.decline(), nil, "x", .reasonNotAllowed),
            ("a zero amount", .create(from: world.sender, dropID: world.drop, recipient: nil, amount: .zero), Sample.phone, "x", .invalidIntent(.amountNotPositive)),
            ("a G sender", .create(from: try StellarAddress(Sample.otherAccount), dropID: world.drop, recipient: nil, amount: world.amount), Sample.phone, "x", .invalidIntent(.accountNotContract)),
            ("a G claimer", .claim(account: try StellarAddress(Sample.otherAccount), dropID: world.drop), nil, nil, .invalidIntent(.accountNotContract)),
        ]
        for (label, intent, phone, reason, expected) in cases {
            await XCTAssertThrowsAsync(try await relay.prepareDrop(intent: intent, recipientPhone: phone, reason: reason, idempotencyKey: create)) {
                XCTAssertEqual($0 as? DropRequestError, expected, label)
            }
        }
        await assertNothingSent(transport)
    }

    func testPrepareAcceptsAReasonOfExactly140() async throws {
        let transport = MockTransport([try fixture("prepare-create").replying(), try fixture("prepare-create").replying()])
        let relay = client(transport)
        _ = try await relay.prepareDrop(intent: world.createKnown(), reason: String(repeating: "a", count: 140), idempotencyKey: create)
        _ = try await relay.prepareDrop(intent: world.createKnown(), reason: String(repeating: "😀", count: 70), idempotencyKey: create)
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 2)
    }

    func testInvalidPhonesAreRefusedBeforeAnyRequest() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        let bad = ["", "2348012345678", "+", "+0123456789", "+234 801 234 5678", "+234-8012345678", "+2348012", "+2348012345678901", "+234801234567a",
                   "00234801234567", "+٢٣٤٨٠١٢٣٤٥٦٧٨", "+234801234567\n", " +2348012345678"]
        for phone in bad {
            await XCTAssertThrowsAsync(try await relay.prepareDrop(intent: world.createPhone(), recipientPhone: phone, reason: "x", idempotencyKey: create)) {
                XCTAssertEqual($0 as? DropRequestError, .invalidPhone, phone)
            }
            await XCTAssertThrowsAsync(try await relay.phoneStart(dropID: world.drop, phone: phone)) { XCTAssertEqual($0 as? DropRequestError, .invalidPhone, phone) }
        }
        await assertNothingSent(transport)
    }

    func testValidPhonesPass() throws {
        for phone in ["+2348012345678", "+14155550123", "+12345678", "+123456789012345"] { XCTAssertNoThrow(try RelayClient.validate(phone: phone), phone) }
    }

    func testUnsafeIdempotencyKeysAreRefusedForEveryDropCall() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        let attestation = try DropAttestation(signature: Data(count: 64), validUntil: 1, op: .claim)
        for key in ["", String(repeating: "a", count: 129), "has space", "a/b", "../x", ".", "_x", "a\nb"] {
            await XCTAssertThrowsAsync(try await relay.prepareDrop(intent: world.claim(), idempotencyKey: key)) { XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey, key) }
            await XCTAssertThrowsAsync(try await relay.refundDrop(dropID: world.drop, idempotencyKey: key)) { XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey, key) }
            await XCTAssertThrowsAsync(try await relay.attestedClaim(dropID: world.drop, recipient: world.recipient, attestation: attestation, idempotencyKey: key)) {
                XCTAssertEqual($0 as? RelayError, .invalidIdempotencyKey, key)
            }
        }
        await assertNothingSent(transport)
    }

    func testPrepareRefusesARelayOnAnotherNetworkAndMalformedBodies() async throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: try fixture("prepare-claim").response) as? [String: Any])
        json["networkPassphrase"] = "Public Global Stellar Network ; September 2015"
        let wrongNetwork = MockTransport([.init(body: try JSONSerialization.data(withJSONObject: json))])
        await XCTAssertThrowsAsync(try await client(wrongNetwork).prepareDrop(intent: world.claim(), idempotencyKey: create)) {
            XCTAssertEqual($0 as? RelayError, .networkMismatch(expected: self.world.network.passphrase, actual: "Public Global Stellar Network ; September 2015"))
        }
        let pass = world.network.passphrase
        for (label, text) in [
            ("empty entry", #"{"preparedId":"p1","authEntryXdr":"","latestLedger":1,"networkPassphrase":"\#(pass)"}"#),
            ("unsafe id", #"{"preparedId":"../x","authEntryXdr":"AAAA","latestLedger":1,"networkPassphrase":"\#(pass)"}"#),
            ("string ledger", #"{"preparedId":"p1","authEntryXdr":"AAAA","latestLedger":"1","networkPassphrase":"\#(pass)"}"#),
            ("missing field", #"{"preparedId":"p1"}"#), ("not json", "nope"),
        ] {
            let transport = MockTransport([reply(text)])
            await XCTAssertThrowsAsync(try await client(transport).prepareDrop(intent: world.claim(), idempotencyKey: create)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(label): \($0)") }
            }
        }
    }

    // MARK: submit and status

    func testSubmitDrop() async throws {
        let sample = try fixture("submit")
        let transport = MockTransport([sample.replying()])
        let signed = SignedAuthEntry(
            entryXDR: try XCTUnwrap(sample.request?["signedAuthEntryXdr"] as? String), signatureExpirationLedger: 6_324_200,
            digest: try VectorChain().digest, assertion: try VectorChain().assertion)
        let submitted = try await client(transport).submitDrop(preparedID: "prep_01J2ESCROWCREATE0000000001", signed: signed)
        XCTAssertEqual(submitted.txHash, Sample.tx1)
        XCTAssertEqual(submitted.status, .success)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/drops/submit")
        XCTAssertEqual(request.httpMethod, "POST")
        assertSameJSON(try body(of: request), sample.request)
    }

    func testSubmitDropRejectsAnUnsafePreparedIDAndABadHash() async throws {
        let chain = try VectorChain()
        let signed = SignedAuthEntry(entryXDR: "AAAA", signatureExpirationLedger: 1, digest: chain.digest, assertion: chain.assertion)
        let none = MockTransport()
        for id in ["", "a/b", "..", ".x", "a b", String(repeating: "a", count: 129)] {
            await XCTAssertThrowsAsync(try await client(none).submitDrop(preparedID: id, signed: signed)) { XCTAssertEqual($0 as? RelayError, .invalidPreparedID, id) }
        }
        await assertNothingSent(none)
        let bad = MockTransport([reply(#"{"txHash":"abc","status":"success"}"#)])
        await XCTAssertThrowsAsync(try await client(bad).submitDrop(preparedID: "p1", signed: signed)) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    func testDropStatus() async throws {
        let transport = MockTransport([reply(#"{"preparedId":"prep_1","status":"pending","txHash":"\#(Sample.tx2)"}"#)])
        let status = try await client(transport).dropStatus(preparedID: "prep_1")
        XCTAssertEqual(status.status, .pending)
        XCTAssertEqual(status.txHash, Sample.tx2)
        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/drops/prepared/prep_1")
        XCTAssertNil(request.httpBody)
    }

    func testDropStatusFailedAndRejectedCarryTheirCause() async throws {
        let failed = MockTransport([reply(#"{"preparedId":"p1","status":"failed","txHash":"\#(Sample.tx2)","error":{"code":"transaction_failed","message":"m","cause":"Error(Contract, #5) Expired"}}"#)])
        let status = try await client(failed).dropStatus(preparedID: "p1")
        XCTAssertEqual(status.status, .failed)
        XCTAssertEqual(status.failure?.cause, "Error(Contract, #5) Expired")
        let rejected = MockTransport([reply(#"{"preparedId":"p1","status":"rejected","error":{"code":"simulation_failed","message":"m"}}"#)])
        let closed = try await client(rejected).dropStatus(preparedID: "p1")
        XCTAssertEqual(closed.status, .rejected)
        XCTAssertNil(closed.txHash)
    }

    func testDropStatusForAnotherPreparedIDOrAnUnsafeOneIsRefused() async throws {
        let other = MockTransport([reply(#"{"preparedId":"p2","status":"success","txHash":"\#(Sample.tx1)"}"#)])
        await XCTAssertThrowsAsync(try await client(other).dropStatus(preparedID: "p1")) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
        let none = MockTransport()
        await XCTAssertThrowsAsync(try await client(none).dropStatus(preparedID: "../x")) { XCTAssertEqual($0 as? RelayError, .invalidPreparedID) }
        await assertNothingSent(none)
    }

    // MARK: attested claim

    func testAttestedClaim() async throws {
        let sample = try fixture("claim-attested")
        let transport = MockTransport([sample.replying()])
        let attestation = try DropAttestation(signature: try Data(hexString: Sample.attestationHex), validUntil: 1_797_640_200, op: .claim)
        let key = try XCTUnwrap(sample.request?["idempotencyKey"] as? String)
        let result = try await client(transport).attestedClaim(
            dropID: try DropID(hex: Sample.drop2), recipient: world.recipient, attestation: attestation, idempotencyKey: key)
        XCTAssertEqual(result.txHash, Sample.tx2)
        XCTAssertEqual(result.status, .success)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/drops/claim")
        XCTAssertEqual(request.httpMethod, "POST")
        let sent = try body(of: request)
        assertSameJSON(sent, sample.request)
        XCTAssertTrue(sent["validUntil"] is Int, "validUntil is a JSON number")
        XCTAssertTrue(sent["attestation"] is String)
    }

    func testAttestedDeclineSendsOpDecline() async throws {
        let transport = MockTransport([try fixture("claim-attested").replying()])
        let attestation = try DropAttestation(signature: Data(repeating: 0xab, count: 64), validUntil: 9, op: .decline)
        _ = try await client(transport).attestedClaim(dropID: world.drop, recipient: world.recipient, attestation: attestation, idempotencyKey: create)
        let sent = try body(of: try await onlyRequest(of: transport))
        XCTAssertEqual(sent["op"] as? String, "decline")
        XCTAssertEqual(sent["attestation"] as? String, String(repeating: "ab", count: 64))
        XCTAssertEqual(sent["validUntil"] as? Int, 9)
    }

    func testAttestedClaimWithAMaximalValidUntil() async throws {
        let transport = MockTransport([try fixture("claim-attested").replying()])
        let attestation = try DropAttestation(signature: Data(count: 64), validUntil: UInt64.max, op: .claim)
        _ = try await client(transport).attestedClaim(dropID: world.drop, recipient: world.recipient, attestation: attestation, idempotencyKey: create)
        let request = try await onlyRequest(of: transport)
        let text = String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self)
        XCTAssertTrue(text.contains("\"validUntil\":18446744073709551615"), "a u64 is not rounded: \(text)")
    }

    func testAttestationsMustBe64Bytes() {
        for count in [0, 1, 32, 63, 65, 128] {
            XCTAssertThrowsError(try DropAttestation(signature: Data(count: count), validUntil: 1, op: .claim)) {
                XCTAssertEqual($0 as? DropAttestationError, .wrongSignatureLength(count))
            }
        }
    }

    func testAttestedClaimNeedsAContractRecipient() async throws {
        let transport = MockTransport()
        let attestation = try DropAttestation(signature: Data(count: 64), validUntil: 1, op: .claim)
        await XCTAssertThrowsAsync(try await client(transport).attestedClaim(
            dropID: world.drop, recipient: try StellarAddress(Sample.otherAccount), attestation: attestation, idempotencyKey: create)) {
            XCTAssertEqual($0 as? DropRequestError, .recipientNotContract)
        }
        await assertNothingSent(transport)
    }

    func testClaimRefundAnswersMustBeSuccessOrPending() async throws {
        let attestation = try DropAttestation(signature: Data(count: 64), validUntil: 1, op: .claim)
        for status in ["failed", "rejected", "prepared"] {
            let json = #"{"txHash":"\#(Sample.tx1)","status":"\#(status)"}"#
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json)])).refundDrop(dropID: world.drop, idempotencyKey: create)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(status): \($0)") }
            }
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json)])).attestedClaim(
                dropID: world.drop, recipient: world.recipient, attestation: attestation, idempotencyKey: create)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(status): \($0)") }
            }
        }
        for status in ["success", "pending"] {
            let json = #"{"txHash":"\#(Sample.tx1)","status":"\#(status)"}"#
            let result = try await client(MockTransport([reply(json)])).refundDrop(dropID: world.drop, idempotencyKey: create)
            XCTAssertEqual(result.status.rawValue, status)
        }
    }

    // MARK: refund

    func testRefundDrop() async throws {
        let sample = try fixture("refund")
        let transport = MockTransport([sample.replying()])
        let key = try XCTUnwrap(sample.request?["idempotencyKey"] as? String)
        let result = try await client(transport).refundDrop(dropID: try DropID(hex: Sample.drop3), idempotencyKey: key)
        XCTAssertEqual(result.txHash, Sample.tx3)
        XCTAssertEqual(result.status, .pending)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/drops/refund")
        assertSameJSON(try body(of: request), sample.request)
    }

    func testRefundBeforeExpiryIsAConflictTheCallerCanRecognise() async throws {
        let transport = MockTransport([try fixture("error").replying(status: 409)])
        await XCTAssertThrowsAsync(try await client(transport).refundDrop(dropID: world.drop, idempotencyKey: create)) {
            guard case .server(let status, let code, let message, let cause)? = $0 as? RelayError else { return XCTFail("\($0)") }
            XCTAssertEqual(status, 409)
            XCTAssertEqual(code, "conflict")
            XCTAssertTrue(message.contains("not_expired"))
            XCTAssertNil(cause)
        }
    }

    // MARK: phone

    func testPhoneStart() async throws {
        let sample = try fixture("phone-start")
        let transport = MockTransport([sample.replying()])
        try await client(transport).phoneStart(dropID: try DropID(hex: Sample.drop2), phone: Sample.phone)
        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/phone/start")
        assertSameJSON(try body(of: request), sample.request)
    }

    func testPhoneStartRejectsAnyAnswerButSent() async throws {
        for json in [#"{"status":"mismatch"}"#, #"{"status":"SENT"}"#, "{}", "nope"] {
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json)])).phoneStart(dropID: world.drop, phone: Sample.phone)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(json): \($0)") }
            }
        }
    }

    func testPhoneVerify() async throws {
        let sample = try fixture("phone-verify")
        let transport = MockTransport([sample.replying()])
        let attestation = try await client(transport).phoneVerify(
            dropID: try DropID(hex: Sample.drop2), phone: Sample.phone, code: "123456", recipient: world.recipient, op: .claim)
        XCTAssertEqual(attestation.signature.hexString, Sample.attestationHex)
        XCTAssertEqual(attestation.validUntil, 1_797_640_200)
        XCTAssertEqual(attestation.op, .claim)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/phone/verify")
        assertSameJSON(try body(of: request), sample.request)
    }

    func testPhoneVerifyRefusesAnAttestationForAnotherOp() async throws {
        let transport = MockTransport([try fixture("phone-verify").replying()])
        await XCTAssertThrowsAsync(try await client(transport).phoneVerify(
            dropID: world.drop, phone: Sample.phone, code: "123456", recipient: world.recipient, op: .decline)) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    func testPhoneVerifyRefusesAMalformedAttestation() async throws {
        let good = Sample.attestationHex
        let cases: [(String, String)] = [
            ("63 bytes", String(good.dropLast(2))), ("65 bytes", good + "00"), ("empty", ""), ("upper case", good.uppercased()),
            ("odd length", String(good.dropLast())), ("not hex", String(repeating: "zz", count: 64)), ("a 0x prefix", "0x" + good),
        ]
        for (label, attestation) in cases {
            let json = #"{"attestation":"\#(attestation)","validUntil":5,"op":"claim"}"#
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json)])).phoneVerify(
                dropID: world.drop, phone: Sample.phone, code: "123456", recipient: world.recipient, op: .claim)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(label): \($0)") }
            }
        }
        for (label, json) in [
            ("validUntil as a string", #"{"attestation":"\#(good)","validUntil":"5","op":"claim"}"#),
            ("negative validUntil", #"{"attestation":"\#(good)","validUntil":-1,"op":"claim"}"#),
            ("unknown op", #"{"attestation":"\#(good)","validUntil":5,"op":"refund"}"#),
            ("no validUntil", #"{"attestation":"\#(good)","op":"claim"}"#),
        ] {
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json)])).phoneVerify(
                dropID: world.drop, phone: Sample.phone, code: "123456", recipient: world.recipient, op: .claim)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(label): \($0)") }
            }
        }
    }

    func testPhoneVerifyValidatesItsInputsBeforeAnyRequest() async throws {
        let transport = MockTransport()
        let relay = client(transport)
        for code in ["", "12345", "1234567", "12345a", "١٢٣٤٥٦", " 123456", "123456\n", "12 456", "+12345", "1.2345"] {
            await XCTAssertThrowsAsync(try await relay.phoneVerify(dropID: world.drop, phone: Sample.phone, code: code, recipient: world.recipient, op: .claim)) {
                XCTAssertEqual($0 as? DropRequestError, .invalidCode, code)
            }
        }
        await XCTAssertThrowsAsync(try await relay.phoneVerify(dropID: world.drop, phone: "0123", code: "123456", recipient: world.recipient, op: .claim)) {
            XCTAssertEqual($0 as? DropRequestError, .invalidPhone)
        }
        await XCTAssertThrowsAsync(try await relay.phoneVerify(
            dropID: world.drop, phone: Sample.phone, code: "123456", recipient: try StellarAddress(Sample.otherAccount), op: .claim)) {
            XCTAssertEqual($0 as? DropRequestError, .recipientNotContract)
        }
        await assertNothingSent(transport)
    }

    func testPhoneErrorsKeepTheirCodes() async throws {
        let cases: [(Int, String)] = [(403, "policy_denied"), (410, "expired"), (409, "conflict"), (429, "rate_limited")]
        for (status, code) in cases {
            let json = #"{"error":{"code":"\#(code)","message":"generic"}}"#
            await XCTAssertThrowsAsync(try await client(MockTransport([reply(json, status: status)])).phoneVerify(
                dropID: world.drop, phone: Sample.phone, code: "123456", recipient: world.recipient, op: .claim)) {
                XCTAssertEqual($0 as? RelayError, .server(status: status, code: code, message: "generic", cause: nil))
            }
        }
    }

    // MARK: reading drops

    func testListDrops() async throws {
        let sample = try fixture("drops-list")
        let transport = MockTransport([sample.replying()])
        let drops = try await client(transport).listDrops(account: world.sender)
        XCTAssertEqual(drops.count, 3)

        let open = drops[0]
        XCTAssertEqual(open.dropID.hex, Sample.drop1)
        XCTAssertEqual(open.sender, world.sender)
        XCTAssertNil(open.recipient)
        XCTAssertTrue(open.recipientIsPhone)
        XCTAssertEqual(open.amount.baseUnits, 25_000_000)
        XCTAssertEqual(open.reason, "Dinner on Friday")
        XCTAssertEqual(open.state, .open)
        XCTAssertEqual(open.expiresAt - open.createdAt, 86_400)
        XCTAssertEqual(open.createTxHash, Sample.tx1)
        XCTAssertNil(open.settleTxHash)

        XCTAssertEqual(drops[1].state, .claimed)
        XCTAssertEqual(drops[1].recipient, world.recipient)
        XCTAssertFalse(drops[1].recipientIsPhone)
        XCTAssertEqual(drops[1].settleTxHash, Sample.tx4)
        XCTAssertEqual(drops[2].state, .refunded)
        XCTAssertEqual(drops[2].amount.baseUnits, 12_500_000)

        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/drops")
        XCTAssertEqual(request.url?.query, "account=\(Sample.sender)")
        XCTAssertNil(request.httpBody)
    }

    func testListDropsWithAPathPrefixAndNoDrops() async throws {
        let transport = MockTransport([reply(#"{"drops":[]}"#)])
        let relay = RelayClient(baseURL: URL(string: "https://example.com/hiy/")!, network: world.network, transport: transport)
        let drops = try await relay.listDrops(account: world.sender)
        XCTAssertEqual(drops, [])
        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.absoluteString, "https://example.com/hiy/v1/drops?account=\(Sample.sender)")
    }

    func testListDropsNeedsAContractAccount() async throws {
        let transport = MockTransport()
        await XCTAssertThrowsAsync(try await client(transport).listDrops(account: try StellarAddress(Sample.otherAccount))) {
            XCTAssertEqual($0 as? DropRequestError, .recipientNotContract)
        }
        await assertNothingSent(transport)
    }

    private func dropJSON(_ edits: [String: String] = [:], remove: [String] = []) -> String {
        var fields: [String: String] = [
            "dropId": "\"\(Sample.drop1)\"", "sender": "\"\(Sample.sender)\"", "recipient": "null", "recipientIsPhone": "true",
            "amount": "\"25000000\"", "reason": "\"r\"", "createdAt": "1000", "expiresAt": "87400", "state": "\"open\"",
            "createTxHash": "\"\(Sample.tx1)\"", "settleTxHash": "null",
        ]
        for (key, value) in edits { fields[key] = value }
        for key in remove { fields[key] = nil }
        return "{" + fields.sorted { $0.key < $1.key }.map { "\"\($0.key)\":\($0.value)" }.joined(separator: ",") + "}"
    }

    func testListDropsRefusesMalformedDrops() async throws {
        let cases: [(String, String)] = [
            ("uppercase drop id", dropJSON(["dropId": "\"\(Sample.drop1.uppercased())\""])),
            ("short drop id", dropJSON(["dropId": "\"abc\""])),
            ("a G sender", dropJSON(["sender": "\"\(Sample.otherAccount)\""])),
            ("a garbage sender", dropJSON(["sender": "\"CNOPE\""])),
            ("a garbage recipient", dropJSON(["recipient": "\"nope\""])),
            ("a number amount", dropJSON(["amount": "25000000"])),
            ("a negative amount", dropJSON(["amount": "\"-1\""])),
            ("a decimal amount", dropJSON(["amount": "\"2.5\""])),
            ("a leading-zero amount", dropJSON(["amount": "\"01\""])),
            ("an overflowing amount", dropJSON(["amount": "\"9223372036854775808\""])),
            ("a string createdAt", dropJSON(["createdAt": "\"1000\""])),
            ("a negative createdAt", dropJSON(["createdAt": "-1"])),
            ("expiry before creation", dropJSON(["expiresAt": "999"])),
            ("expiry at creation", dropJSON(["expiresAt": "1000"])),
            ("an unknown state", dropJSON(["state": "\"pending\""])),
            ("an upper-case state", dropJSON(["state": "\"OPEN\""])),
            ("a short tx hash", dropJSON(["createTxHash": "\"abc\""])),
            ("an upper-case tx hash", dropJSON(["settleTxHash": "\"\(Sample.tx1.uppercased())\""])),
            ("recipientIsPhone as a string", dropJSON(["recipientIsPhone": "\"true\""])),
            ("no state", dropJSON(remove: ["state"])),
            ("no amount", dropJSON(remove: ["amount"])),
            ("no reason", dropJSON(remove: ["reason"])),
        ]
        for (label, drop) in cases {
            let transport = MockTransport([reply(#"{"drops":[\#(drop)]}"#)])
            await XCTAssertThrowsAsync(try await client(transport).listDrops(account: world.sender)) {
                guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\(label): \($0)") }
            }
        }
        // The same JSON builder, unedited, is accepted: the cases above fail because of their edit.
        let ok = MockTransport([reply(#"{"drops":[\#(dropJSON())]}"#)])
        let drops = try await client(ok).listDrops(account: world.sender)
        XCTAssertEqual(drops.count, 1)
    }

    func testOneBadDropFailsTheWholeList() async throws {
        let transport = MockTransport([reply(#"{"drops":[\#(dropJSON()),\#(dropJSON(["state": "\"weird\""]))]}"#)])
        await XCTAssertThrowsAsync(try await client(transport).listDrops(account: world.sender)) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    func testGetDrop() async throws {
        let transport = MockTransport([reply(dropJSON(["dropId": "\"\(Sample.drop2)\"", "state": "\"declined\"", "settleTxHash": "\"\(Sample.tx2)\""]))])
        let drop = try await client(transport).getDrop(dropID: try DropID(hex: Sample.drop2))
        XCTAssertEqual(drop.state, .declined)
        XCTAssertEqual(drop.settleTxHash, Sample.tx2)
        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/drops/\(Sample.drop2)")
    }

    func testGetDropForAnotherDropIsRefused() async throws {
        let transport = MockTransport([reply(dropJSON())])
        await XCTAssertThrowsAsync(try await client(transport).getDrop(dropID: try DropID(hex: Sample.drop2))) {
            guard case .invalidResponse? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    func testGetDropNotFound() async throws {
        let json = #"{"error":{"code":"not_found","message":"no such drop"}}"#
        await XCTAssertThrowsAsync(try await client(MockTransport([reply(json, status: 404)])).getDrop(dropID: world.drop)) {
            XCTAssertEqual($0 as? RelayError, .server(status: 404, code: "not_found", message: "no such drop", cause: nil))
        }
    }

    func testAllStatesDecode() async throws {
        for state in ["open", "claimed", "declined", "refunded"] {
            let transport = MockTransport([reply(dropJSON(["state": "\"\(state)\""]))])
            let drop = try await client(transport).getDrop(dropID: world.drop)
            XCTAssertEqual(drop.state.rawValue, state)
        }
    }

    // MARK: Errors, as v1

    func testServerErrorsCarryTheCauseOnEveryDropCall() async throws {
        let body = #"{"error":{"code":"simulation_failed","message":"rejected","cause":"Error(Contract, #5) Expired"}}"#
        let attestation = try DropAttestation(signature: Data(count: 64), validUntil: 1, op: .claim)
        let calls: [(String, (RelayClient) async throws -> Void)] = [
            ("prepare", { _ = try await $0.prepareDrop(intent: self.world.claim(), idempotencyKey: self.create) }),
            ("refund", { _ = try await $0.refundDrop(dropID: self.world.drop, idempotencyKey: self.create) }),
            ("attested", { _ = try await $0.attestedClaim(dropID: self.world.drop, recipient: self.world.recipient, attestation: attestation, idempotencyKey: self.create) }),
            ("start", { try await $0.phoneStart(dropID: self.world.drop, phone: Sample.phone) }),
            ("list", { _ = try await $0.listDrops(account: self.world.sender) }),
        ]
        for (label, call) in calls {
            do {
                try await call(client(MockTransport([reply(body, status: 422)])))
                XCTFail("\(label): must throw")
            } catch {
                XCTAssertEqual(error as? RelayError, .server(status: 422, code: "simulation_failed", message: "rejected", cause: "Error(Contract, #5) Expired"), label)
            }
        }
    }

    func testNonJSONErrorsAndTransportFailures() async throws {
        await XCTAssertThrowsAsync(try await client(MockTransport([reply("<html>", status: 502)])).refundDrop(dropID: world.drop, idempotencyKey: create)) {
            XCTAssertEqual($0 as? RelayError, .unexpectedStatus(502))
        }
        await XCTAssertThrowsAsync(try await client(MockTransport(failing: URLError(.notConnectedToInternet))).listDrops(account: world.sender)) {
            guard case .transport? = $0 as? RelayError else { return XCTFail("\($0)") }
        }
    }

    // MARK: v1 is untouched

    func testV1TransfersStillGoToV1Paths() async throws {
        let chain = try VectorChain()
        let transport = MockTransport([try RelayFixture("prepare").replying()])
        _ = try await RelayClient(baseURL: base, network: chain.network, transport: transport).prepareTransfer(intent: try chain.intent(), idempotencyKey: "k1")
        let request = try await onlyRequest(of: transport)
        XCTAssertEqual(request.url?.path, "/v1/transfers/prepare")
        XCTAssertNil(request.url?.query)
    }

    func testEverySampleFileIsRequestResponseShaped() throws {
        let names = ["prepare-create", "prepare-claim", "submit", "claim-attested", "refund", "phone-start", "phone-verify", "drops-list", "error"]
        for name in names {
            let data = try Data(contentsOf: RepoFiles.repoFile("docs/vectors/relay-v2/\(name).json"))
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any], name)
            XCTAssertNotNil(object["description"] as? String, name)
            XCTAssertTrue(object.keys.contains("request"), name)
            XCTAssertNotNil(object["response"], name)
            XCTAssertEqual(Set(object.keys), ["description", "request", "response"], name)
        }
    }
}
