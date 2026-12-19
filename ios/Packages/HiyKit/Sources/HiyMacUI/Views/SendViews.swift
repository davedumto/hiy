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
            case .amount: AmountScreen(model: model, flow: flow)
            case .reason: ReasonScreen(model: model, flow: flow)
            case .review: ReviewScreen(model: model, flow: flow)
            case .sending: SendingScreen()
            case .sent: SentScreen(model: model, flow: flow)
            case .failed(let failure): FailedScreen(model: model, flow: flow, failure: failure)
            }
        } else {
            Color.clear.onAppear { model.pop() }
        }
    }
}

private struct AmountScreen: View {
    let model: AppModel
    let flow: SendFlow

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("hiy.send.amount.nav")) { model.finishSend(); model.push(.choosePayee) }
            Pill { Text(Copy.text("hiy.send.amount.title", ["name": flow.recipient.name])).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary) }.padding(.top, 6)
            AmountText(text: flow.entry.display).padding(.top, 8)
            Text(problemText ?? Copy.text("hiy.send.fee"))
                .font(Theme.font(Theme.Size.body + 2)).foregroundStyle(problemText == nil ? Theme.Text.tertiary : Theme.Action.destructiveText)
                .padding(.bottom, 10)
            Keypad { flow.entry.press($0) }.padding(.horizontal, 16)
            PrimaryButton(title: Copy.text("common.next"), isEnabled: flow.entry.amount != nil && flow.problemBeforeReview != .notEnoughMoney) { flow.amountNext() }
                .padding(.horizontal, 16).padding(.top, 14)
            Spacer(minLength: 0)
        }
    }

    private var problemText: String? {
        switch flow.problemBeforeReview {
        case .notEnoughMoney: return Copy.text("hiy.send.amount.insufficient")
        case .sendingToYourself: return Copy.text("hiy.send.amount.self")
        case .noAddress: return Copy.text("hiy.send.amount.cannotReceive")
        default: return nil
        }
    }
}

private struct ReasonScreen: View {
    let model: AppModel
    @Bindable var flow: SendFlow

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("hiy.send.note.nav")) { flow.back() }
            AmountText(text: flow.entry.display).padding(.top, 10)
            Text(Copy.text("hiy.send.note.to", ["name": flow.recipient.name])).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary)
            VStack(alignment: .leading, spacing: 8) {
                Text(Copy.text("hiy.send.note.label")).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.tertiary).padding(.top, 18)
                Field(placeholder: Copy.text("hiy.send.note.example"), text: $flow.reason) { flow.reasonNext() }
                Text(Copy.text("hiy.send.note.help")).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.tertiary)
            }.padding(.horizontal, 16)
            Spacer()
            PrimaryButton(title: Copy.text("common.next"), isEnabled: flow.problemBeforeReview == nil) { flow.reasonNext() }.padding(16)
        }
    }
}

private struct ReviewScreen: View {
    let model: AppModel
    let flow: SendFlow

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("hiy.send.confirm.title", ["name": flow.recipient.name, "amount": flow.entry.display])) { flow.back() }
            GroupedList {
                row(Copy.text("hiy.send.confirm.to"), flow.recipient.name)
                RowDivider()
                row(Copy.text("hiy.send.amount.nav"), flow.entry.display)
                RowDivider()
                row(Copy.text("hiy.send.note.nav"), flow.trimmedReason)
                RowDivider()
                row(Copy.text("hiy.send.confirm.fee"), Copy.text("hiy.send.fee"))
                RowDivider()
                row(Copy.text("hiy.send.confirm.total"), flow.entry.display, bold: true)
            }.padding(.horizontal, 16).padding(.top, 6)
            if !model.isOnline {
                Text(Copy.text("error.offline")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary).padding(.top, 10)
            }
            Spacer()
            PrimaryButton(title: Copy.text("hiy.send.confirm.cta")) { flow.confirm() }.padding(16)
        }
    }

    private func row(_ label: String, _ value: String, bold: Bool = false) -> some View {
        HStack {
            Text(label).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary)
            Spacer()
            Text(value).font(Theme.font(Theme.Size.body + 2, bold ? Theme.Weight.headline : .regular)).foregroundStyle(Theme.Text.primary).lineLimit(1)
        }.padding(.horizontal, 16).padding(.vertical, 14)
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
        VStack(spacing: 14) {
            Spacer()
            ZStack {
                SuccessWave()
                PlaceholderTile(word: Copy.text("hiy.card.sent"))
            }
            Text(Copy.text("hiy.send.success.title", ["name": flow.recipient.name, "amount": flow.entry.display])).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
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
