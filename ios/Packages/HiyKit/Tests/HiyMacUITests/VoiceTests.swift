import AVFoundation
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

// MARK: - Fakes

@MainActor
private final class FakeRecorder: VoiceRecorder {
    var startFailure: VoiceFailure?
    var stopFailure: VoiceFailure?
    var clip = VoiceClip(data: Data([1, 2, 3, 4, 5]), durationMs: 7_400, peaks: [0.2, 0.9, 0.5])
    /// While set, `start` waits for it (the microphone permission dialog is open).
    var gate: CheckedContinuation<Void, Never>?
    var holdStart = false
    private(set) var starts = 0
    private(set) var stops = 0
    private(set) var cancels = 0
    private(set) var limitCallback: (@MainActor () -> Void)?

    func start(onLimit: @escaping @MainActor () -> Void) async throws(VoiceFailure) {
        starts += 1
        limitCallback = onLimit
        if holdStart { await withCheckedContinuation { gate = $0 } }
        if let startFailure { throw startFailure }
    }

    func stop() async throws(VoiceFailure) -> VoiceClip {
        stops += 1
        if let stopFailure { throw stopFailure }
        return clip
    }

    func cancel() { cancels += 1 }
    func releaseStart() { gate?.resume(); gate = nil }
}

@MainActor
private final class FakePlayer: VoicePlayer {
    private(set) var played: [Data] = []
    private(set) var stops = 0
    var failure: VoiceFailure?
    /// When true, `play` waits until `finish()` (a clip that is still playing).
    var hangs = false
    private var gate: CheckedContinuation<Void, Never>?

    func play(_ data: Data) async throws(VoiceFailure) {
        played.append(data)
        if let failure { throw failure }
        if hangs { await withCheckedContinuation { gate = $0 } }
    }

    func stop() { stops += 1; finish() }
    func finish() { gate?.resume(); gate = nil }
}

/// The relay's voice notes, shared by two Macs in one test.
private actor FakeVoiceRelay: VoiceRepository {
    private var stored: [String: Data] = [:]
    private(set) var uploads: [(to: StellarAddress, size: Int)] = []
    private(set) var downloads: [String] = []
    private var uploadFailure: VoiceFailure?
    private var counter = 0

    func failNextUpload(_ failure: VoiceFailure?) { uploadFailure = failure }

    func upload(_ clip: VoiceClip, to recipient: StellarAddress) async throws(VoiceFailure) -> VoiceNote {
        if let uploadFailure { self.uploadFailure = nil; throw uploadFailure }
        counter += 1
        let id = String(format: "%032x", counter)
        stored[id] = clip.data
        uploads.append((recipient, clip.data.count))
        return VoiceNote(id: id, durationMs: clip.durationMs)
    }

    func download(id: String) async throws(VoiceFailure) -> Data {
        downloads.append(id)
        guard let data = stored[id] else { throw .playFailed }
        return data
    }
}

private actor CapturingSender: SendService {
    private(set) var sent: [(hiy: OutgoingHiy, key: String)] = []
    private var failures: [SendFailure] = []
    func failNext(_ failure: SendFailure) { failures.append(failure) }
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        sent.append((hiy, idempotencyKey))
        if !failures.isEmpty { throw failures.removeFirst() }
        return SendReceipt(txHash: String(repeating: "d", count: 64), confirmed: true)
    }
}

private func address(_ seed: String) -> StellarAddress {
    try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
}

// MARK: - Pure pieces

final class VoicePureTests: XCTestCase {
    func testPeaksAreTheLoudestSampleOfEachSliceScaledToOne() {
        let samples: [Float] = [0.1, -0.2, 0.05, 0.4, -0.8, 0.1, 0, 0]
        let peaks = WaveformPeaks.peaks(of: samples, count: 4)
        XCTAssertEqual(peaks.count, 4)
        XCTAssertEqual(peaks, [0.25, 0.5, 1, 0])
    }

