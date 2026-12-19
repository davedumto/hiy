import AppKit
import Foundation

/// The one celebration on a sent hiy: a wave that grows out of the tile, and a soft chime (D-059).
/// This is the rule for when each of them happens. The honeycomb waits for the hiyve screens.
public enum SuccessFeedback {
    /// The wave starts at 0 and is gone by this many seconds. Under a second, so it never makes the user wait.
    public static let waveDuration: TimeInterval = 0.8
    /// Two rings, the second starting a little after the first, both gone together at `waveDuration`.
    public static let ringCount = 2
    public static let ringStagger: TimeInterval = 0.15
    public static var ringDuration: TimeInterval { waveDuration - Double(ringCount - 1) * ringStagger }
    /// How loud the chime is, of the system's own sound volume. Soft on purpose.
    public static let chimeVolume: Float = 0.4
    /// The system sound the chime uses. Glass is short and light; the file ships with macOS.
    public static let chimeName = "Glass"

    /// Reduce Motion means no wave. The words and the tile are the whole message.
    public static func showsWave(reduceMotion: Bool) -> Bool { !reduceMotion }

    /// `uiSoundEffects` is the system's "Play user interface sound effects" setting, or nil when the user never changed it
    /// (macOS then plays them). Off means no chime.
    public static func playsChime(uiSoundEffects: Bool?) -> Bool { uiSoundEffects ?? true }

    /// The system setting "Play user interface sound effects". Nil when it was never set.
    public static func systemUISoundEffects(defaults: UserDefaults? = UserDefaults(suiteName: UserDefaults.globalDomain)) -> Bool? {
        guard let value = defaults?.object(forKey: "com.apple.sound.uiaudio.enabled") else { return nil }
        if let flag = value as? Bool { return flag }
        if let number = value as? NSNumber { return number.intValue != 0 }
        return nil
    }
}

/// Something that can play the chime once. The real one asks the system; tests use a counter.
public protocol Chime: Sendable {
    @MainActor func play()
}

/// Plays a system sound, unless the user turned interface sound effects off.
public struct SystemChime: Chime {
    private let uiSoundEffects: @Sendable () -> Bool?

    public init(uiSoundEffects: @escaping @Sendable () -> Bool? = { SuccessFeedback.systemUISoundEffects() }) {
        self.uiSoundEffects = uiSoundEffects
    }

    @MainActor public func play() {
        guard SuccessFeedback.playsChime(uiSoundEffects: uiSoundEffects()) else { return }
        guard let sound = NSSound(named: NSSound.Name(SuccessFeedback.chimeName)) else { return }
        sound.volume = SuccessFeedback.chimeVolume
        sound.play()
    }
}
