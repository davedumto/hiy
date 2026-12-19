import HiyCore
import SwiftUI

/// The header of a channel: avatar, name, pin count and the expand / collapse control (frames D7, E1).
struct ChannelHeader: View {
    let channel: Channel
    let model: AppModel
    var showsExpandControl = true

    var body: some View {
        HStack(spacing: 14) {
            if !model.isExpanded {
                Button { model.push(.channels) } label: {
                    Text("‹").font(Theme.font(30)).foregroundStyle(Theme.Text.secondary)
                        .frame(width: 28, height: Theme.minimumTapTarget)
                }
                .buttonStyle(.plain).accessibilityLabel("All channels")
            }
            AvatarView(initial: channel.id == "me" ? model.avatarInitial : String(channel.title.prefix(1)), tintKey: channel.tintKey, size: 42,
                       isGroup: channel.kind == .group, image: channel.id == "me" ? model.accountPicture : nil)
            VStack(alignment: .leading, spacing: 1) {
                Text(channel.id == "me" ? model.displayName : channel.title)
                    .font(Theme.font(Theme.Size.screenTitle, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).lineLimit(1)
                Text(channel.subtitle).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).lineLimit(1)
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
            .accessibilityLabel("2 pinned")
            if showsExpandControl {
                Button { model.setExpanded(!model.isExpanded) } label: {
                    IconView(model.isExpanded ? .collapse : .expand, size: 20).foregroundStyle(Theme.Text.secondary)
                        .frame(width: 36, height: Theme.minimumTapTarget)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(model.isExpanded ? "Collapse to the menu bar" : "Expand to a window")
            }
        }
        .padding(.horizontal, 6).padding(.top, 8).padding(.bottom, 6)
    }
}

/// One channel: header, the thread, the composer (frames D7, E1, D7b, J6).
struct ChannelView: View {
    let model: AppModel
    var showsExpandControl = true
    @State private var metrics = ThreadMetrics()

    var body: some View {
        let channel = model.selectedChannel
        VStack(spacing: 0) {
            ChannelHeader(channel: channel, model: model, showsExpandControl: showsExpandControl)
            if !model.isOnline { OfflineBanner() }
            if model.sampleDataOn { SampleDataNote(text: SampleData.notice).padding(.top, 6).padding(.bottom, 4) }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 14) {
                        if channel.id == "sunday" { SplitCardView(model: model) }
                        ForEach(model.selectedThread) { item in
                            ThreadItemView(item: item, model: model, partner: channel.person?.name ?? channel.title).id(item.id)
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
            if model.failedPaymentCount(in: channel.id) > 0 {
                HStack(spacing: 8) {
                    Text("\(model.failedPaymentCount(in: channel.id)) hiy didn't send").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                    Button { model.retryFailedPayment() } label: {
                        HStack(spacing: 4) { Text("Retry"); IconView(.retry, size: 14) }.font(Theme.font(Theme.Size.body, Theme.Weight.button))
                            .foregroundStyle(Theme.Text.primary)
                    }.buttonStyle(.plain)
                }.padding(.vertical, 6)
            }
            Composer(model: model, channel: channel)
        }
        .reportsHeight(as: \.total)
        .onPreferenceChange(ThreadMetricsKey.self) { metrics = $0 }
        .preference(key: WantedContentHeightKey.self, value: metrics.wantedHeight)
    }
}

struct OfflineBanner: View {
    var body: some View {
        Text("You're offline. Payments send when you're back.")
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
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedChannel.tintKey, size: 34) } else { Spacer(minLength: 40) }
                Text(text).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .background(fromThem ? Theme.Surface.bubbleTheirs : Theme.Surface.bubbleMine, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble))
                if fromThem { Spacer(minLength: 40) } else { AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 34, image: model.accountPicture) }
            }
        case .voice(_, let fromThem, let seconds):
            HStack(spacing: 8) {
                if fromThem { AvatarView(initial: String(partner.prefix(1)), tintKey: model.selectedChannel.tintKey, size: 34) }
                VoiceNoteBubble(seconds: seconds)
                Spacer(minLength: 40)
            }
        case .payment(let card):
            PaymentCardView(card: card, model: model)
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
        .accessibilityLabel("Voice note, \(seconds) seconds (sample)")
    }
}

