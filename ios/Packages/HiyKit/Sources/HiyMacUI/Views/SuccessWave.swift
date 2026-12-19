import SwiftUI

/// Two soft rings that grow out of the tile and fade, once, in under a second. With Reduce Motion on, nothing is drawn.
struct SuccessWave: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var grown = false

    var body: some View {
        ZStack {
            if SuccessFeedback.showsWave(reduceMotion: reduceMotion) {
                ForEach(0..<SuccessFeedback.ringCount, id: \.self) { ring in
                    RoundedRectangle(cornerRadius: 24)
                        .stroke(Theme.Text.primary.opacity(0.35), lineWidth: 2)
                        .frame(width: 76, height: 76)
                        .scaleEffect(grown ? 2.1 : 1)
                        .opacity(grown ? 0 : 0.6)
                        .animation(.easeOut(duration: SuccessFeedback.ringDuration).delay(Double(ring) * SuccessFeedback.ringStagger), value: grown)
                }
            }
        }
        .frame(width: 76, height: 76)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { grown = true }
    }
}

private struct ChimeKey: EnvironmentKey {
    static let defaultValue: any Chime = SystemChime()
}

extension EnvironmentValues {
    /// What plays the sent-hiy chime. Tests and snapshots replace it with a silent one.
    var hiyChime: any Chime {
        get { self[ChimeKey.self] }
        set { self[ChimeKey.self] = newValue }
    }
}
