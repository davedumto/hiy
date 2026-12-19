import HiyCore
import SwiftUI

/// The optional step after the name: pick a `@tag` (W13). "Get @{tag}" reserves it with Touch ID; "Not now" skips it.
struct TagStepView: View {
    let model: AppModel
    @State private var text = ""

    private var tag: String? { model.previewTag(text) }

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            Text(Copy.text("onboarding.tag.title")).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).multilineTextAlignment(.center)
                .foregroundStyle(Theme.Text.primary)
            Text(Copy.text("onboarding.tag.body")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center)
            Field(placeholder: Copy.text("onboarding.tag.placeholder"), text: $text) { reserve() }
            if case .failed(let message) = model.tagStatus {
                Text(message).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText).multilineTextAlignment(.center)
            }
            if model.tagStatus == .working {
                ProgressView().controlSize(.small).colorScheme(.dark)
            } else {
                PrimaryButton(title: Copy.text("onboarding.tag.cta", ["tag": tag ?? ""]), isEnabled: tag != nil) { reserve() }
            }
            Button(Copy.text("onboarding.tag.skip")) { model.skipTagStep() }
                .buttonStyle(.plain).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
                .frame(minHeight: Theme.minimumTapTarget)
            Spacer()
        }
        .padding(.horizontal, 28)
    }

    private func reserve() {
        guard tag != nil else { return }
        model.reserveTag(text)
    }
}

/// Shown instead of the send screens when a face's tag points at a different wallet than before (W16). Full screen on
/// purpose: it is the one moment a hiy could go to the wrong person.
struct AddressChangeView: View {
    let model: AppModel
    let change: AddressChange

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Circle().fill(Theme.Action.error).frame(width: 56, height: 56)
                .overlay(Text("!").font(Theme.font(28, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary))
            Text(Copy.text("face.change.title", ["name": change.face.name])).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline))
                .multilineTextAlignment(.center).foregroundStyle(Theme.Text.primary)
            Text(Copy.text("face.change.body", ["name": change.face.name, "tag": change.face.tag ?? ""]))
                .font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center)
            PrimaryButton(title: Copy.text("face.change.cta", ["name": change.face.name])) { model.confirmAddressChange() }
            Button(Copy.text("face.change.cancel")) { model.cancelAddressChange() }
                .buttonStyle(.plain).font(Theme.font(Theme.Size.body + 2, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                .frame(minHeight: Theme.minimumTapTarget)
            Spacer()
        }
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Surface.bubbleMine.opacity(0.0))
    }
}
