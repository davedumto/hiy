import HiyCore
import HiyOnboarding
import HiyOnboardingUI
import SwiftUI

/// O1 to O6, R3/R4 and X1 to X4 in the popover, drawn from `MacOnboardingScreen` and driven by the machine.
struct OnboardingFlowView: View {
    let model: AppModel

    var body: some View {
        let screen = MacOnboardingScreen.screen(for: model.machine.state)
        ZStack {
            if model.showingWalletReady {
                WalletReadyView()
            } else {
                OnboardingScreenContent(screen: screen, initialName: model.suggestedName, perform: perform).transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: screen)
        .animation(.easeInOut(duration: 0.2), value: model.showingWalletReady)
        .task { await model.machine.start() }
        // Onboarding does not measure itself and always takes the full height. A height asked for by an earlier screen
        // would otherwise stay, leaving the sheet short with its title cut off at the top.
        .onAppear { model.popoverWantsContentHeight(nil) }
        .onChange(of: screen) { model.popoverWantsContentHeight(nil) }
    }

    private func perform(_ action: MacOnboardingScreen.Action, name: String) {
        switch action {
        case .createWallet: Task { await model.machine.createWallet() }
        case .retry: Task { await model.machine.retry() }
        case .openSettings: model.openSystemSettings()
        case .submitName: model.machine.submitName(name)
        case .skipName: model.machine.skipName()
        case .contactSupport: break  // No support conversation exists yet; reported as unwired.
        }
    }
}

/// Draws one `MacOnboardingScreen`. Knows nothing about the machine; taps go to `perform`.
struct OnboardingScreenContent: View {
    let screen: MacOnboardingScreen
    var initialName = ""
    let perform: (MacOnboardingScreen.Action, String) -> Void
    @State private var name = ""

    var body: some View {
        switch screen.kind {
        case .launch, .home:
            Wordmark()
        case .busy:
            VStack(spacing: 22) {
                ProgressRing()
                Text(screen.title).font(Theme.font(Theme.Size.screenTitle + 6, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            }
        case .welcome:
            VStack(spacing: 0) {
                Spacer()
                Wordmark(size: 70)
                Spacer()
                VStack(spacing: 10) {
                    Text(screen.title).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).multilineTextAlignment(.center)
                        .foregroundStyle(Theme.Text.primary)
                    Text(screen.message).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center)
                    if let banner = screen.banner {
                        HStack(spacing: 8) {
                            Circle().fill(Theme.Action.error).frame(width: 18, height: 18)
                                .overlay(Text("!").font(Theme.font(12, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary))
                            Text(banner).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.primary)
                        }.padding(.top, 4)
                    }
                    buttons.padding(.top, 8)
                }
                .padding(.horizontal, 28).padding(.bottom, 56)
            }
        case .tile(let word):
            VStack(spacing: 14) {
                PlaceholderTile(word: word)
                Text(screen.title).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).multilineTextAlignment(.center)
                    .foregroundStyle(Theme.Text.primary)
                Text(screen.message).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center)
                if let hint = screen.hint {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(hint.title).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary)
                        Text(hint.path).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.primary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                    .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
                }
                buttons.padding(.top, 6)
            }
            .padding(.horizontal, 28)
        case .name:
            VStack(spacing: 14) {
                Text(screen.title).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).multilineTextAlignment(.center)
                    .foregroundStyle(Theme.Text.primary)
                Field(placeholder: Copy.text("onboarding.name.placeholder"), text: $name) { perform(.submitName, name) }
                PrimaryButton(title: Copy.text("onboarding.name.cta"), isEnabled: !name.trimmingCharacters(in: .whitespaces).isEmpty) { perform(.submitName, name) }
                Button(Copy.text("onboarding.name.skip")) { perform(.skipName, name) }
                    .buttonStyle(.plain).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
                    .frame(minHeight: Theme.minimumTapTarget)
            }
            .padding(.horizontal, 28)
            .onAppear { if name.isEmpty { name = initialName } }
        }
    }

    private var buttons: some View {
        VStack(spacing: 10) {
            ForEach(screen.buttons, id: \.title) { button in
                if button.isPrimary {
                    PrimaryButton(title: button.title) { perform(button.action, name) }
                } else {
                    SecondaryButton(title: button.title) { perform(button.action, name) }
                }
            }
        }
    }
}

struct Wordmark: View {
    var size: CGFloat = 64
    var body: some View {
        Text(Copy.text("common.brand")).font(Theme.font(size, Theme.Weight.wordmark)).tracking(-size * 0.06).foregroundStyle(Theme.Text.primary)
    }
}

/// The ring around the spinner of O4/O5.
struct ProgressRing: View {
    var body: some View {
        ZStack {
            Circle().stroke(Theme.Surface.fill2, lineWidth: 1).frame(width: 124, height: 124)
            Circle().stroke(Theme.Surface.fill3, lineWidth: 2).frame(width: 96, height: 96)
            Circle().fill(Theme.Surface.fill3).frame(width: 68, height: 68)
            ProgressView().controlSize(.small)
        }
    }
}

/// O5.
struct WalletReadyView: View {
    var body: some View {
        VStack(spacing: 14) {
            ZStack {
                Circle().stroke(Theme.Surface.fill2, lineWidth: 1).frame(width: 124, height: 124)
                Circle().stroke(Theme.Surface.fill3, lineWidth: 2).frame(width: 96, height: 96)
                Circle().fill(Theme.Action.primaryButtonBackground).frame(width: 68, height: 68)
                IconView(.check, size: 28).foregroundStyle(Theme.Action.primaryButtonText)
            }
            Text(Copy.text("onboarding.created.title")).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Text(Copy.text("onboarding.created.body")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary)
        }
    }
}
