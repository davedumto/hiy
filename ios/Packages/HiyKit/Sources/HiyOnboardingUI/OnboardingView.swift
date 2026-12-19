import HiyCore
import HiyOnboarding
import SwiftUI

/// Draws the machine's state. Placeholder styling. It owns no logic: taps become machine calls and that is all.
public struct OnboardingView: View {
    private let machine: OnboardingMachine
    private let openSettings: @MainActor () -> Void
    private let copyToPasteboard: @MainActor (String) -> Void

    @State private var name = ""
    @State private var copied = false

    public init(
        machine: OnboardingMachine,
        openSettings: @escaping @MainActor () -> Void = {},
        copyToPasteboard: @escaping @MainActor (String) -> Void = { _ in }
    ) {
        self.machine = machine
        self.openSettings = openSettings
        self.copyToPasteboard = copyToPasteboard
    }

    public var body: some View {
        let screen = OnboardingScreen.screen(for: machine.state)
        VStack(spacing: 24) {
            Spacer()
            content(screen)
            Spacer()
            VStack(spacing: 12) {
                ForEach(screen.buttons, id: \.title) { button in
                    actionButton(button)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: 480)
        .task { await machine.start() }
        .animation(.default, value: screen)
    }

    @ViewBuilder
    private func content(_ screen: OnboardingScreen) -> some View {
        switch screen.kind {
        case .busy:
            VStack(spacing: 16) {
                ProgressView()
                Text(screen.title).font(.headline)
            }
        case .ready:
            ReadyContent(machine: machine, balance: screen.title, copied: $copied, copy: copyToPasteboard)
        case .name:
            VStack(spacing: 12) {
                Text(screen.title).font(.title2.bold()).multilineTextAlignment(.center)
                Text(screen.message).font(.subheadline).foregroundStyle(.secondary)
                TextField(Copy.text("onboarding.name.placeholder"), text: $name)
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.done)
                    .onSubmit { machine.submitName(name) }
            }
        case .welcome, .help, .syncing, .blocked:
            VStack(spacing: 12) {
                if screen.kind == .syncing { ProgressView() }
                Text(screen.title).font(.title.bold()).multilineTextAlignment(.center)
                if !screen.message.isEmpty {
                    Text(screen.message).font(.body).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                if let banner = screen.banner {
                    Text(banner).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center)
                }
            }
        }
    }

    private func actionButton(_ button: OnboardingScreen.Button) -> some View {
        let label = Text(button.title).frame(maxWidth: .infinity)
        return Group {
            if button.isPrimary {
                SwiftUI.Button { perform(button.action) } label: { label }.buttonStyle(.borderedProminent)
            } else {
                SwiftUI.Button { perform(button.action) } label: { label }.buttonStyle(.bordered)
            }
        }
        .controlSize(.large)
    }

    private func perform(_ action: OnboardingScreen.Action) {
        switch action {
        case .openSettings: openSettings()
        case .skipName: machine.skipName()
        case .submitName: machine.submitName(name)
        case .createWallet: Task { await machine.createWallet() }
        case .retry: Task { await machine.retry() }
        }
    }
}

/// The home screen the flow ends on: balance, address (tap to copy), and the first two faces.
private struct ReadyContent: View {
    let machine: OnboardingMachine
    let balance: String
    @Binding var copied: Bool
    let copy: @MainActor (String) -> Void

    var body: some View {
        VStack(spacing: 20) {
            if let name = machine.displayName {
                Text(Copy.text("ios.onboarding.ready.greeting", ["name": name])).font(.title3).foregroundStyle(.secondary)
            }
            Text(balance).font(.system(size: 56, weight: .bold, design: .rounded))
            if let address = machine.state.descriptor?.cAddress {
                SwiftUI.Button {
                    copy(address.string)
                    copied = true
                } label: {
                    Text(copied ? Copy.text("common.copied") : AddressFormat.shortened(address))
                        .font(.system(.callout, design: .monospaced))
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(.quaternary, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Copy.text("home.address.label"))
                .accessibilityHint(Copy.text("home.address.hint"))
            }
            Text(Copy.text("home.new.body")).font(.footnote).foregroundStyle(.secondary)
            HStack(spacing: 28) {
                ForEach(PlaceholderFace.defaults) { face in
                    VStack(spacing: 6) {
                        Text(face.emoji).font(.system(size: 36)).frame(width: 72, height: 72).background(.quaternary, in: Circle())
                        Text(face.name).font(.footnote)
                    }
                }
            }
        }
    }
}