    func testSilenceStaysSilentAndNothingIsNotACrash() {
        XCTAssertEqual(WaveformPeaks.peaks(of: [0, 0, 0, 0], count: 2), [0, 0])
        XCTAssertEqual(WaveformPeaks.peaks(of: [], count: 3), [0, 0, 0])
        XCTAssertEqual(WaveformPeaks.peaks(of: [0.5], count: 0), [])
    }

    func testFewerSamplesThanSlicesStillGivesEverySlice() {
        let peaks = WaveformPeaks.peaks(of: [0.5, 1.0], count: 6)
        XCTAssertEqual(peaks.count, 6)
        XCTAssertTrue(peaks.allSatisfy { (0...1).contains($0) })
        XCTAssertEqual(peaks.max(), 1)
    }

    func testTheWaveformOfARealM4AFollowsItsLoudness() throws {
        let data = try Self.makeM4A(seconds: 1.0, quietSecondHalf: true)
        let peaks = try XCTUnwrap(WaveformPeaks.peaks(ofM4A: data, count: 8))
        XCTAssertEqual(peaks.count, 8)
        XCTAssertEqual(peaks.max(), 1)
        XCTAssertGreaterThan(peaks[0..<3].max() ?? 0, 0.7, "the loud first half")
        XCTAssertLessThan(peaks[5..<8].max() ?? 1, 0.4, "the quiet second half")
    }

    func testBytesThatAreNotAudioHaveNoWaveform() {
        XCTAssertNil(WaveformPeaks.peaks(ofM4A: Data("not audio".utf8)))
        XCTAssertNil(WaveformPeaks.peaks(ofM4A: Data()))
    }

    func testTimeIsMinutesAndSeconds() {
        XCTAssertEqual(VoiceTime.text(milliseconds: 0), "0:00")
        XCTAssertEqual(VoiceTime.text(milliseconds: 7_400), "0:07")
        XCTAssertEqual(VoiceTime.text(milliseconds: 7_600), "0:08")
        XCTAssertEqual(VoiceTime.text(milliseconds: 60_000), "1:00")
        XCTAssertEqual(VoiceTime.text(milliseconds: 65_000), "1:05")
        XCTAssertEqual(VoiceTime.text(milliseconds: -5), "0:00")
    }

    func testEveryFailureHasWordsAPersonCanRead() {
        for failure in [VoiceFailure.denied, .tooShort, .recordFailed, .offline, .sendFailed, .playFailed] {
            XCTAssertFalse(failure.message.isEmpty)
            XCTAssertFalse(failure.message.contains("voice."), "a copy key leaked: \(failure.message)")
        }
    }

    func testAClipAndANoteAreAtLeastOneSecond() {
        XCTAssertEqual(VoiceClip(data: Data(), durationMs: 200, peaks: []).seconds, 1)
        XCTAssertEqual(VoiceNote(id: "x", durationMs: 7_400).seconds, 7)
    }

    /// A real AAC file of a tone, written with the system encoder. The second half is much quieter when asked.
    static func makeM4A(seconds: Double, quietSecondHalf: Bool) throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-test-\(UUID().uuidString).m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        // legacy-names:begin (Apple's audio API names its sample lanes "channels")
        let rate = 22_050.0
        let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000]
        let frames = AVAudioFrameCount(seconds * rate)
        do {
            let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames)!
            buffer.frameLength = frames
            let channel = buffer.floatChannelData![0]
            for i in 0..<Int(frames) {
                let gain: Float = quietSecondHalf && Double(i) > Double(frames) / 2 ? 0.1 : 0.9
                channel[i] = gain * Float(sin(2 * Double.pi * 440 * Double(i) / rate))
            }
            try file.write(from: buffer)
        }
        // legacy-names:end
        return try Data(contentsOf: url)
    }
}

// MARK: - The flow

