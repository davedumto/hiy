import HiyCore
import SwiftUI

/// D1 to D6: choose who, the amount, the reason, review, sending, sent or didn't send.
struct ChoosePayeeView: View {
    let model: AppModel
    @State private var query = ""
    @State private var results = RecipientResults()
    #if DEBUG
    @State private var address = ""
    @State private var addressError: String?
    #endif

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("home.actions.hiy"), leading: Copy.text("common.cancel"), showsChevron: false) { model.pop() }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Field(placeholder: Copy.text("hiy.send.search"), text: $query)
                    if let tagged = results.tagged { section(Copy.text("hiy.send.section.people"), [tagged]) }
                    if let phone = results.phone {
                        section(Copy.text("hiy.send.section.people"), [phone])
                        Text(Copy.text("hiy.send.search.phone")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary).padding(.leading, 6)
                    }
                    if let missing = results.tagNotFound {
                        Text(Copy.text("hiy.send.search.notFound", ["tag": missing])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).padding(.leading, 6)
                    }
                    if results.lookupFailed {
                        Text(Copy.text("hiy.send.search.offline")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).padding(.leading, 6)
                    }
                    if !results.faces.isEmpty { section(Copy.text("hiy.send.section.faces"), results.faces) }
                    if model.sampleDataOn {
                        if !groups.isEmpty { hiyveSection }
                        if !samplePeople.isEmpty { section(Copy.text("hiy.send.section.people"), samplePeople) }
                        HStack { SampleDataNote(text: Copy.text("hiy.send.sampleNote")); Spacer() }.padding(.top, 4)
                    }
                    #if DEBUG
                    SectionLabel(Copy.text("debug.send.paste"))
                    Field(placeholder: Copy.text("debug.send.paste.placeholder"), text: $address) { payToAddress() }
                    if let addressError { Text(addressError).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText) }
                    #endif
                    if let reason = model.sendUnavailableReason {
                        Text(reason).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText)
                    }
                }.padding(.horizontal, 16).padding(.bottom, 16)
            }
        }
        .task(id: query) {
            // A tag is looked up after a short pause, so typing does not ask the relay for every letter.
            if query.trimmingCharacters(in: .whitespaces).hasPrefix("@") { try? await Task.sleep(for: .milliseconds(350)) }
            guard !Task.isCancelled else { return }
            results = await model.recipients(matching: query)
        }
    }

    private var hiyveSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionLabel(Copy.text("hiy.send.section.hiyves"))
            GroupedList {
                ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                    if index > 0 { RowDivider() }
                    Button { model.select(group); model.sampleDataOn = true } label: {
                        HStack(spacing: 12) {
                            AvatarView(initial: String(group.title.prefix(1)), tintKey: group.tintKey, size: 34, isHiyve: true)
                            VStack(alignment: .leading) {
                                Text(group.title).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                                Text(group.subtitle.components(separatedBy: " · ").first ?? "").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                            }
                            Spacer()
                        }.padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
    }

    private func section(_ title: String, _ people: [Person]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionLabel(title)
            GroupedList {
                ForEach(Array(people.enumerated()), id: \.element.id) { index, person in
                    if index > 0 { RowDivider() }
                    Button { Task { await model.chooseRecipient(person) } } label: {
                        HStack(spacing: 12) {
                            AvatarView(initial: person.initial, tintKey: person.tintKey, size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(person.name).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                                if let tag = person.tag, person.name != "@\(tag)" {
                                    Text("@\(tag)").font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary)
                                }
                            }
                            Spacer()
                        }.padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
    }

    private var groups: [Conversation] { filtered(SampleData.conversations.filter { $0.kind == .hiyve }) { $0.title } }
    private var samplePeople: [Person] { filtered(SampleData.people) { $0.name } }

    private func filtered<T>(_ items: [T], name: (T) -> String) -> [T] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? items : items.filter { name($0).localizedCaseInsensitiveContains(q) }
    }

    #if DEBUG
    /// For developers only: a pasted address skips the directory. It is not in release builds (W15).
    private func payToAddress() {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = try? StellarAddress(text) else {
            addressError = Copy.text("debug.send.paste.invalid")
            return
        }
        addressError = nil
        let short = AddressText.short(parsed)
        model.beginHiy(to: Person(id: "pasted-\(parsed.string)", name: short, tintKey: "Cash", address: parsed))
    }
    #endif
}

struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.tertiary).padding(.leading, 6).padding(.top, 6)
    }
}

enum AddressText {
    /// `CABC1…WXYZ`: enough to recognise.
    static func short(_ address: StellarAddress) -> String {
        let text = address.string
        return text.count > 12 ? "\(text.prefix(5))…\(text.suffix(4))" : text
    }
}

struct SendScreen: View {
    let model: AppModel

