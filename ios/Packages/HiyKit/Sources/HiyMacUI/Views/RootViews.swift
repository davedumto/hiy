import HiyCore
import HiyOnboarding
import SwiftUI

/// The screen a route shows, shared by the popover and the expanded window.
struct RouteScreen: View {
    let route: Route
    let model: AppModel

    var body: some View {
        switch route {
        case .choosePayee: ChoosePayeeView(model: model)
        case .send: SendScreen(model: model)
        case .wallet: WalletScreen(model: model)
        case .receive: ReceiveScreen(model: model)
        case .settings: SettingsScreen(model: model)
        case .conversations: ConversationListScreen(model: model)
        case .info(let title): InfoScreen(model: model, title: title)
        }
    }
}

/// What sits under any pushed screens: the conversation, or a new wallet's home.
struct HomeContent: View {
    let model: AppModel
    var showsExpandControl = true

    var body: some View {
        if model.showsConversations { ConversationView(model: model, showsExpandControl: showsExpandControl) } else { HomeReadyView(model: model) }
    }
}

/// The popover, 424 wide and 194 to 652 tall (D-044): onboarding until the wallet is ready, then the home and whatever
/// is pushed on it. The conversation and the new wallet's home ask for the height they need; every other screen takes 652.
public struct PopoverRootView: View {
    /// The largest the popover gets.
    public static let size = CGSize(width: PopoverMetrics.width, height: PopoverMetrics.maxHeight)
    let model: AppModel

    public init(model: AppModel) { self.model = model }

    public var body: some View {
        ZStack {
            if model.machine.state.descriptor == nil || model.showingWalletReady {
                OnboardingFlowView(model: model)
            } else if let change = model.addressChange {
                AddressChangeView(model: model, change: change)
            } else if model.showsTagStep {
                TagStepView(model: model)
            } else {
                VStack(spacing: 8) {
                    // The balance is on screen in every view of the dropdown (P8): here above the conversation, and under the back bar of
                    // every pushed screen (see `NavBar`). A new wallet's home shows it large instead.
                    if model.popoverShowsBalanceCard { BalanceHeader(model: model, style: .compact).padding(.top, 4) }
                    if let route = model.path.last { RouteScreen(route: route, model: model).id(route) } else { HomeContent(model: model) }
                }
                .environment(\.balanceCardModel, model)
            }
        }
        .onPreferenceChange(WantedContentHeightKey.self) { model.popoverWantsContentHeight($0) }
        .onChange(of: model.popoverShowsBalanceCard) { _, _ in model.updatePopoverHeight() }
        // Margins around every screen, so nothing sits against the popover's edge. The background stays full-bleed.
        .padding(.horizontal, 12).padding(.top, PopoverMetrics.topMargin).padding(.bottom, PopoverMetrics.bottomMargin)
        .background(PopoverBackground())
        .frame(width: Self.size.width, height: model.popoverHeight, alignment: .top)
        .ignoresSafeArea()
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.popover, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.popover, style: .continuous).strokeBorder(Theme.Surface.frameRim, lineWidth: 1))
        // While the panel is resizing, the screen keeps its layout at the new height and is cropped, not squeezed.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        // With a mouse attached macOS draws a permanent scroll bar over the messages and the avatars. Scrolling still works.
        .scrollIndicators(.hidden)
        .task(id: model.machine.state) { await observeOnboarding() }
        .onAppear { model.refreshBalance() }
    }

    @State private var lastState: OnboardingState = .launching

    private func observeOnboarding() async {
        let new = model.machine.state
        let old = lastState
        lastState = new
        await model.onboardingStateChanged(from: old, to: new)
    }
}

/// The expanded window, 860 x 752: the sidebar of conversations and the same detail the popover shows.
public struct ExpandedRootView: View {
    public static let size = CGSize(width: 860, height: 752)
    let model: AppModel

    public init(model: AppModel) { self.model = model }