@MainActor
final class VoiceFlowTests: XCTestCase {
    private let me = address("me")
    private let tobi = address("tobi")

    private struct Rig {
        let model: AppModel
        let recorder: FakeRecorder
        let player: FakePlayer
        let relay: FakeVoiceRelay
        let sender: CapturingSender
    }

    private func rig(sharing relay: FakeVoiceRelay = FakeVoiceRelay(), _ configure: (FakeRecorder) -> Void = { _ in }) async throws -> Rig {
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let descriptor = try WalletDescriptor(credentialID: Data([1, 2, 3]), publicKey65: key, cAddress: me, network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me, crossCheck: .match), profile: InMemoryProfileStore(),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let recorder = FakeRecorder()
        configure(recorder)
        let player = FakePlayer()
        let sender = CapturingSender()
        let model = AppModel(machine: machine, services: MacServices(
            balance: ZeroBalance(), makeSendService: { _ in sender }, makeVoice: { _ in relay }, makeVoiceRecorder: { recorder }, makeVoicePlayer: { player },
            now: { Date(timeIntervalSince1970: 1_797_000_000) }, copyToPasteboard: { _ in }, openSystemSettings: {}))
        model.skipTagStep()
        return Rig(model: model, recorder: recorder, player: player, relay: relay, sender: sender)
    }

    private func person(phone: Bool = false) -> Person {
        phone ? Person(id: "phone", name: "+2348012345678", tintKey: "Cash", address: nil, phone: "+2348012345678")
              : Person(id: "tobi", name: "Tobi", tintKey: "Tobi", address: tobi, isOnHiy: true)
    }

    private func flow(_ r: Rig, to person: Person? = nil) throws -> SendFlow {
        XCTAssertTrue(r.model.beginHiy(to: person ?? self.person()))
        return try XCTUnwrap(r.model.send)
    }

    // MARK: Recording

    func testHoldingRecordsAndLettingGoKeepsTheClip() async throws {
        let r = try await rig()
        let f = try flow(r)
        f.beginRecording()
        XCTAssertEqual(f.recording, .recording)
        await f.waitForRecorder()
        f.endRecording()
        await f.waitForRecorder()
        XCTAssertEqual(f.recording, .ready(r.recorder.clip))
        XCTAssertEqual(f.voiceClip?.durationMs, 7_400)
        XCTAssertEqual(r.recorder.starts, 1)
        XCTAssertEqual(r.recorder.stops, 1)
    }

    func testLettingGoBeforeThePermissionDialogIsAnsweredStillStopsOnceItStarts() async throws {
        let r = try await rig { $0.holdStart = true }
        let f = try flow(r)
        f.beginRecording()
        await Task.yield()
        f.endRecording()
        XCTAssertEqual(r.recorder.stops, 0, "nothing to stop yet")
        r.recorder.releaseStart()
        await f.waitForRecorder()
        XCTAssertEqual(r.recorder.stops, 1)
        XCTAssertEqual(f.recording, .ready(r.recorder.clip))
    }

    func testADeniedMicrophoneSaysSoAndKeepsNothing() async throws {
        let r = try await rig { $0.startFailure = .denied }
        let f = try flow(r)
        f.beginRecording(); await f.waitForRecorder()
        XCTAssertEqual(f.recording, .failed(.denied))
        XCTAssertNil(f.voiceClip)
        f.beginRecording(); await f.waitForRecorder()
        XCTAssertEqual(r.recorder.starts, 2, "the person can try again")
    }

    func testTooShortAHoldSaysSoAndKeepsNothing() async throws {
        let r = try await rig { $0.stopFailure = .tooShort }
        let f = try flow(r)
        f.beginRecording(); await f.waitForRecorder(); f.endRecording(); await f.waitForRecorder()
        XCTAssertEqual(f.recording, .failed(.tooShort))
        XCTAssertNil(f.voiceClip)
    }