    var body: some View {
        if let flow = model.send {
            switch flow.step {
            case .amount, .reason, .review: AmountSheet(model: model, flow: flow)
            case .sending: SendingScreen()
            case .sent: SentScreen(model: model, flow: flow)
            case .failed(let failure): FailedScreen(model: model, flow: flow, failure: failure)
            }
        } else {
            Color.clear.onAppear { model.pop() }
        }
    }
}

/// One sheet for a hiy (P1): the amount, what it is for, and one button that asks for Touch ID. Enter confirms, Esc cancels.
/// The amount and the person are on the sheet, so nothing is signed that the person has not seen, whether or not the balance is hidden.
private struct AmountSheet: View {
    let model: AppModel
    @Bindable var flow: SendFlow
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text(flow.mode == .ask ? "amount.sheet.modeAsk" : "home.actions.hiy"), leading: Copy.text("common.cancel"), showsChevron: false) { cancel() }
                .keyboardShortcut(.cancelAction)
            // The middle scrolls, so a tall sheet (the balance card, a voice note chip, the keypad) is never cut off; the title bar
            // and the button stay where they are.
            ScrollView {
                VStack(spacing: 0) {
                    if flow.payingAsk == nil, model.asksEnabled { ModePicker(mode: $flow.mode).padding(.top, 2) }
                    Pill { Text(Copy.text(flow.mode == .ask ? "ask.sheet.title" : "hiy.send.amount.title", ["name": flow.recipient.name])).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary) }.padding(.top, 4)
                    AmountText(text: flow.amountDisplay).padding(.top, 6)
                    Text(problemText ?? (flow.mode == .ask ? "" : Copy.text("hiy.send.fee")))
                        .font(Theme.font(Theme.Size.body)).foregroundStyle(problemText == nil ? Theme.Text.tertiary : Theme.Action.destructiveText)
                    Field(placeholder: Copy.text("amount.sheet.reason"), text: $flow.reason) { confirm() }
                        .padding(.horizontal, 16).padding(.top, 8)
                    if flow.canAttachVoice { VoiceButton(flow: flow).padding(.horizontal, 16).padding(.top, 8) }
                    if flow.payingAsk == nil { Keypad { flow.entry.press($0) }.padding(.horizontal, 16).padding(.top, 10) }
                    if !model.isOnline {
                        Text(Copy.text("error.offline")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary).padding(.top, 8)
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            PrimaryButton(title: flow.mode == .ask ? Copy.text("amount.sheet.confirmAsk", ["name": flow.recipient.name]) : Copy.text("amount.sheet.confirmHiy"), isEnabled: flow.problemBeforeReview == nil) { confirm() }
                .keyboardShortcut(.defaultAction).padding(16)
        }
        // Typing works as well as the keypad.
        .focusable().focused($focused).focusEffectDisabled()
        .onAppear { focused = true }
        .onKeyPress(characters: .decimalDigits) { press in
            guard flow.payingAsk == nil else { return .ignored }
            guard let digit = press.characters.first?.wholeNumberValue else { return .ignored }
            flow.entry.press(.digit(digit)); return .handled
        }
        .onKeyPress(characters: CharacterSet(charactersIn: ".,")) { _ in
            guard flow.payingAsk == nil else { return .ignored }
            flow.entry.press(.point); return .handled
        }
        .onKeyPress(.delete) {
            guard flow.payingAsk == nil else { return .ignored }
            flow.entry.press(.delete); return .handled
        }
    }

    private func confirm() { flow.submit() }

    private func cancel() {
        model.finishSend()
        model.push(.choosePayee)
    }

    private var problemText: String? {
        switch flow.problemBeforeReview {
        case .notEnoughMoney: return Copy.text("hiy.send.amount.insufficient")
        case .sendingToYourself: return Copy.text("hiy.send.amount.self")
        case .noAddress: return Copy.text("hiy.send.amount.cannotReceive")
        case .cannotAsk: return Copy.text("hiy.send.amount.cannotAsk")
        default: return nil
        }
    }
}

/// The voice note on the amount sheet (D-079): hold to record up to a minute, let go to keep it, the cross takes it away.
private struct VoiceButton: View {
    @Bindable var flow: SendFlow

    var body: some View {
        VStack(spacing: 4) {
            switch flow.recording {
            case .ready(let clip): ready(clip)
            case .recording: pill(Copy.text("voice.record.status"), highlighted: true)
            case .none, .failed: pill(Copy.text("amount.sheet.voice"), highlighted: false).gesture(hold)
            }
            if case .failed(let failure) = flow.recording {
                Text(failure.message).font(Theme.font(Theme.Size.small)).foregroundStyle(failure == .tooShort ? Theme.Text.tertiary : Theme.Action.destructiveText)
            }
        }
    }