/// "You hiy'd Tobi $12.00 Taxi from the airport" and its states: sending, sent, didn't send, incoming, accepted, declined.
struct PaymentCardView: View {
    let card: PaymentCard
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(card.direction == .sent ? "You hiy'd \(card.counterpart)" : "\(card.counterpart) hiy'd you")
                .font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            AmountText(text: card.amount.dollarsDisplay, size: 34)
            Text(card.reason).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
            footer.padding(.top, 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(20)
        .background(card.direction == .sent ? Theme.Surface.bubbleMine : Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.paymentCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.paymentCard).stroke(Theme.Surface.divider, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var footer: some View {
        switch card.status {
        case .sending:
            HStack(spacing: 8) { ProgressView().controlSize(.small).colorScheme(.dark); Text("Sending").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary) }
        case .sent:
            Text(card.isSample ? "Sent (sample)" : "Sent").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .failed:
            HStack {
                Circle().fill(Theme.Action.error).frame(width: 20, height: 20)
                    .overlay(Text("!").font(Theme.font(12, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary))
                Text("Didn't send").font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Button { model.retryFailedPayment() } label: {
                    HStack(spacing: 6) { Text("Retry"); IconView(.retry, size: 15) }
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
            Text(card.isSample ? "Accepted (sample)" : "Accepted").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .declined:
            Text(card.direction == .sent ? "Declined. \(card.amount.dollarsDisplay) is back with you" : "Declined")
                .font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .waiting(let expiresAt):
            // The countdown follows the clock without the model having to tick.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text("Waiting for \(card.counterpart). Refunds in \(Countdown.refundsIn(expiresAt, now: context.date))")
                    .font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            }
        case .refunding:
            Text("Not claimed. Refunding \(card.amount.dollarsDisplay)").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .notClaimed:
            Text("Not claimed. \(card.amount.dollarsDisplay) is back with you").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        case .expired:
            Text("Not accepted in time. \(card.counterpart) got it back").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
        }
    }

    private var incomingButtons: some View {
        HStack(spacing: 10) {
            PrimaryButton(title: "Accept") { model.acceptIncoming(id: card.id) }
            SecondaryButton(title: "Decline") { model.declineIncoming(id: card.id) }
        }
    }
}

/// Frame F4. Sample data: paying the share settles the sample bill and moves no money.
struct SplitCardView: View {
    let model: AppModel

    var body: some View {
        let split = model.split
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(split.title).font(Theme.font(Theme.Size.screenTitle - 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Text(split.total.dollarsDisplay).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
            }
            ForEach(split.shares) { share in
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
            ProgressBar(fraction: split.progress)
            Text("\(split.settled.dollarsDisplay) of \(split.total.dollarsDisplay) settled").font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            if let mine = split.yourShare, mine.state == .yourShare {
                PrimaryButton(title: "Pay my \(mine.amount.dollarsDisplay)") { model.paySampleShare() }
            }
        }
        .padding(20)
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.paymentCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.paymentCard).stroke(Theme.Surface.divider, lineWidth: 1))
    }

    static func label(_ state: SampleData.SplitShare.State) -> String {
        switch state {
        case .paid: return "Paid ✓"
        case .joined: return "Joined"
        case .yourShare: return "Your share"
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
    let channel: Channel
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("", text: $text, prompt: Text(channel.id == "me" ? "Note to self..." : "Note to \(channel.title)...").foregroundStyle(Theme.Text.disabled), axis: .vertical)
                .textFieldStyle(.plain).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.primary)
                .lineLimit(1...3).onSubmit(sendNote)
            HStack(spacing: 18) {
                IconView(.voiceNote, size: 22).foregroundStyle(Theme.Text.primary).accessibilityHidden(true)
                IconView(.record, size: 22).foregroundStyle(Theme.Text.primary).accessibilityHidden(true)
                Menu {
                    Button("Send money") { startPayment() }
                    Button("Receive") { model.push(.receive) }
                    Button("Wallet") { model.push(.wallet) }
                } label: {
                    IconView(.plus, size: 22).foregroundStyle(Theme.Text.primary).frame(width: 30, height: 30)
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel("Add: send money, receive, wallet")
                Spacer()
                Button(action: sendNote) {
                    HStack(spacing: 6) { Text("Send"); Text("↵") }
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

    private func startPayment() {
        if let person = channel.person { model.beginPayment(to: person) } else { model.push(.choosePayee) }
    }
}