    func testTheSixtySecondLimitEndsTheRecording() async throws {
        let r = try await rig()
        let f = try flow(r)
        f.beginRecording(); await f.waitForRecorder()
        r.recorder.limitCallback?()
        await f.waitForRecorder()
        XCTAssertEqual(f.recording, .ready(r.recorder.clip))
        f.endRecording()
        XCTAssertEqual(r.recorder.stops, 1, "letting go afterwards does not stop twice")
    }

    func testRemovingTheNoteTakesItAway() async throws {
        let r = try await rig()
        let f = try flow(r)
        f.beginRecording(); await f.waitForRecorder(); f.endRecording(); await f.waitForRecorder()
        f.removeVoice()
        XCTAssertEqual(f.recording, .none)
        XCTAssertNil(f.voiceClip)
    }

    func testClosingTheSheetWhileHoldingCancelsTheRecording() async throws {
        let r = try await rig()
        let f = try flow(r)
        f.beginRecording(); await f.waitForRecorder()
        r.model.finishSend()
        XCTAssertEqual(r.recorder.cancels, 1)
    }

    func testOnlyAHiyToSomeoneOnHiyCanCarryAVoiceNote() async throws {
        let r = try await rig()
        let phone = try flow(r, to: person(phone: true))
        XCTAssertFalse(phone.canAttachVoice, "a phone number has no account to hear it with")
        phone.beginRecording()
        XCTAssertEqual(phone.recording, .none)
        XCTAssertEqual(r.recorder.starts, 0)
        let ask = SendFlow(recipient: person(), from: me, service: CapturingSender(), knownBalance: nil, mode: .ask)
        XCTAssertFalse(ask.canAttachVoice, "an ask carries no voice note")
        XCTAssertTrue(try flow(r).canAttachVoice)
    }

    // MARK: Sending

    private func record(_ f: SendFlow) async {
        f.beginRecording(); await f.waitForRecorder(); f.endRecording(); await f.waitForRecorder()
    }

    private func pay(_ f: SendFlow) async {
        f.entry.press(.digit(5)); f.reason = "lunch"
        f.submit(); await f.waitUntilSettled()
    }

    func testTheNoteIsUploadedFirstThenTheHiyCarriesItsId() async throws {
        let r = try await rig()
        let f = try flow(r)
        await record(f)
        await pay(f)
        guard case .sent = f.step else { return XCTFail("\(f.step)") }
        let uploads = await r.relay.uploads
        XCTAssertEqual(uploads.count, 1)
        XCTAssertEqual(uploads.first?.to, tobi, "recorded for the person the hiy goes to")
        XCTAssertEqual(uploads.first?.size, r.recorder.clip.data.count)
        let sent = await r.sender.sent
        XCTAssertEqual(sent.first?.hiy.voiceID, f.uploadedVoice?.id)
        XCTAssertNotNil(f.uploadedVoice)
    }

    func testTheCardShowsTheNoteAndThisMacCanPlayItWithoutDownloading() async throws {
        let r = try await rig()
        let f = try flow(r)
        await record(f)
        await pay(f)
        let card = try XCTUnwrap(r.model.threads.values.flatMap { $0 }.compactMap { if case .hiy(let c) = $0, !c.isSample { c } else { nil } }.first)
        let note = try XCTUnwrap(card.voice)
        XCTAssertEqual(note.durationMs, 7_400)
        XCTAssertEqual(r.model.voicePeaks(for: note.id), [0.2, 0.9, 0.5])
        r.model.toggleVoice(note); await r.model.waitForVoice()
        let downloads = await r.relay.downloads
        XCTAssertTrue(downloads.isEmpty, "the sender already has the sound")
        XCTAssertEqual(r.player.played, [r.recorder.clip.data])
    }

    func testAHiyWithoutANoteUploadsNothing() async throws {
        let r = try await rig()
        let f = try flow(r)
        await pay(f)
        let uploads = await r.relay.uploads
        XCTAssertTrue(uploads.isEmpty)
        let sent = await r.sender.sent
        XCTAssertNil(sent.first?.hiy.voiceID)
    }

