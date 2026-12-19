import HiyCore
import SwiftUI

/// The header of a conversation: avatar, name, pin count and the expand / collapse control (frames D7, E1).
struct ConversationHeader: View {
    let conversation: Conversation
    let model: AppModel
    var showsExpandControl = true

    var body: some View {
        HStack(spacing: 14) {
            if !model.isExpanded {
                Button { model.push(.conversations) } label: {
                    Text("‹").font(Theme.font(30)).foregroundStyle(Theme.Text.secondary)
                        .frame(width: 28, height: Theme.minimumTapTarget)
                }
                .buttonStyle(.plain).accessibilityLabel(Copy.text("home.list.all"))
            }
            AvatarView(initial: conversation.id == "me" ? model.avatarInitial : String(conversation.title.prefix(1)), tintKey: conversation.tintKey, size: 42,
                       isHiyve: conversation.kind == .hiyve, image: conversation.id == "me" ? model.accountPicture : nil)
            VStack(alignment: .leading, spacing: 1) {
                Text(conversation.id == "me" ? model.displayName : conversation.title)
                    .font(Theme.font(Theme.Size.screenTitle, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).lineLimit(1)
                Text(conversation.subtitle).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).lineLimit(1)
            }
            .layoutPriority(1)
            Spacer(minLength: 4)
            HStack(spacing: 5) {
                IconView(.pin, size: 13)
                Text("2").font(Theme.font(Theme.Size.body))
            }
            .foregroundStyle(Theme.Text.secondary).fixedSize()
            .padding(.horizontal, 11).padding(.vertical, 7)
            .background(Theme.Surface.fill3, in: Capsule())
            .accessibilityLabel(Copy.text("home.thread.pinned", ["count": "2"]))
            if showsExpandControl {
                Button { model.setExpanded(!model.isExpanded) } label: {
                    IconView(model.isExpanded ? .collapse : .expand, size: 20).foregroundStyle(Theme.Text.secondary)
                        .frame(width: 36, height: Theme.minimumTapTarget)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Copy.text(model.isExpanded ? "home.window.collapse" : "home.window.expand"))
            }
        }
        .padding(.horizontal, 6).padding(.top, 8).padding(.bottom, 6)
    }
}

/// One conversation: header, the thread, the composer (frames D7, E1, D7b, J6).
struct ConversationView: View {
    let model: AppModel
    var showsExpandControl = true
    @State private var metrics = ThreadMetrics()

    var body: some View {
        let conversation = model.selectedConversation
        VStack(spacing: 0) {
            ConversationHeader(conversation: conversation, model: model, showsExpandControl: showsExpandControl)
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
            if model.failedHiyCount(in: conversation.id) > 0 {
                HStack(spacing: 8) {
                    Text(Copy.text("hiy.send.failedCount", ["count": "\(model.failedHiyCount(in: conversation.id))"])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                    Button { model.retryFailedHiy() } label: {
                        HStack(spacing: 4) { Text(Copy.text("common.retry")); IconView(.retry, size: 14) }.font(Theme.font(Theme.Size.body, Theme.Weight.button))
                            .foregroundStyle(Theme.Text.primary)
                    }.buttonStyle(.plain)
                }.padding(.vertical, 6)
            }
            Composer(model: model, conversation: conversation)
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
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedConversation.tintKey, size: 34) } else { Spacer(minLength: 40) }
                Text(text).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .background(fromThem ? Theme.Surface.bubbleTheirs : Theme.Surface.bubbleMine, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble))
                if fromThem { Spacer(minLength: 40) } else { AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 34, image: model.accountPicture) }
            }
        case .voice(_, let fromThem, let seconds):
            HStack(spacing: 8) {
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedConversation.tintKey, size: 34) }
                VoiceNoteBubble(seconds: seconds)
                Spacer(minLength: 40)
            }
        case .hiy(let card):
            HiyCardView(card: card, model: model)
        }
    }
}

