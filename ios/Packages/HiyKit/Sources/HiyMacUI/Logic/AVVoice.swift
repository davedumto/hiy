import AVFoundation
import Foundation

/// Records an m4a (AAC, mono) from the microphone with `AVAudioRecorder`. About 3 KB per second, so a minute is far under the 1 MB limit.
@MainActor
public final class AVVoiceRecorder: VoiceRecorder {
    /// Less than this and the person has not said anything.
    static let minimumSeconds: TimeInterval = 0.5

    private var recorder: AVAudioRecorder?
    private var url: URL?
    private var limit: Task<Void, Never>?

    public init() {}

    public func start(onLimit: @escaping @MainActor () -> Void) async throws(VoiceFailure) {
        guard recorder == nil else { return }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw .denied }
        default: throw .denied
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-voice-\(UUID().uuidString).m4a")
        // legacy-names:begin (Apple's audio API names its sample lanes "channels")
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 22_050, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 24_000,
        ]
        // legacy-names:end
        guard let recorder = try? AVAudioRecorder(url: file, settings: settings), recorder.record() else { throw .recordFailed }
        self.recorder = recorder
        url = file
        limit = Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            guard !Task.isCancelled else { return }
            onLimit()
            _ = self
        }
    }

    public func stop() async throws(VoiceFailure) -> VoiceClip {
        limit?.cancel()
        limit = nil
        guard let recorder, let url else { throw .recordFailed }
        let seconds = recorder.currentTime
        recorder.stop()
        self.recorder = nil
        self.url = nil
        defer { try? FileManager.default.removeItem(at: url) }
        guard seconds >= Self.minimumSeconds else { throw .tooShort }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { throw .recordFailed }
        let peaks = WaveformPeaks.peaks(ofM4A: data) ?? [Float](repeating: 0.3, count: WaveformPeaks.count)
        return VoiceClip(data: data, durationMs: Int(min(seconds, 60) * 1000), peaks: peaks)
    }

    public func cancel() {
        limit?.cancel()
        limit = nil
        recorder?.stop()
        recorder = nil
        if let url { try? FileManager.default.removeItem(at: url) }
        url = nil
    }
}

/// Plays an m4a with `AVAudioPlayer`. `play` returns when the clip ends or `stop` is called.
@MainActor
public final class AVVoicePlayer: VoicePlayer {
    private var player: AVAudioPlayer?
    private var finished: CheckedContinuation<Void, Never>?
    private let delegate = FinishDelegate()

    public init() {}

    public func play(_ data: Data) async throws(VoiceFailure) {
        stop()
        guard let player = try? AVAudioPlayer(data: data), player.prepareToPlay() else { throw .playFailed }
        self.player = player
        player.delegate = delegate
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            finished = continuation
            delegate.onFinish = { [weak self] in self?.finish() }
            if !player.play() { finish() }
        }
    }

    public func stop() {
        player?.stop()
        finish()
    }

    private func finish() {
        player = nil
        finished?.resume()
        finished = nil
    }

    private final class FinishDelegate: NSObject, AVAudioPlayerDelegate, @unchecked Sendable {
        nonisolated(unsafe) var onFinish: (@MainActor () -> Void)?
        func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
            Task { @MainActor in self.onFinish?() }
        }
    }
}