    func testAFailedUploadSendsNoMoneyAndSaysWhy() async throws {
        let r = try await rig()
        let f = try flow(r)
        await record(f)
        await r.relay.failNextUpload(.sendFailed)
        await pay(f)
        guard case .failed(let failure) = f.step else { return XCTFail("\(f.step)") }
        XCTAssertEqual(failure.message, VoiceFailure.sendFailed.message)
        let sent = await r.sender.sent
        XCTAssertTrue(sent.isEmpty, "no hiy went out without its note")
        XCTAssertEqual(f.voiceClip, r.recorder.clip, "the recording is still there to try again")
    }

    func testAnOfflineUploadIsAnOfflineFailure() async throws {
        let r = try await rig()
        let f = try flow(r)
        await record(f)
        await r.relay.failNextUpload(.offline)
        await pay(f)
        guard case .failed(let failure) = f.step else { return XCTFail("\(f.step)") }
        XCTAssertEqual(failure.reason, .offline)
    }

    func testRetryingAfterTheNoteWentUpDoesNotUploadItAgain() async throws {
        let r = try await rig()
        let f = try flow(r)
        await record(f)
        await r.sender.failNext(SendFailure(reason: .other, message: "try again"))
        await pay(f)
        guard case .failed = f.step else { return XCTFail("\(f.step)") }
        f.retry(); await f.waitUntilSettled()
        guard case .sent = f.step else { return XCTFail("\(f.step)") }
        let uploads = await r.relay.uploads
        XCTAssertEqual(uploads.count, 1, "one upload for two tries")
        let sent = await r.sender.sent
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent[0].hiy.voiceID, sent[1].hiy.voiceID, "the same note on both tries")
        XCTAssertEqual(sent[0].key, sent[1].key)
    }

    // MARK: Playing

    private func receiver(_ r: Rig, note: VoiceNote) throws {
        let hiy = DirectHiy(id: "direct-1", direction: .received, counterpart: tobi, amount: try USDCAmount(parsing: "5"), reason: "lunch", createdAt: Date(timeIntervalSince1970: 1_797_000_000), settled: true, txHash: String(repeating: "d", count: 64), voice: note)
        r.model.applyDirectHiys([hiy], now: Date(timeIntervalSince1970: 1_797_000_000))
    }

    private func card(_ r: Rig) throws -> HiyCard {
        try XCTUnwrap(r.model.threads.values.flatMap { $0 }.compactMap { if case .hiy(let c) = $0, !c.isSample { c } else { nil } }.first)
    }

    func testAnIncomingHiyShowsItsVoiceNoteAndPlayingFetchesItOnce() async throws {
        let r = try await rig()
        let upload = try await r.relay.upload(VoiceClip(data: Data([7, 7, 7]), durationMs: 3_000, peaks: []), to: me)
        try receiver(r, note: upload)
        let note = try XCTUnwrap(try card(r).voice)
        XCTAssertEqual(note, upload)
        XCTAssertNil(r.model.voicePeaks(for: note.id), "no sound yet, so a plain waveform")
        r.model.toggleVoice(note); await r.model.waitForVoice()
        XCTAssertEqual(r.player.played, [Data([7, 7, 7])])
        XCTAssertNotNil(r.model.voicePeaks(for: note.id), "after the first play the card has the real waveform")
        r.model.toggleVoice(note); await r.model.waitForVoice()
        let downloads = await r.relay.downloads
        XCTAssertEqual(downloads.count, 1, "played twice, fetched once")
        XCTAssertEqual(r.player.played.count, 2)
        XCTAssertNil(r.model.voicePlayback[note.id], "back to idle when it ends")
    }

    func testTappingWhileItPlaysStopsIt() async throws {
        let r = try await rig()
        r.player.hangs = true
        let upload = try await r.relay.upload(VoiceClip(data: Data([1]), durationMs: 3_000, peaks: []), to: me)
        try receiver(r, note: upload)
        r.model.toggleVoice(upload)
        for _ in 0..<50 { await Task.yield(); if case .playing = r.model.voicePlayback[upload.id] { break } }
        guard case .playing = r.model.voicePlayback[upload.id] else { return XCTFail("\(String(describing: r.model.voicePlayback[upload.id]))") }
        r.model.toggleVoice(upload)
        await r.model.waitForVoice()
        XCTAssertNil(r.model.voicePlayback[upload.id])
        XCTAssertGreaterThanOrEqual(r.player.stops, 1)
    }

    func testStartingAnotherNoteStopsThePlayingOne() async throws {
        let r = try await rig()
        r.player.hangs = true
        let a = try await r.relay.upload(VoiceClip(data: Data([1]), durationMs: 3_000, peaks: []), to: me)
        let b = try await r.relay.upload(VoiceClip(data: Data([2]), durationMs: 3_000, peaks: []), to: me)
        r.model.toggleVoice(a)
        for _ in 0..<50 { await Task.yield(); if case .playing = r.model.voicePlayback[a.id] { break } }
        r.model.toggleVoice(b)
        for _ in 0..<50 { await Task.yield(); if case .playing = r.model.voicePlayback[b.id] { break } }
        XCTAssertNil(r.model.voicePlayback[a.id])
        guard case .playing = r.model.voicePlayback[b.id] else { return XCTFail("b is not playing") }
        r.player.hangs = false
        r.player.finish()
        r.model.stopVoice()
    }

    func testANoteThatCannotBeFetchedOrPlayedSaysSoOnTheCard() async throws {
        let r = try await rig()
        let missing = VoiceNote(id: String(repeating: "9", count: 32), durationMs: 2_000)
        r.model.toggleVoice(missing); await r.model.waitForVoice()
        XCTAssertEqual(r.model.voicePlayback[missing.id], .failed(VoiceFailure.playFailed.message))
        let upload = try await r.relay.upload(VoiceClip(data: Data([1]), durationMs: 3_000, peaks: []), to: me)
        r.player.failure = .playFailed
        r.model.toggleVoice(upload); await r.model.waitForVoice()
        XCTAssertEqual(r.model.voicePlayback[upload.id], .failed(VoiceFailure.playFailed.message))
        r.player.failure = nil
        r.model.toggleVoice(upload); await r.model.waitForVoice()
        XCTAssertNil(r.model.voicePlayback[upload.id], "a second try plays")
    }

    // MARK: Two wallets

    func testAVoiceNoteGoesFromOneWalletToAnotherAndPlaysThereByteForByte() async throws {
        let a = try await rig()
        let f = try flow(a)
        await record(f)
        await pay(f)
        let note = try XCTUnwrap(f.uploadedVoice)
        let b = try await rig(sharing: a.relay)
        let relayCopy = await a.relay.uploads.first
        XCTAssertEqual(relayCopy?.to, tobi)
        let hiy = DirectHiy(id: "direct-x", direction: .received, counterpart: me, amount: try USDCAmount(parsing: "5"), reason: "lunch", createdAt: Date(timeIntervalSince1970: 1_797_000_000), settled: true, txHash: String(repeating: "d", count: 64), voice: note)
        b.model.applyDirectHiys([hiy], now: Date(timeIntervalSince1970: 1_797_000_000))
        let bCard = try card(b)
        XCTAssertEqual(bCard.voice, note)
        XCTAssertEqual(bCard.direction, .received)
        b.model.toggleVoice(note); await b.model.waitForVoice()
        XCTAssertEqual(b.player.played, [a.recorder.clip.data], "B hears exactly what A recorded")
        XCTAssertTrue(a.player.played.isEmpty, "and A's speaker was not used")
    }
}
