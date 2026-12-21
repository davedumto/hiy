import HiyCore
import SwiftUI

/// The header of a conversation: the face (or faces), the name and @tag, and the two things you do here: Hiy and Ask (P1).
struct ConversationHeader: View {
    let conversation: Conversation
    let model: AppModel
    var showsExpandControl = true

    var body: some View {
        HStack(spacing: 12) {
            if !model.isExpanded {
                Button { model.closeThread() } label: {
                    BackChevron().foregroundStyle(Theme.Text.secondary)
                        .frame(width: 28, height: Theme.minimumTapTarget).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel(Copy.text("home.list.all"))
            }
            AvatarView(initial: conversation.id == "me" ? model.avatarInitial : String(conversation.title.prefix(1)), tintKey: conversation.tintKey, size: 42,
                       isHiyve: conversation.kind == .hiyve, image: conversation.id == "me" ? model.accountPicture : model.picture(for: conversation.person?.address))
            VStack(alignment: .leading, spacing: 1) {
                Text(conversation.id == "me" ? model.displayName : conversation.title)
                    .font(Theme.font(Theme.Size.screenTitle, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).lineLimit(1)
                Text(subtitle).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).lineLimit(1)
            }
            Spacer(minLength: 4)
            ThreadActionButton(title: Copy.text("home.actions.hiy"), isPrimary: true) { startHiy() }
            if model.asksEnabled {
                ThreadActionButton(title: Copy.text("home.actions.ask"), isPrimary: false) { startAsk() }
            }
            if showsExpandControl {
                Button { model.setExpanded(!model.isExpanded) } label: {
                    IconView(model.isExpanded ? .collapse : .expand, size: 20).foregroundStyle(Theme.Text.secondary)
                        .frame(width: 30, height: Theme.minimumTapTarget)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Copy.text(model.isExpanded ? "home.window.collapse" : "home.window.expand"))
            }
        }
        .padding(.horizontal, 6).padding(.top, 8).padding(.bottom, 6)
    }

    /// `@kemi` when the person was found by tag, else the line the conversation already has.
    private var subtitle: String {
        if let tag = conversation.person?.tag { return Copy.text("home.thread.subtitle.tag", ["tag": tag]) }
        return conversation.subtitle
    }

    private func startHiy() {
        if let person = conversation.person { model.beginHiy(to: person) } else if let hiyve = model.selectedHiyve { model.push(.hiyveMember(hiyve.id, asking: false)) } else { model.choosePayee() }
    }

    private func startAsk() {
        if let person = conversation.person { model.beginAsk(from: person) } else if let hiyve = model.selectedHiyve { model.push(.hiyveMember(hiyve.id, asking: true)) } else { model.choosePayee(asking: true) }
    }
}

/// The two actions of a thread: Hiy (filled) and Ask (outlined).
struct ThreadActionButton: View {
    let title: String
    let isPrimary: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button))
                .foregroundStyle(isPrimary ? Theme.Action.primaryButtonText : Theme.Text.primary)
                .padding(.horizontal, 14).frame(height: 34).fixedSize()
                .background(isPrimary ? Theme.Action.primaryButtonBackground : Theme.Surface.fill3, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// Fades the top and bottom edge of a scrolling area, for a mask. Any opaque colour does: only its opacity is used.
struct ScrollEdgeFade: View {
    static let height: CGFloat = 16
    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [.clear, Theme.Text.primary], startPoint: .top, endPoint: .bottom).frame(height: Self.height)
            Theme.Text.primary
            LinearGradient(colors: [Theme.Text.primary, .clear], startPoint: .top, endPoint: .bottom).frame(height: Self.height)
        }
    }
}

/// One conversation: header, the thread, the composer (frames D7, E1, D7b, J6).
struct ConversationView: View {
    let model: AppModel
    var showsExpandControl = true
    @State private var metrics = ThreadMetrics()
    @Environment(\.balanceCardModel) private var balanceModel