    public var body: some View {
        HStack(spacing: 0) {
            ConversationsSidebar(model: model).frame(width: 400).clipped().background(Theme.Surface.glassSidebarTint)
            Theme.Surface.divider.frame(width: 1)
            ZStack {
                Theme.Surface.glassTint
                Group {
                    if let change = model.addressChange { AddressChangeView(model: model, change: change) }
                    else if model.showsTagStep { TagStepView(model: model) }
                    else if let route = model.path.last { RouteScreen(route: route, model: model).id(route) } else { HomeContent(model: model) }
                }
                .padding(.horizontal, 18).padding(.top, 28).padding(.bottom, 20)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        // The window's title bar is transparent over the content, so lay out against the whole window, not under the bar.
        .ignoresSafeArea()
        .scrollIndicators(.hidden)
        .onAppear { model.refreshBalance() }
    }
}

struct ConversationsSidebar: View {
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Spacer()
                toolbarButton(.search, label: Copy.text("home.toolbar.search")) { model.push(.info(Copy.text("home.toolbar.search"))) }
                toolbarButton(.plus, label: Copy.text("home.actions.hiy")) { model.push(.choosePayee) }
                toolbarButton(.settings, label: Copy.text("common.settings")) { model.push(.settings) }
                AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 26, image: model.accountPicture)
            }
            .padding(.leading, 76).padding(.trailing, 16).padding(.top, 12)
            // The balance is the largest thing in the sidebar and never leaves it (P8).
            BalanceHeader(model: model, style: .full).padding(.horizontal, 18).padding(.top, 14).padding(.bottom, 14)
            Text(Copy.text("home.list.title")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.tertiary)
                .padding(.horizontal, 18).padding(.bottom, 6)
            if model.showsConversations {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(model.conversations) { conversation in ConversationRow(conversation: conversation, model: model) }
                        HStack(spacing: 12) {
                            Circle().stroke(Theme.Text.disabled, lineWidth: 1).frame(width: 42, height: 42)
                                .overlay(IconView(.link, size: 16).foregroundStyle(Theme.Text.secondary))
                            VStack(alignment: .leading) {
                                Text(Copy.text("home.actions.hiyve")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                                Text(Copy.text("home.actions.hiyve.body")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary)
                            }
                            Spacer()
                        }.padding(.horizontal, 18).padding(.top, 18)
                    }
                }
                if model.sampleDataOn { SampleDataNote().padding(20) }
            } else {
                Text(Copy.text("home.list.empty")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).padding(14)
                #if DEBUG
                Button(Copy.text("debug.home.sample")) { model.sampleDataOn = true }
                    .buttonStyle(.plain).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.primary).padding(.horizontal, 14)
                #endif
                Spacer()
            }
        }
    }

    private func toolbarButton(_ icon: HiyIcon, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { IconView(icon, size: 17).foregroundStyle(Theme.Text.secondary).frame(width: 24, height: 24) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }
}

struct ConversationRow: View {
    let conversation: Conversation
    let model: AppModel

    var body: some View {
        let selected = model.selectedConversationID == conversation.id
        Button { model.select(conversation) } label: {
            HStack(alignment: .top, spacing: 12) {
                AvatarView(initial: conversation.id == "me" ? model.avatarInitial : String(conversation.title.prefix(1)), tintKey: conversation.tintKey, size: 42, isHiyve: conversation.kind == .hiyve, image: conversation.id == "me" ? model.accountPicture : nil)
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(conversation.id == "me" ? model.displayName : conversation.title).font(Theme.font(Theme.Size.body + 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                        Spacer()
                        Text(Self.time(conversation)).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
                    }
                    Text(Self.preview(model.threads[conversation.id] ?? [], conversation: conversation)).font(Theme.font(Theme.Size.small + 1)).foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 12)
            .background(selected ? Theme.Surface.fill2 : .clear, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
            .padding(.horizontal, 12).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    /// The last money event, in the words the card uses: "You hiy'd Tobi $12.00", "Tobi hiy'd you $12.00", "$12.00 is waiting for Tobi".
    static func hiyPreview(_ card: HiyCard) -> String {
        if card.direction == .sent {
            if case .waiting = card.status, card.heldForNonUser { return Copy.text("hiy.card.waitingTitle", ["amount": card.amount.dollarsDisplay, "name": card.counterpart]) }
            return Copy.text("hiy.card.sentTitle", ["name": card.counterpart]) + " " + card.amount.dollarsDisplay
        }
        return Copy.text("hiy.card.receivedTitle", ["name": card.counterpart]) + " " + card.amount.dollarsDisplay
    }

    static func time(_ conversation: Conversation) -> String {
        ["me": "9:14", "flat4b": "08:30", "sunday": "1d", "tobi": "Mon", "ama": "Sun"][conversation.id] ?? ""
    }

    static func preview(_ items: [ThreadItem], conversation: Conversation) -> String {
        if conversation.id == "sunday" { return Copy.text("home.list.preview.hiyve", ["settled": "$36", "total": "$120"]) }
        for item in items.reversed() {
            switch item {
            case .text(_, _, let text): return text
            case .voice(_, _, let seconds): return Copy.text("home.list.preview.voice", ["duration": String(format: "0:%02d", seconds)])
            case .hiy(let card): return hiyPreview(card)
            case .ask(let card):
                let amount = card.ask.amount.dollarsDisplay
                return card.ask.role == .asker ? Copy.text("ask.preview.mine", ["amount": amount]) : Copy.text("ask.preview.theirs", ["name": card.counterpart, "amount": amount])
            case .day: continue
            }
        }
        return Copy.text("home.list.preview.empty")
    }
}

/// Leaving a chat in the popover: every conversation, and the screens the header does not reach.
struct ConversationListScreen: View {
    let model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("home.list.title")) { model.pop() }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(spacing: 2) { ForEach(model.conversations) { conversation in ConversationRow(conversation: conversation, model: model) } }
                    GroupedList {
                        row(Copy.text("home.actions.hiy")) { model.push(.choosePayee) }
                        RowDivider()
                        row(Copy.text("common.balance")) { model.push(.wallet) }
                        RowDivider()
                        row(Copy.text("common.settings")) { model.push(.settings) }
                    }
                    SampleDataNote()
                }
                .padding(.horizontal, 6).padding(.vertical, 8)
            }
        }
    }

    private func row(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("›").font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.secondary)
            }
            .padding(.horizontal, 18).frame(height: 54).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
