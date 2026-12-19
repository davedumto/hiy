import Foundation
import HiyCore
import HiyStellar

/// The sound of a voice note and its waveform, kept for this run.
struct VoiceSound: Equatable, Sendable {
    let data: Data
    let peaks: [Float]
}

public enum VoicePlayback: Equatable, Sendable {
    /// Being fetched from the relay.
    case loading
    case playing(since: Date)
    case failed(String)
}

extension AppModel {
    func voiceRepository() -> any VoiceRepository {
        if voiceService == nil, let descriptor { voiceService = services.makeVoice(descriptor) }
        return voiceService ?? NoVoice()
    }

    func voiceRecorder() -> any VoiceRecorder { services.makeVoiceRecorder() }

    /// A voice note was uploaded: this Mac has its sound, so playing it later needs no download.
    func voiceUploaded(_ note: VoiceNote, clip: VoiceClip) {
        voiceSounds[note.id] = VoiceSound(data: clip.data, peaks: clip.peaks)
    }

    /// The waveform of a voice note when this Mac has the sound, else nil (the card draws a plain one until it is played).
    public func voicePeaks(for id: String) -> [Float]? { voiceSounds[id]?.peaks }

    /// Play, or stop if it is playing. One voice note plays at a time.
    public func toggleVoice(_ note: VoiceNote) {
        switch voicePlayback[note.id] {
        case .playing, .loading:
            stopVoice()
        default:
            stopVoice()
            voicePlayTask = Task { [weak self] in await self?.play(note) }
        }
    }

    public func stopVoice() {
        voicePlayTask?.cancel()
        voicePlayTask = nil
        voicePlayer?.stop()
        voicePlayback = voicePlayback.filter { if case .failed = $0.value { true } else { false } }
    }

    public func waitForVoice() async { await voicePlayTask?.value }

    private func play(_ note: VoiceNote) async {
        voicePlayback[note.id] = .loading
        do throws(VoiceFailure) {
            let sound = try await sound(for: note)
            guard !Task.isCancelled else { return }
            if voicePlayer == nil { voicePlayer = services.makeVoicePlayer() }
            voicePlayback[note.id] = .playing(since: services.now())
            try await voicePlayer?.play(sound.data)
            if !Task.isCancelled { voicePlayback[note.id] = nil }
        } catch {
            voicePlayback[note.id] = .failed(error.message)
        }
    }

    private func sound(for note: VoiceNote) async throws(VoiceFailure) -> VoiceSound {
        if let known = voiceSounds[note.id] { return known }
        let data = try await voiceRepository().download(id: note.id)
        let sound = VoiceSound(data: data, peaks: WaveformPeaks.peaks(ofM4A: data) ?? [Float](repeating: 0.3, count: WaveformPeaks.count))
        voiceSounds[note.id] = sound
        return sound
    }
}