    var body: some View {
        let conversation = model.selectedConversation
        VStack(spacing: 0) {
            ConversationHeader(conversation: conversation, model: model, showsExpandControl: showsExpandControl)
            // In the dropdown the balance card sits under the header, as it does under a back bar.
            if let balanceModel { BalanceHeader(model: balanceModel, style: .compact).padding(.top, 6) }
            if !model.isOnline { OfflineBanner() }
            if model.sampleDataOn { SampleDataNote(text: SampleData.notice).padding(.top, 6).padding(.bottom, 4) }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 14) {
                        if conversation.id == "sunday" { HiyveCardView(model: model) }
                        ForEach(model.selectedThread) { item in
                            ThreadItemView(item: item, model: model, partner: conversation.person?.name ?? conversation.title).id(item.id)
                        }
                    }
                    .padding(.horizontal, 4).padding(.vertical, 14)
                    .reportsHeight(as: \.content)
                }
                .reportsHeight(as: \.viewport)
                .onChange(of: model.selectedThread.count) { _, _ in
                    if let last = model.selectedThread.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
                }
            }
            // Messages scroll under a soft edge, with a little room below the balance card, so they never meet it in a hard line.
            .mask(ScrollEdgeFade())
            .padding(.top, 8)
            if model.failedHiyCount(in: conversation.id) > 0 {
                HStack(spacing: 8) {
                    Text(Copy.text("hiy.send.failedCount", ["count": "\(model.failedHiyCount(in: conversation.id))"])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                    Button { model.retryFailedHiy() } label: {
                        HStack(spacing: 4) { Text(Copy.text("common.retry")); IconView(.retry, size: 14) }.font(Theme.font(Theme.Size.body, Theme.Weight.button))
                            .foregroundStyle(Theme.Text.primary)
                    }.buttonStyle(.plain)
                }.padding(.vertical, 6)
            }
            // A plain note is only ever shown on the sender's own screen, so real conversations do not offer one until chat exists.
            if model.showsNoteComposer(in: conversation.id) { Composer(model: model, conversation: conversation) }
        }
        .reportsHeight(as: \.total)
        .onPreferenceChange(ThreadMetricsKey.self) { metrics = $0 }
        .preference(key: WantedContentHeightKey.self, value: metrics.wantedHeight)
    }
}

struct OfflineBanner: View {
    var body: some View {
        Text(Copy.text("error.offline.thread"))
            .font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
            .frame(maxWidth: .infinity, alignment: .leading).padding(14)
            .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.groupedList).stroke(Theme.Surface.frameRim, lineWidth: 1))
            .padding(.top, 8)
    }
}

struct ThreadItemView: View {
    let item: ThreadItem
    let model: AppModel
    let partner: String

    var body: some View {
        switch item {
        case .day(_, let label):
            Text(label).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.timeLabel).padding(.top, 6)
        case .text(_, let fromThem, let text):
            HStack(alignment: .bottom, spacing: 8) {
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedConversation.tintKey, size: 34, image: model.picture(for: model.selectedConversation.person?.address)) } else { Spacer(minLength: 40) }
                Text(text).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .background(fromThem ? Theme.Surface.bubbleTheirs : Theme.Surface.bubbleMine, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble))
                if fromThem { Spacer(minLength: 40) } else { AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 34, image: model.accountPicture) }
            }
        case .voice(_, let fromThem, let seconds):
            HStack(spacing: 8) {
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedConversation.tintKey, size: 34, image: model.picture(for: model.selectedConversation.person?.address)) }
                VoiceNoteBubble(seconds: seconds)
                Spacer(minLength: 40)
            }
        case .hiy(let card):
            HiyCardView(card: card, model: model)
        case .ask(let card):
            AskCardView(card: card, model: model)
        case .hiyve(let card):
            HiyveMembersCard(card: card, model: model)
        case .bill(let card):
            BillCardView(card: card, model: model)
        }
    }
}

/// The waveform and the play button of a voice note. With a `playback` it is a real note (play, stop, progress); without one it is the
/// plain sample bubble.
struct VoiceNoteBubble: View {
    let seconds: Int
    var peaks: [Float]?
    var playback: VoicePlayback?
    var onToggle: (() -> Void)?

    /// What the bars show before this Mac has the sound.
    static let placeholder: [Float] = [0.35, 0.7, 0.5, 0.9, 0.55, 0.8, 0.4, 0.7, 0.5]

    var body: some View {
        HStack(spacing: 12) {
            Button { onToggle?() } label: {
                Circle().fill(Theme.Action.primaryButtonBackground).frame(width: 34, height: 34)
                    .overlay(playGlyph)
            }
            .buttonStyle(.plain).disabled(onToggle == nil)
            .accessibilityLabel(Copy.text(isPlaying ? "voice.note.stop" : "voice.note.play"))
            waveform
            Text(timeText).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.Surface.bubbleTheirs, in: Capsule())
        .accessibilityElement(children: .contain)
    }

    private var isPlaying: Bool { if case .playing = playback { true } else { false } }

