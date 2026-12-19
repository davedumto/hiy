import AVFoundation
import Foundation
import HiyCore
import HiyStellar

// Voice notes (D-079): record an m4a of at most 60 seconds, send it with a hiy, play it on both sides with its waveform.

/// A recording, ready to send.
public struct VoiceClip: Equatable, Sendable {
    public let data: Data
    public let durationMs: Int
    /// Loudness per slice of the recording, 0...1, for the waveform.
    public let peaks: [Float]

    public init(data: Data, durationMs: Int, peaks: [Float]) {
        self.data = data
        self.durationMs = durationMs
        self.peaks = peaks
    }

    public var seconds: Int { max(1, Int((Double(durationMs) / 1000).rounded())) }
}

/// A voice note on a hiy card: which one and how long. The sound is fetched when someone plays it.
public struct VoiceNote: Equatable, Sendable {
    public let id: String
    public let durationMs: Int
    public init(id: String, durationMs: Int) {
        self.id = id
        self.durationMs = durationMs
    }
    public var seconds: Int { max(1, Int((Double(durationMs) / 1000).rounded())) }
}

public enum VoiceFailure: Error, Equatable, Sendable {
    /// The person has not allowed the microphone.
    case denied
    /// Let go too soon to have said anything.
    case tooShort
    case recordFailed
    case offline
    case sendFailed
    case playFailed

    public var message: String {
        switch self {
        case .denied: return Copy.text("voice.mic.denied")
        case .tooShort: return Copy.text("voice.record.short")
        case .recordFailed: return Copy.text("voice.error.record")
        case .offline: return Copy.text("error.offline")
        case .sendFailed: return Copy.text("voice.error.send")
        case .playFailed: return Copy.text("voice.error.play")
        }
    }
}

/// `1:05` for 65 seconds, `0:07` for 7.
public enum VoiceTime {
    public static func text(milliseconds: Int) -> String {
        let seconds = max(0, Int((Double(milliseconds) / 1000).rounded()))
        return "\(seconds / 60):\(seconds % 60 < 10 ? "0" : "")\(seconds % 60)"
    }
}

/// Records one clip at a time while the person holds the button. Replaceable, so tests need no microphone.
@MainActor
public protocol VoiceRecorder: AnyObject {
    /// Starts recording. Asks for the microphone the first time. `onLimit` is called if the 60 seconds run out first.
    func start(onLimit: @escaping @MainActor () -> Void) async throws(VoiceFailure)
    /// Stops and returns what was recorded.
    func stop() async throws(VoiceFailure) -> VoiceClip
    /// Stops and throws the recording away.
    func cancel()
}

/// Plays one clip at a time. `play` returns when the clip has finished, or when `stop` is called.
@MainActor
public protocol VoicePlayer: AnyObject {
    func play(_ data: Data) async throws(VoiceFailure)
    func stop()
}

/// Voice notes in and out of the relay. The screens use this and never the relay.
public protocol VoiceRepository: Sendable {
    func upload(_ clip: VoiceClip, to recipient: StellarAddress) async throws(VoiceFailure) -> VoiceNote
    func download(id: String) async throws(VoiceFailure) -> Data
}

/// What the app uses when there is no network service behind voice notes (tests, previews).
public struct NoVoice: VoiceRepository {
    public init() {}
    public func upload(_ clip: VoiceClip, to recipient: StellarAddress) async throws(VoiceFailure) -> VoiceNote { throw .sendFailed }
    public func download(id: String) async throws(VoiceFailure) -> Data { throw .playFailed }
}

/// The real voice notes: the relay, under the session the wallet's passkey opened.
public struct RelayVoice: VoiceRepository {
    private let relay: RelayClient
    private let auth: SessionAuthorizer

    public init(relay: RelayClient, sessions: SessionKeeper) {
        self.relay = relay
        self.auth = SessionAuthorizer(sessions: sessions)
    }

    public func upload(_ clip: VoiceClip, to recipient: StellarAddress) async throws(VoiceFailure) -> VoiceNote {
        do {
            let stored = try await auth.run(userInitiated: true) { [relay] token in try await relay.uploadVoice(token: token, to: recipient, m4a: clip.data) }
            return VoiceNote(id: stored.id, durationMs: stored.durationMs)
        } catch {
            throw Self.failure(for: error, fallback: .sendFailed)
        }
    }

    public func download(id: String) async throws(VoiceFailure) -> Data {
        do {
            return try await auth.run(userInitiated: true) { [relay] token in try await relay.downloadVoice(token: token, id: id) }
        } catch {
            throw Self.failure(for: error, fallback: .playFailed)
        }
    }

    static func failure(for error: any Error, fallback: VoiceFailure) -> VoiceFailure {
        if case RelayError.transport = error { return .offline }
        return fallback
    }
}

// MARK: - The waveform

public enum WaveformPeaks {
    public static let count = 36

    /// The loudness of `samples` in `count` equal slices, scaled so the loudest slice is 1. Silence stays 0.
    public static func peaks(of samples: [Float], count: Int = WaveformPeaks.count) -> [Float] {
        guard count > 0 else { return [] }
        guard !samples.isEmpty else { return [Float](repeating: 0, count: count) }
        var out = [Float](repeating: 0, count: count)
        for index in 0..<count {
            let lower = index * samples.count / count
            let upper = max(lower + 1, (index + 1) * samples.count / count)
            out[index] = samples[lower..<min(upper, samples.count)].reduce(0) { max($0, abs($1)) }
        }
        let loudest = out.max() ?? 0
        return loudest > 0 ? out.map { $0 / loudest } : out
    }

    /// The waveform of an m4a, or nil when it cannot be decoded.
    public static func peaks(ofM4A data: Data, count: Int = WaveformPeaks.count) -> [Float]? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("hiy-peaks-\(UUID().uuidString).m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        // legacy-names:begin (Apple's audio API names its sample lanes "channels")
        guard (try? data.write(to: url)) != nil, let file = try? AVAudioFile(forReading: url), file.length > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil, let channel = buffer.floatChannelData?[0] else { return nil }
        return peaks(of: Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))), count: count)
        // legacy-names:end
    }
}