    /// Down starts, up stops. No minimum time: the recorder decides when it was too short.
    private var hold: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { _ in flow.beginRecording() }
            .onEnded { _ in flow.endRecording() }
    }

    private func pill(_ text: String, highlighted: Bool) -> some View {
        HStack(spacing: 8) {
            IconView(.voiceNote, size: 16)
            Text(text).font(Theme.font(Theme.Size.body, Theme.Weight.button))
        }
        .foregroundStyle(highlighted ? Theme.Action.primaryButtonText : Theme.Text.secondary)
        .frame(maxWidth: .infinity).frame(height: 38)
        .background(highlighted ? Theme.Action.primaryButtonBackground : Theme.Surface.fill3, in: Capsule())
        .contentShape(Capsule())
        .accessibilityLabel(text)
    }

    private func ready(_ clip: VoiceClip) -> some View {
        HStack(spacing: 10) {
            IconView(.voiceNote, size: 16).foregroundStyle(Theme.Text.secondary)
            Text(Copy.text("voice.chip.label", ["duration": VoiceTime.text(milliseconds: clip.durationMs)]))
                .font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
            Spacer(minLength: 4)
            HStack(spacing: 2) {
                ForEach(Array(clip.peaks.prefix(24).enumerated()), id: \.offset) { _, peak in
                    Capsule().fill(Theme.Text.secondary).frame(width: 2, height: 4 + CGFloat(peak) * 12)
                }
            }
            Button { flow.removeVoice() } label: {
                Text("×").font(Theme.font(20)).foregroundStyle(Theme.Text.secondary).frame(width: 28, height: 28)
            }
            .buttonStyle(.plain).accessibilityLabel(Copy.text("voice.chip.remove"))
        }
        .padding(.horizontal, 14).frame(height: 38)
        .background(Theme.Surface.fill3, in: Capsule())
    }
}

/// Hiy or Ask on the amount sheet.
private struct ModePicker: View {
    @Binding var mode: SendFlow.Mode

    var body: some View {
        HStack(spacing: 4) {
            segment(Copy.text("amount.sheet.modeHiy"), .hiy)
            segment(Copy.text("amount.sheet.modeAsk"), .ask)
        }
        .padding(3).background(Theme.Surface.fill3, in: Capsule())
    }

    private func segment(_ title: String, _ value: SendFlow.Mode) -> some View {
        Button { mode = value } label: {
            Text(title).font(Theme.font(Theme.Size.body, Theme.Weight.button))
                .foregroundStyle(mode == value ? Theme.Action.primaryButtonText : Theme.Text.secondary)
                .padding(.horizontal, 18).padding(.vertical, 6)
                .background(mode == value ? Theme.Action.primaryButtonBackground : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain).accessibilityAddTraits(mode == value ? .isSelected : [])
    }
}

private struct SendingScreen: View {
    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            ProgressRing()
            Text(Copy.text("common.sending")).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Spacer()
        }
    }
}

struct SentScreen: View {
    let model: AppModel
    let flow: SendFlow
    @Environment(\.hiyChime) private var chime

    var body: some View {
        if flow.mode == .ask { askSent } else { hiySent }
    }

    /// An ask is quiet: no wave, no chime, because no money moved.
    private var askSent: some View {
        VStack(spacing: 14) {
            Spacer()
            Text(Copy.text("ask.sent.title", ["name": flow.recipient.name, "amount": flow.amountDisplay]))
                .font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).multilineTextAlignment(.center)
            Text(Copy.text("ask.sent.body")).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.secondary)
            PrimaryButton(title: Copy.text("common.done")) { model.finishSend() }.padding(.horizontal, 28).padding(.top, 6)
            Spacer()
        }
    }

    private var hiySent: some View {
        VStack(spacing: 14) {
            Spacer()
            ZStack {
                SuccessWave()
                PlaceholderTile(word: Copy.text("hiy.card.sent"))
            }
            Text(Copy.text("hiy.send.success.title", ["name": flow.recipient.name, "amount": flow.amountDisplay])).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Text(flow.trimmedReason).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.secondary)
            PrimaryButton(title: Copy.text("common.done")) { model.finishSend() }.padding(.horizontal, 28).padding(.top, 6)
            Spacer()
        }
        .onAppear { chime.play() }
    }
}

private struct FailedScreen: View {
    let model: AppModel
    let flow: SendFlow
    let failure: SendFailure

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            PlaceholderTile(word: Copy.text("common.didntSend"))
            Text(Copy.text(failure.moneyDidNotMove ? "hiy.send.failed.title" : "hiy.send.failed.unsure")).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Text(failure.message).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center).padding(.horizontal, 28)
            VStack(spacing: 10) {
                PrimaryButton(title: Copy.text("common.tryAgain")) { flow.retry() }
                SecondaryButton(title: Copy.text("common.close")) { model.finishSend() }
            }.padding(.horizontal, 28).padding(.top, 6)
            Spacer()
        }
    }
}