struct VoiceNoteBubble: View {
    let seconds: Int
    var body: some View {
        HStack(spacing: 12) {
            Circle().fill(Theme.Action.primaryButtonBackground).frame(width: 34, height: 34)
                .overlay(IconView(.play, size: 14).foregroundStyle(Theme.Action.primaryButtonText))
            HStack(spacing: 3) {
                ForEach([6, 12, 8, 14, 9, 12, 7, 11, 8], id: \.self) { h in
                    Capsule().fill(Theme.Text.secondary).frame(width: 2, height: CGFloat(h))
                }
            }
            Text("0:\(seconds < 10 ? "0" : "")\(seconds)").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.Surface.bubbleTheirs, in: Capsule())
        .accessibilityLabel(Copy.text("home.thread.voice.label", ["count": "\(seconds)"]))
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
            footer.padding(.top, 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(20)
        .background(card.direction == .sent ? Theme.Surface.bubbleMine : Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.hiyCard).stroke(Theme.Surface.divider, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /// The sentence under the amount. A hiy held for someone not on Hiy says it is waiting until they accept (P9).
    private var deck: String {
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
            HStack(spacing: 8) { ProgressView().controlSize(.small).colorScheme(.dark); Text(Copy.text("common.sending")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary) }
        case .sent:
            Text(Copy.text("hiy.card.sent") + (card.isSample ? Copy.text("common.sample.suffix") : "")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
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
            HStack(spacing: 8) { ProgressView().controlSize(.small).colorScheme(.dark); Text(text).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary) }
        case .accepted:
            Text(Copy.text("hiy.card.accepted") + (card.isSample ? Copy.text("common.sample.suffix") : "")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .received:
            Text(Copy.text("hiy.card.received")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .declined:
            Text(card.direction == .sent ? Copy.text("hiy.card.declinedMine", ["amount": card.amount.dollarsDisplay]) : Copy.text("hiy.card.declined"))
                .font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .waiting(let expiresAt):
            // The countdown follows the clock without the model having to tick.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(card.heldForNonUser
                     ? Copy.text("claim.card.pending", ["name": card.counterpart])
                     : Copy.text("hiy.card.waiting", ["name": card.counterpart, "countdown": Countdown.refundsIn(expiresAt, now: context.date)]))
                    .font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            }
        case .refunding:
            Text(Copy.text("hiy.card.refunding", ["amount": card.amount.dollarsDisplay])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .notClaimed:
            Text(card.heldForNonUser
                     ? Copy.text("claim.card.refunded", ["name": card.counterpart, "amount": card.amount.dollarsDisplay])
                     : Copy.text("hiy.card.notAccepted", ["name": card.counterpart, "amount": card.amount.dollarsDisplay])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .expired:
            Text(Copy.text("hiy.card.expired", ["name": card.counterpart])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        }
    }

    private var incomingButtons: some View {
        HStack(spacing: 10) {
            PrimaryButton(title: Copy.text("common.accept")) { model.acceptIncoming(id: card.id) }
            SecondaryButton(title: Copy.text("common.decline")) { model.declineIncoming(id: card.id) }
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

struct Composer: View {
    let model: AppModel
    let conversation: Conversation
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("", text: $text, prompt: Text(conversation.id == "me" ? Copy.text("home.note.self") : Copy.text("home.note.other", ["title": conversation.title])).foregroundStyle(Theme.Text.disabled), axis: .vertical)
                .textFieldStyle(.plain).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                .lineLimit(1...3).onSubmit(sendNote)
            HStack(spacing: 18) {
                IconView(.voiceNote, size: 22).foregroundStyle(Theme.Text.primary).accessibilityHidden(true)
                IconView(.record, size: 22).foregroundStyle(Theme.Text.primary).accessibilityHidden(true)
                Menu {
                    Button(Copy.text("home.actions.hiy")) { startHiy() }
                    Button(Copy.text("common.receive")) { model.push(.receive) }
                    Button(Copy.text("common.balance")) { model.push(.wallet) }
                } label: {
                    IconView(.plus, size: 22).foregroundStyle(Theme.Text.primary).frame(width: 30, height: 30)
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel(Copy.text("home.add.label"))
                Spacer()
                Button(action: sendNote) {
                    HStack(spacing: 6) { Text(Copy.text("home.note.send")); Text("↵") }
                        .font(Theme.font(Theme.Size.body + 3, Theme.Weight.button))
                        .foregroundStyle(canSend ? Theme.Action.primaryButtonText : Theme.Text.disabled)
                        .padding(.horizontal, 22).padding(.vertical, 12)
                        .background(canSend ? Theme.Action.primaryButtonBackground : Theme.Surface.fill3, in: Capsule())
                }
                .buttonStyle(.plain).disabled(!canSend)
            }
        }
        .padding(18)
        .background(Theme.Surface.fill3, in: RoundedRectangle(cornerRadius: Theme.Radius.composer))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.composer).stroke(Theme.Surface.frameRim, lineWidth: 1))
        .padding(.top, 8)
    }

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func sendNote() {
        model.sendNote(text)
        text = ""
    }

    private func startHiy() {
        if let person = conversation.person { model.beginHiy(to: person) } else { model.push(.choosePayee) }
    }
}
