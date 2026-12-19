import HiyCore
import XCTest
@testable import HiyStellar

/// Voice notes (D-079) against the shapes the TypeScript relay speaks (`relay/src/server/voice.http.test.ts`).
final class VoiceClientTests: XCTestCase {
    private let me = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x42, count: 32))
    private let other = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x43, count: 32))
    private let token = String(repeating: "ab", count: 32)
    private let voiceID = String(repeating: "7c", count: 16)

    private func relay(_ transport: MockTransport) throws -> RelayClient {
        RelayClient(baseURL: URL(string: "https://relay.example")!, network: try NetworkConfig.bundledTestnet(), transport: transport)
    }

    private func reply(_ text: String, status: Int = 200) -> MockTransport.Reply { .init(status: status, body: Data(text.utf8)) }

    func testUploadingSendsTheAudioWithTheTokenTheRecipientAndTheRightContentType() async throws {
        let clip = Data([0, 0, 0, 24, 102, 116, 121, 112, 1, 2, 3])
        let transport = MockTransport([reply(#"{"id":"\#(voiceID)","durationMs":1152,"size":\#(clip.count)}"#)])
        let stored = try await relay(transport).uploadVoice(token: token, to: other, m4a: clip)
        XCTAssertEqual(stored, VoiceUpload(id: voiceID, durationMs: 1152, size: clip.count))
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/voice")
        XCTAssertEqual(request.url?.query, "to=\(other.string)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "audio/mp4")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
        XCTAssertEqual(request.httpBody, clip, "the recording is the body, not wrapped in JSON")
    }

    func testAnEmptyOrTooLargeRecordingNeverLeavesTheMac() async throws {
        let transport = MockTransport()
        do { _ = try await relay(transport).uploadVoice(token: token, to: other, m4a: Data()); XCTFail("sent nothing") } catch { XCTAssertEqual(error as? VoiceError, .empty) }
        do {
            _ = try await relay(transport).uploadVoice(token: token, to: other, m4a: Data(count: VoiceLimits.maximumBytes + 1))
            XCTFail("sent too much")
        } catch { XCTAssertEqual(error as? VoiceError, .tooLarge) }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testTheLargestAllowedRecordingIsSent() async throws {
        let transport = MockTransport([reply(#"{"id":"\#(voiceID)","durationMs":60000,"size":\#(VoiceLimits.maximumBytes)}"#)])
        _ = try await relay(transport).uploadVoice(token: token, to: other, m4a: Data(count: VoiceLimits.maximumBytes))
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 1)
    }

    func testAnIdThatIsNotWhatTheRelayMakesIsRefused() async throws {
        let transport = MockTransport([reply(#"{"id":"../x","durationMs":1000,"size":3}"#)])
        do { _ = try await relay(transport).uploadVoice(token: token, to: other, m4a: Data([1, 2, 3])); XCTFail("accepted") } catch { XCTAssertTrue(error is RelayError) }
    }

    func testDownloadingReturnsTheBytesAndAsksForAudio() async throws {
        let clip = Data([9, 8, 7, 6])
        let transport = MockTransport([.init(body: clip)])
        let got = try await relay(transport).downloadVoice(token: token, id: voiceID)
        XCTAssertEqual(got, clip)
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/voice/\(voiceID)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
        XCTAssertNil(request.httpBody)
    }

    func testAMalformedIdIsRefusedBeforeAnythingIsSent() async throws {
        let transport = MockTransport()
        for bad in ["", "../x", "ABC", String(repeating: "0", count: 31), String(repeating: "g", count: 32)] {
            do { _ = try await relay(transport).downloadVoice(token: token, id: bad); XCTFail("sent \(bad)") } catch {}
        }
        let sent = await transport.requests.count
        XCTAssertEqual(sent, 0)
    }

    func testAnEmptyOrOversizedAnswerIsNotAVoiceNote() async throws {
        for body in [Data(), Data(count: VoiceLimits.maximumBytes + 1)] {
            do { _ = try await relay(MockTransport([.init(body: body)])).downloadVoice(token: token, id: voiceID); XCTFail("accepted \(body.count) bytes") } catch {
                XCTAssertTrue(error is RelayError)
            }
        }
    }

    func testNotFoundAndSessionErrorsKeepTheirCodes() async throws {
        for (status, code) in [(404, "not_found"), (401, "session_required"), (413, "too_large")] {
            let transport = MockTransport([reply(#"{"error":{"code":"\#(code)","message":"m"}}"#, status: status)])
            do { _ = try await relay(transport).downloadVoice(token: token, id: voiceID); XCTFail("read \(code)") } catch RelayError.server(let s, let c, _, _) {
                XCTAssertEqual([s, c], [status, code] as [AnyHashable])
            }
        }
    }

    // MARK: On a hiy

    func testAHiyListedWithAVoiceNoteReadsItsIdAndLength() throws {
        let json = #"""
        {"preparedId":"p1","idempotencyKey":"k1","from":"\#(me.string)","to":"\#(other.string)","amount":"50000000","reason":"lunch","state":"success",
         "txHash":"\#(String(repeating: "a", count: 64))","createdAt":1800000000,"voice":{"id":"\#(voiceID)","durationMs":7400}}
        """#
        let record = try JSONDecoder().decode(DirectHiyRecord.self, from: Data(json.utf8))
        XCTAssertEqual(record.voice, VoiceInfo(id: voiceID, durationMs: 7400))
    }

    func testAHiyWithoutAVoiceNoteHasNone() throws {
        for tail in [#","voice":null"#, ""] {
            let json = #"""
            {"preparedId":"p1","idempotencyKey":"k1","from":"\#(me.string)","to":"\#(other.string)","amount":"50000000","reason":"","state":"pending","txHash":null,"createdAt":1800000000\#(tail)}
            """#
            XCTAssertNil(try JSONDecoder().decode(DirectHiyRecord.self, from: Data(json.utf8)).voice)
        }
    }

    func testAHiyWithAVoiceIdThatIsNotOneIsRefused() {
        let json = #"""
        {"preparedId":"p1","idempotencyKey":"k1","from":"\#(me.string)","to":"\#(other.string)","amount":"50000000","reason":"","state":"pending","txHash":null,"createdAt":1,"voice":{"id":"../etc","durationMs":1}}
        """#
        XCTAssertThrowsError(try JSONDecoder().decode(DirectHiyRecord.self, from: Data(json.utf8)))
    }

    func testAHiyThatCarriesAVoiceNoteSaysSoToTheRelay() async throws {
        let intent = try TransferIntent(from: me, to: other, amount: try USDCAmount(parsing: "5"))
        let response = #"{"preparedId":"p-1","authEntryXdr":"AAAA","latestLedger":100,"networkPassphrase":"Test SDF Network ; September 2015"}"#
        let transport = MockTransport([reply(response), reply(response)])
        let client = try relay(transport)
        _ = try await client.prepareHiy(intent: intent, reason: "lunch", voiceID: voiceID, idempotencyKey: "k-1")
        _ = try await client.prepareHiy(intent: intent, reason: "lunch", idempotencyKey: "k-2")
        let requests = await transport.requests
        let with = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(requests[0].httpBody)) as? [String: Any])
        let without = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(requests[1].httpBody)) as? [String: Any])
        XCTAssertEqual(with["voiceId"] as? String, voiceID)
        XCTAssertNil(without["voiceId"])
    }
}
