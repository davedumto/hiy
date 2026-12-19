import SwiftUI

/// Throwaway Spike B screen: two buttons and a selectable log.
struct PasskeySpikeView: View {
    @StateObject private var model = PasskeySpikeModel()

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text(model.configurationNote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)

                HStack {
                    Button("Register") { model.register() }
                        .disabled(!model.canRegister)
                    Button("Sign") { model.sign() }
                        .disabled(!model.canSign)
                    Spacer()
                    Button("Copy log") { UIPasteboard.general.string = model.log }
                        .disabled(model.log.isEmpty)
                    Button("Clear", role: .destructive) { model.clearLog() }
                        .disabled(model.log.isEmpty)
                }
                .buttonStyle(.bordered)

                ScrollView {
                    Text(model.log.isEmpty ? "No output yet." : model.log)
                        .font(.system(.caption, design: .monospaced))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding()
            .navigationTitle("Spike B: passkey")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

#Preview {
    PasskeySpikeView()
}
