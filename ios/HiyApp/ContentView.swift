import HiyOnboarding
import HiyOnboardingUI
import SwiftUI

struct ContentView: View {
    @State private var machine: OnboardingMachine?
    @State private var setupError: String?

    var body: some View {
        Group {
            if let machine {
                OnboardingView(machine: machine, openSettings: openSettings, copyToPasteboard: copy)
            } else if let setupError {
                Text(setupError).padding()
            } else {
                ProgressView()
            }
        }
        .task {
            guard machine == nil else { return }
            do {
                if let built = try OnboardingEnvironment.makeMachine() {
                    machine = built
                } else {
                    setupError = "This build can't create a wallet yet: the passkey domain isn't set up."
                }
            } catch {
                setupError = "Hiy couldn't start: \(error)"
            }
        }
    }

    private func openSettings() {
        #if os(iOS)
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        #endif
    }

    private func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #endif
    }
}