    /// Play, or a small square while it plays or loads (the design has no stop icon).
    @ViewBuilder
    private var playGlyph: some View {
        if case .loading = playback {
            ProgressView().controlSize(.small)
        } else if isPlaying {
            RoundedRectangle(cornerRadius: 2).fill(Theme.Action.primaryButtonText).frame(width: 11, height: 11)
        } else {
            IconView(.play, size: 14).foregroundStyle(Theme.Action.primaryButtonText)
        }
    }
    private var timeText: String { VoiceTime.text(milliseconds: seconds * 1000) }

    @ViewBuilder
    private var waveform: some View {
        let bars = (peaks?.isEmpty == false ? peaks : nil) ?? Self.placeholder
        if case .playing(let since) = playback {
            TimelineView(.animation(minimumInterval: 1.0 / 20)) { context in
                barsView(bars, progress: min(1, max(0, context.date.timeIntervalSince(since) / Double(max(1, seconds)))))
            }
        } else {
            barsView(bars, progress: nil)
        }
    }

    private func barsView(_ bars: [Float], progress: Double?) -> some View {
        HStack(spacing: 3) {
            ForEach(Array(bars.enumerated()), id: \.offset) { index, peak in
                let played = progress.map { Double(index) / Double(bars.count) < $0 } ?? false
                Capsule().fill(played ? Theme.Text.primary : Theme.Text.secondary).frame(width: 2, height: 4 + CGFloat(peak) * 14)
            }
        }
        .frame(height: 20)
    }
}

/// A voice note on a hiy card: the bubble wired to the model's playback.
struct VoiceNoteCard: View {
    let note: VoiceNote
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            VoiceNoteBubble(seconds: note.seconds, peaks: model.voicePeaks(for: note.id), playback: model.voicePlayback[note.id]) { model.toggleVoice(note) }
                .accessibilityLabel(Copy.text("voice.card.label", ["duration": VoiceTime.text(milliseconds: note.durationMs)]))
            if case .failed(let message) = model.voicePlayback[note.id] {
                Text(message).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Action.destructiveText)
            }
        }
    }
}

/// "You hiy'd Tobi $12.00 Taxi from the airport" and its states: sending, sent, didn't send, incoming, accepted, declined.
struct HiyCardView: View {
    let card: HiyCard
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // The amount is the largest thing on the card (W4); the sentence under it says who and which way.
            Text(card.amount.dollarsDisplay)
                .font(Theme.font(Theme.Size.amountCard, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Text(deck)
                .font(Theme.font(Theme.Size.body + 3, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            if !card.reason.isEmpty {
                Text(card.reason).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
            }
            if let voice = card.voice { VoiceNoteCard(note: voice, model: model).padding(.top, 6) }
            HStack(alignment: .center, spacing: 8) {
                footer
                Spacer(minLength: 8)
                if let created = card.createdAt {
                    Text(created, format: .dateTime.hour().minute()).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
                }
            }.padding(.top, 8)
            CardDetails(card: card)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(20)
        .background(card.direction == .sent ? Theme.Surface.bubbleMine : Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.hiyCard).stroke(Theme.Surface.divider, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /// The sentence under the amount. A hiy held for someone not on Hiy says it is waiting until they accept (P9).
    private var deck: String {
        if let forBill = model.billOfHiy(forTx: card.txHash) {
            return AppModel.billHiyText(sent: card.direction == .sent, counterpart: card.counterpart, forBill: forBill)
        }
        if card.direction == .sent {
            if case .waiting = card.status, card.heldForNonUser {
                return Copy.text("hiy.card.waitingTitle", ["amount": card.amount.dollarsDisplay, "name": card.counterpart])
            }
            return Copy.text("hiy.card.sentTitle", ["name": card.counterpart])
        }
        return Copy.text("hiy.card.receivedTitle", ["name": card.counterpart])
    }

    @ViewBuilder
    private var footer: some View {
        switch card.status {
        case .sending:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text(Copy.text("common.sending")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary) }
        case .sent:
            StatusChip(text: Copy.text("hiy.card.sent") + (card.isSample ? Copy.text("common.sample.suffix") : ""))
        case .failed:
            HStack {
                Circle().fill(Theme.Action.error).frame(width: 20, height: 20)
                    .overlay(Text("!").font(Theme.font(12, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary))
                Text(Copy.text("common.didntSend")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Button { model.retryFailedHiy() } label: {
                    HStack(spacing: 6) { Text(Copy.text("common.retry")); IconView(.retry, size: 15) }
                        .font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Action.primaryButtonText)
                        .padding(.horizontal, 16).padding(.vertical, 9).background(Theme.Action.primaryButtonBackground, in: Capsule())
                }.buttonStyle(.plain)
            }
        case .incoming:
            incomingButtons
        case .incomingFailed(let message):
            VStack(alignment: .leading, spacing: 8) {
                Text(message).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Action.destructiveText)
                incomingButtons
            }
        case .working(let text):
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text(text).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary) }
        case .accepted:
            StatusChip(text: Copy.text("hiy.card.accepted") + (card.isSample ? Copy.text("common.sample.suffix") : ""))
        case .received:
            StatusChip(text: Copy.text("hiy.card.received"))
        case .declined:
            StatusChip(text: card.direction == .sent ? Copy.text("hiy.card.declinedMine", ["amount": card.amount.dollarsDisplay]) : Copy.text("hiy.card.declined"))
        case .waiting(let expiresAt):
            // The countdown follows the clock without the model having to tick.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                StatusChip(text: card.heldForNonUser
                           ? Copy.text("claim.card.pending", ["name": card.counterpart])
                           : Copy.text("hiy.card.waiting", ["name": card.counterpart, "countdown": Countdown.refundsIn(expiresAt, now: context.date)]))
            }
        case .refunding:
            StatusChip(text: Copy.text("hiy.card.refunding", ["amount": card.amount.dollarsDisplay]))
        case .notClaimed:
            StatusChip(text: card.heldForNonUser
                       ? Copy.text("claim.card.refunded", ["name": card.counterpart, "amount": card.amount.dollarsDisplay])
                       : Copy.text("hiy.card.notAccepted", ["name": card.counterpart, "amount": card.amount.dollarsDisplay]))
        case .expired:
            StatusChip(text: Copy.text("hiy.card.expired", ["name": card.counterpart]))
        }
    }

