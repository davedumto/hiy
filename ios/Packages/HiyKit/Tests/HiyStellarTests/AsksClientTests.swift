import CryptoKit
import HiyCore
import HiyPasskey
import XCTest
@testable import HiyStellar

/// Sessions and asks (D-077, D-078) against the shapes the TypeScript relay speaks (`relay/src/server/asks.http.test.ts`).
final class AsksClientTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x42, count: 32))
    private let other = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x43, count: 32))
    private let base = URL(string: "https://relay.example")!
    private let token = String(repeating: "ab", count: 32)
    private let askID = String(repeating: "0f", count: 16)

    private func relay(_ transport: MockTransport) throws -> RelayClient {
        RelayClient(baseURL: base, network: try NetworkConfig.bundledTestnet(), transport: transport)
    }

    private func askJSON(id: String? = nil, state: String = "open", paid: String? = nil, asker: StellarAddress? = nil, payer: StellarAddress? = nil) -> String {
        """
        {"id":"\(id ?? askID)","asker":"\((asker ?? me).string)","payer":"\((payer ?? other).string)","amount":"25000000","reason":"pizza","state":"\(state)",
         "createdAt":1800000000,"updatedAt":1800000001,"paidTxHash":\(paid.map { "\"\($0)\"" } ?? "null")}
        """
    }

    private func reply(_ text: String, status: Int = 200) -> MockTransport.Reply { .init(status: status, body: Data(text.utf8)) }

    // MARK: Session

    func testOpeningASessionSendsTheSignedFieldsAndReadsTheToken() async throws {
        let key = P256.Signing.PrivateKey()
        let passkey = try SoftwarePasskeySigner(privateKey: key, credentialID: Data([1, 2]), rpID: "rp.hiy.invalid", origin: "https://rp.hiy.invalid")
        let signer = RequestSigner(address: me, credentialID: Data([1, 2]), publicKey65: key.publicKey.x963Representation, passkey: passkey)
        let fields = try await signer.sign(.sessionOpen, subject: "session")
        let transport = MockTransport([reply(#"{"token":"\#(token)","expiresAt":1800086400}"#)])
        let session = try await relay(transport).openSession(signed: fields)
        XCTAssertEqual(session, RelaySession(token: token, expiresAt: 1_800_086_400))
        let sentRequests = await transport.requests
        let request = try XCTUnwrap(sentRequests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/session")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"), "the signature is the proof, there is no token yet")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["address", "publicKey", "credentialId", "nonce", "expiresAt", "assertion"])
    }

    func testSigningOutSendsTheTokenAndNoBody() async throws {
        let transport = MockTransport([reply("{}")])
        try await relay(transport).closeSession(token: token)
        let sentRequests = await transport.requests
        let request = try XCTUnwrap(sentRequests.first)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.url?.path, "/v1/session")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
        XCTAssertNil(request.httpBody)
    }

    // MARK: Asks

    func testCreatingAnAskCarriesTheTokenTheAmountInBaseUnitsAndTheKey() async throws {
        let transport = MockTransport([reply(askJSON())])
        let ask = try await relay(transport).createAsk(token: token, to: other, amount: try USDCAmount(parsing: "2.5"), reason: "pizza", idempotencyKey: "key-1")
        XCTAssertEqual(ask.id, askID)
        XCTAssertEqual(ask.state, .open)
        XCTAssertEqual(ask.amount.baseUnitsString, "25000000")
        let sentRequests = await transport.requests
        let request = try XCTUnwrap(sentRequests.first)
        XCTAssertEqual(request.url?.path, "/v1/asks")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["to"] as? String, other.string)
        XCTAssertEqual(body["amount"] as? String, "25000000")
        XCTAssertEqual(body["reason"] as? String, "pizza")
        XCTAssertEqual(body["idempotencyKey"] as? String, "key-1")
    }

    func testAnAskWithoutANoteLeavesTheNoteOut() async throws {
        let transport = MockTransport([reply(askJSON())])
        _ = try await relay(transport).createAsk(token: token, to: other, amount: try USDCAmount(parsing: "1"), reason: "", idempotencyKey: "key-2")
        let sentRequests = await transport.requests
        let request = try XCTUnwrap(sentRequests.first)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertNil(body["reason"])
    }

    func testAnUnsafeKeyNeverReachesTheRelay() async throws {
        let transport = MockTransport()
        do {
            _ = try await relay(transport).createAsk(token: token, to: other, amount: try USDCAmount(parsing: "1"), reason: nil, idempotencyKey: "has space")
            XCTFail("sent a bad key")
        } catch { XCTAssertEqual(error as? RelayError, .invalidIdempotencyKey) }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testListingAsksReadsThemAndSendsTheCursorOnlyWhenThereIsOne() async throws {
        let transport = MockTransport([reply(#"{"asks":[\#(askJSON(state: "paid", paid: String(repeating: "c", count: 64)))]}"#), reply(#"{"asks":[]}"#)])
        let client = try relay(transport)
        let all = try await client.listAsks(token: token)
        XCTAssertEqual(all.map(\.state), [.paid])
        XCTAssertEqual(all.first?.paidTxHash, String(repeating: "c", count: 64))
        _ = try await client.listAsks(token: token, since: 1_800_000_000)
        let requests = await transport.requests
        XCTAssertNil(requests[0].url?.query)
        XCTAssertEqual(requests[1].url?.query, "since=1800000000")
        XCTAssertEqual(requests[1].httpMethod, "GET")
    }

    func testCancelAndDeclineUseTheirOwnRoutes() async throws {
        let transport = MockTransport([reply(askJSON(state: "cancelled")), reply(askJSON(state: "declined"))])
        let client = try relay(transport)
        let cancelled = try await client.cancelAsk(token: token, id: askID)
        let declined = try await client.declineAsk(token: token, id: askID)
        XCTAssertEqual([cancelled.state, declined.state], [.cancelled, .declined])
        let paths = await transport.requests.map { $0.url?.path }
        XCTAssertEqual(paths, ["/v1/asks/\(askID)/cancel", "/v1/asks/\(askID)/decline"])
    }

    func testAMalformedAskIDIsRefusedBeforeAnythingIsSent() async throws {
        let transport = MockTransport()
        for bad in ["", "../x", "ABC", String(repeating: "0", count: 31), String(repeating: "g", count: 32)] {
            do { _ = try await relay(transport).cancelAsk(token: token, id: bad); XCTFail("sent \(bad)") } catch {}
        }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testTheRelayAnsweringSessionRequiredIsAnErrorTheCallerCanRecognise() async throws {
        let transport = MockTransport([reply(#"{"error":{"code":"session_required","message":"sign in again to do this"}}"#, status: 401)])
        do {
            _ = try await relay(transport).listAsks(token: token)
            XCTFail("a 401 was read as success")
        } catch RelayError.server(let status, let code, _, _) {
            XCTAssertEqual(status, 401)
            XCTAssertEqual(code, "session_required")
        }
    }

    func testAnAskRecordThatIsNotWhatTheRelaySendsIsRefused() async throws {
        let bad = [
            askJSON(id: "not-an-id"),
            askJSON().replacingOccurrences(of: me.string, with: "GNOTANADDRESS"),
            askJSON(state: "paid", paid: "short"),
            askJSON().replacingOccurrences(of: "\"open\"", with: "\"weird\""),
        ]
        for json in bad {
            do {
                _ = try await relay(MockTransport([reply(#"{"asks":[\#(json)]}"#)])).listAsks(token: token)
                XCTFail("accepted \(json)")
            } catch { XCTAssertTrue(error is RelayError, "\(error)") }
        }
    }

    // MARK: A hiy that pays an ask

    func testAHiyThatPaysAnAskCarriesTheAskID() async throws {
        let intent = try TransferIntent(from: me, to: other, amount: try USDCAmount(parsing: "2.5"))
        let response = #"{"preparedId":"p-1","authEntryXdr":"AAAA","latestLedger":100,"networkPassphrase":"Test SDF Network ; September 2015"}"#
        let transport = MockTransport([reply(response), reply(response)])
        let client = try relay(transport)
        _ = try await client.prepareHiy(intent: intent, reason: "pizza", askID: askID, idempotencyKey: "k-1")
        _ = try await client.prepareHiy(intent: intent, reason: "pizza", idempotencyKey: "k-2")
        let requests = await transport.requests
        let paying = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(requests[0].httpBody)) as? [String: Any])
        let plain = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(requests[1].httpBody)) as? [String: Any])
        XCTAssertEqual(paying["askId"] as? String, askID)
        XCTAssertNil(plain["askId"], "a plain hiy says nothing about asks")
    }
}