    private var incomingButtons: some View {
        HStack(spacing: 10) {
            PrimaryButton(title: Copy.text("common.accept")) { model.acceptIncoming(id: card.id) }
            SecondaryButton(title: Copy.text("common.decline")) { model.declineIncoming(id: card.id) }
        }
    }
}

/// "You asked Tobi" / "Tobi asked you", with the amount first like a hiy, and what can be done with it (D-077).
/// An ask is softer than a hiy: it has no wave and no chime, and it is drawn with the plain card fill.
struct AskCardView: View {
    let card: AskCard
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(card.ask.amount.dollarsDisplay)
                .font(Theme.font(Theme.Size.amountCard, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            Text(deck).font(Theme.font(Theme.Size.body + 3, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            if !card.ask.reason.isEmpty {
                Text(card.ask.reason).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
            }
            HStack(alignment: .center, spacing: 8) {
                footer
                Spacer(minLength: 8)
                Text(card.ask.createdAt, format: .dateTime.hour().minute()).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
            }.padding(.top, 8)
            if let failure = card.failure {
                Text(failure).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Action.destructiveText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(20)
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.hiyCard).stroke(Theme.Surface.divider, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    private var deck: String {
        Copy.text(card.ask.role == .asker ? "ask.card.mine" : "ask.card.theirs", ["name": card.counterpart])
    }

    @ViewBuilder
    private var footer: some View {
        let mine = card.ask.role == .asker
        switch card.ask.state {
        case .open:
            if card.isWorking {
                ProgressView().controlSize(.small)
            } else if mine {
                HStack(spacing: 10) {
                    StatusChip(text: Copy.text("ask.status.open", ["name": card.counterpart]))
                    Button { model.cancelAsk(id: card.ask.id) } label: {
                        Text(Copy.text("ask.action.cancel")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.secondary)
                    }.buttonStyle(.plain)
                }
            } else {
                HStack(spacing: 10) {
                    PrimaryButton(title: Copy.text("ask.action.pay", ["amount": card.ask.amount.dollarsDisplay])) { model.payAsk(id: card.ask.id) }
                    SecondaryButton(title: Copy.text("common.decline")) { model.declineAsk(id: card.ask.id) }
                }
            }
        case .paid:
            StatusChip(text: Copy.text("ask.status.paid"))
        case .declined:
            StatusChip(text: mine ? Copy.text("ask.status.declinedMine", ["name": card.counterpart]) : Copy.text("ask.status.declinedTheirs"))
        case .cancelled:
            StatusChip(text: mine ? Copy.text("ask.status.cancelledMine") : Copy.text("ask.status.cancelledTheirs", ["name": card.counterpart]))
        }
    }
}

/// The small capsule that says where a hiy or an ask stands.
struct StatusChip: View {
    let text: String
    var body: some View {
        Text(text).font(Theme.font(Theme.Size.small + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.secondary)
            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10).padding(.vertical, 4).background(Theme.Surface.fill3, in: Capsule())
    }
}

/// "Details" under a card: the other side's Hiy tag and the transaction, for the person who wants them. Hidden until asked for.
struct CardDetails: View {
    let card: HiyCard
    @State private var open = false

    var body: some View {
        if card.counterpartTag != nil || card.txHash != nil {
            VStack(alignment: .leading, spacing: 6) {
                Button { open.toggle() } label: {
                    HStack(spacing: 4) {
                        Text(Copy.text("details.card.title")).font(Theme.font(Theme.Size.small, Theme.Weight.button))
                        Text(open ? "⌃" : "⌄").font(Theme.font(Theme.Size.small))
                    }.foregroundStyle(Theme.Text.timeLabel)
                }.buttonStyle(.plain)
                if open {
                    if let tag = card.counterpartTag { line(Copy.text("details.card.tag"), Copy.text("home.thread.subtitle.tag", ["tag": tag])) }
                    if let hash = card.txHash { line(Copy.text("details.card.transaction"), hash) }
                }
            }.padding(.top, 6)
        }
    }

    private func line(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
            Text(value).font(.system(size: Theme.Size.small, design: .monospaced)).foregroundStyle(Theme.Text.secondary).textSelection(.enabled)
        }
    }
}

/// Frame F4. Sample data: paying the share settles the sample bill and moves no money.
struct HiyveCardView: View {
    let model: AppModel

    var body: some View {
        let hiyve = model.hiyve
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(hiyve.title).font(Theme.font(Theme.Size.screenTitle - 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Text(hiyve.total.dollarsDisplay).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
            }
            ForEach(hiyve.shares) { share in
                Theme.Surface.divider.frame(height: 1)
                HStack(spacing: 12) {
                    AvatarView(initial: share.id == "you" ? model.avatarInitial : String(share.name.prefix(1)), tintKey: share.tintKey, size: 30,
                               image: share.id == "you" ? model.accountPicture : nil)
                    Text(share.name).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                    Spacer()
                    Text(share.amount.dollarsDisplay).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                    Text(Self.label(share.state)).font(Theme.font(Theme.Size.body + 1, share.state == .paid ? Theme.Weight.button : .regular))
                        .foregroundStyle(share.state == .paid ? Theme.Text.primary : Theme.Text.secondary)
                        .frame(minWidth: 78, alignment: .trailing)
                }
            }
            ProgressBar(fraction: hiyve.progress)
            Text(Copy.text("hiyve.card.progress", ["settled": hiyve.settled.dollarsDisplay, "total": hiyve.total.dollarsDisplay])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            if let mine = hiyve.yourShare, mine.state == .yourShare {
                PrimaryButton(title: Copy.text("hiyve.card.pay", ["amount": mine.amount.dollarsDisplay])) { model.paySampleShare() }
            }
        }
        .padding(20)
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.hiyCard).stroke(Theme.Surface.divider, lineWidth: 1))
    }

    static func label(_ state: SampleData.HiyveShare.State) -> String {
        switch state {
        case .paid: return Copy.text("hiyve.card.paid")
        case .joined: return Copy.text("hiyve.card.joined")
        case .yourShare: return Copy.text("hiyve.card.share")
        }
    }
}

struct ProgressBar: View {
    let fraction: Double
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.Surface.fill3)
                Capsule().fill(Theme.Action.primaryButtonBackground).frame(width: proxy.size.width * max(0, min(1, fraction)))
            }
        }
        .frame(height: 8)
    }
}

/// Plain notes are secondary (P1): one quiet line under the thread. Hiy and Ask are in the header.
struct Composer: View {
    let model: AppModel
    let conversation: Conversation
    @State private var text = ""

    var body: some View {
        HStack(spacing: 10) {
            TextField("", text: $text, prompt: Text(Copy.text("home.note.add")).foregroundStyle(Theme.Text.disabled))
                .textFieldStyle(.plain).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.primary)
                .onSubmit(sendNote)
            if canSend {
                Button(action: sendNote) {
                    Text(Copy.text("home.note.send")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                }.buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 16).frame(height: 40)
        .background(Theme.Surface.fill2, in: Capsule())
        .padding(.top, 8)
    }

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func sendNote() {
        model.sendNote(text)
        text = ""
    }
}
