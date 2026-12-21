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
        case .newHiyve: NewHiyveScreen(model: model)
        case .hiyveMember(let hiyveID, let asking): HiyveMemberPicker(model: model, hiyveID: hiyveID, asking: asking)
        case .shareBill(let hiyveID): ShareBillScreen(model: model, hiyveID: hiyveID)
        }
    }
}

/// What sits under any pushed screens: the conversation, or a new wallet's home.
struct HomeContent: View {
    let model: AppModel
    var showsExpandControl = true
    /// The dropdown opens on the list of chats; the expanded window has the list in its sidebar and opens the thread.
    var listFirst = false

    var body: some View {
        if !model.showsConversations { HomeReadyView(model: model) }
        else if listFirst && !model.threadOpen { PopoverHomeList(model: model) }
        else { ConversationView(model: model, showsExpandControl: showsExpandControl) }
    }
}

/// What the dropdown opens on (not anybody's chat): the balance, Hiy and Ask, and every chat with someone this wallet has
/// exchanged hiys with. Choosing one opens its thread; the thread's back button comes here.
struct PopoverHomeList: View {
    let model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 34, image: model.accountPicture)
                Text(model.displayName).font(Theme.font(Theme.Size.screenTitle, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).lineLimit(1)
                Spacer(minLength: 4)
                Button { model.setExpanded(true) } label: {
                    IconView(.expand, size: 20).foregroundStyle(Theme.Text.secondary).frame(width: 30, height: Theme.minimumTapTarget)
                }.buttonStyle(.plain).accessibilityLabel(Copy.text("home.window.expand"))
                Button { model.push(.settings) } label: {
                    IconView(.settings, size: 20).foregroundStyle(Theme.Text.secondary).frame(width: 30, height: Theme.minimumTapTarget)
                }.buttonStyle(.plain).accessibilityLabel(Copy.text("common.settings"))
            }
            .padding(.horizontal, 6).padding(.top, 8).padding(.bottom, 6)
            BalanceHeader(model: model, style: .compact).padding(.top, 2)
            if !model.isOnline { OfflineBanner() }
            if let version = model.updateReady { UpdateBanner(version: version) { model.installUpdate() } }
            HStack(spacing: 10) {
                homeButton(Copy.text("home.actions.hiy"), isPrimary: true) { model.choosePayee() }
                if model.asksEnabled { homeButton(Copy.text("home.actions.ask"), isPrimary: false) { model.choosePayee(asking: true) } }
            }.padding(.top, 12).padding(.horizontal, 4)
            Text(Copy.text("home.list.title")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.tertiary)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 10).padding(.top, 14).padding(.bottom, 4)
            ScrollView {
                VStack(spacing: 2) { ForEach(model.conversations) { conversation in ConversationRow(conversation: conversation, model: model) } }
                    .padding(.bottom, 8)
            }
        }
    }

    private func homeButton(_ title: String, isPrimary: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(Theme.font(Theme.Size.body + 2, Theme.Weight.button))
                .foregroundStyle(isPrimary ? Theme.Action.primaryButtonText : Theme.Text.primary)
                .frame(maxWidth: .infinity).frame(height: 40)
                .background(isPrimary ? Theme.Action.primaryButtonBackground : Theme.Surface.fill3, in: Capsule())
        }.buttonStyle(.plain)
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
                    // The balance is on screen in every view of the dropdown (P8): under the conversation's header and under the
                    // back bar of every pushed screen (`ConversationView`, `NavBar`). A new wallet's home shows it large instead.
                    if let route = model.path.last { RouteScreen(route: route, model: model).id(route) } else { HomeContent(model: model, listFirst: true) }
                }
                .environment(\.balanceCardModel, model)
            }
        }
        .onPreferenceChange(WantedContentHeightKey.self) { model.popoverWantsContentHeight($0) }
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
    @Namespace private var walletCardSpace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(model: AppModel) { self.model = model }

    public var body: some View {
        HStack(spacing: 0) {
            // Not clipped and drawn on top, so the wallet card can glide across the divider to the Your Hiy screen and back.
            ConversationsSidebar(model: model).frame(width: 400).background(Theme.Surface.glassSidebarTint).zIndex(1)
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
        .environment(\.walletCardNamespace, walletCardSpace)
        .animation(reduceMotion ? nil : .spring(response: 0.55, dampingFraction: 0.82), value: model.path.last == .wallet)
        // The window's title bar is transparent over the content, so lay out against the whole window, not under the bar.
        .ignoresSafeArea()
        .scrollIndicators(.hidden)
        .onAppear { model.refreshBalance() }
    }
}

struct ConversationsSidebar: View {
    let model: AppModel
    @Environment(\.walletCardNamespace) private var walletCard

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Spacer()
                toolbarButton(.search, label: Copy.text("home.toolbar.search")) { model.push(.info(Copy.text("home.toolbar.search"))) }
                toolbarButton(.plus, label: Copy.text("home.actions.hiy")) { model.choosePayee() }
                toolbarButton(.settings, label: Copy.text("common.settings")) { model.push(.settings) }
                AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 26, image: model.accountPicture)
            }
            .padding(.leading, 76).padding(.trailing, 16).padding(.top, 12)
            // The balance is the largest thing in the sidebar and never leaves it (P8).
            // While the wallet screen is open the card is over there; it glides back here when that screen closes.
            if model.path.last != .wallet {
                BalanceHeader(model: model, style: .full).padding(.horizontal, 18).padding(.top, 14).padding(.bottom, 14).walletCardGlide(walletCard)
            }
            Text(Copy.text("home.list.title")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.tertiary)
                .padding(.horizontal, 18).padding(.bottom, 6)
            if model.showsConversations {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(model.conversations) { conversation in ConversationRow(conversation: conversation, model: model) }
                        Button { model.push(.newHiyve) } label: {
                            HStack(spacing: 12) {
                                Circle().stroke(Theme.Text.disabled, lineWidth: 1).frame(width: 42, height: 42)
                                    .overlay(HexagonShape().stroke(Theme.Accent.honey, lineWidth: 1.5).frame(width: 15, height: 17))
                                VStack(alignment: .leading) {
                                    Text(Copy.text("home.actions.hiyve")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                                    Text(Copy.text("home.actions.hiyve.body")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary)
                                }
                                Spacer()
                            }.padding(.horizontal, 18).padding(.top, 18).contentShape(Rectangle())
                        }.buttonStyle(.plain)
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
                AvatarView(initial: conversation.id == "me" ? model.avatarInitial : String(conversation.title.prefix(1)), tintKey: conversation.tintKey, size: 42, isHiyve: conversation.kind == .hiyve, image: conversation.id == "me" ? model.accountPicture : model.picture(for: conversation.person?.address))
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(conversation.id == "me" ? model.displayName : conversation.title).font(Theme.font(Theme.Size.body + 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                        Spacer()
                        Text(Self.time(conversation)).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
                    }
                    Text(Self.preview(model.threads[conversation.id] ?? [], conversation: conversation, forBill: { model.billOfHiy(forTx: $0) })).font(Theme.font(Theme.Size.small + 1)).foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 12)
            .background(selected ? Theme.Surface.fill2 : .clear, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
            .padding(.horizontal, 12).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    /// The last money event, in the words the card uses: "You hiy'd Tobi $12.00", "Tobi hiy'd you $12.00", "$12.00 is waiting for Tobi".
    static func hiyPreview(_ card: HiyCard, forBill: (hiyve: String, title: String)? = nil) -> String {
        if let forBill { return AppModel.billHiyText(sent: card.direction == .sent, counterpart: card.counterpart, forBill: forBill) + " " + card.amount.dollarsDisplay }
        if card.direction == .sent {
            if case .waiting = card.status, card.heldForNonUser { return Copy.text("hiy.card.waitingTitle", ["amount": card.amount.dollarsDisplay, "name": card.counterpart]) }
            return Copy.text("hiy.card.sentTitle", ["name": card.counterpart]) + " " + card.amount.dollarsDisplay
        }
        return Copy.text("hiy.card.receivedTitle", ["name": card.counterpart]) + " " + card.amount.dollarsDisplay
    }

    static func time(_ conversation: Conversation) -> String {
        ["me": "9:14", "flat4b": "08:30", "sunday": "1d", "tobi": "Mon", "ama": "Sun"][conversation.id] ?? ""
    }

    static func preview(_ items: [ThreadItem], conversation: Conversation, forBill: (String?) -> (hiyve: String, title: String)? = { _ in nil }) -> String {
        if conversation.id == "sunday" { return Copy.text("home.list.preview.hiyve", ["settled": "$36", "total": "$120"]) }
        for item in items.reversed() {
            switch item {
            case .text(_, _, let text): return text
            case .voice(_, _, let seconds): return Copy.text("home.list.preview.voice", ["duration": String(format: "0:%02d", seconds)])
            case .hiy(let card): return hiyPreview(card, forBill: forBill(card.txHash))
            case .ask(let card):
                let amount = card.ask.amount.dollarsDisplay
                return card.ask.role == .asker ? Copy.text("ask.preview.mine", ["amount": amount]) : Copy.text("ask.preview.theirs", ["name": card.counterpart, "amount": amount])
            case .hiyve: continue
            case .bill(let card):
                return Copy.text("home.list.preview.hiyve", ["settled": card.bill.collected.dollarsDisplay, "total": card.bill.total.dollarsDisplay])
            case .day: continue
            }
        }
        return Copy.text("home.list.preview.empty")
    }
}

/// Leaving a chat in the popover: every conversation, and the screens the header does not reach.
struct ConversationListScreen: View {
    let model: AppModel
    @State private var menuOpen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .topTrailing) {
            VStack(spacing: 0) {
                NavBar(title: Copy.text("home.list.title"), trailing: AnyView(gear)) { model.pop() }
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        VStack(spacing: 2) { ForEach(model.conversations) { conversation in ConversationRow(conversation: conversation, model: model) } }
                        SampleDataNote()
                    }
                    .padding(.horizontal, 6).padding(.vertical, 8)
                }
            }
            if menuOpen {
                // A click anywhere else closes it. The menu is drawn here, in the panel, so opening it never takes the keyboard.
                Color.clear.contentShape(Rectangle()).onTapGesture { setMenu(false) }
                SettingsMenuCard(items: items) { action in setMenu(false); action() }
                    .padding(.top, 52).padding(.trailing, 16)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.85, anchor: .topTrailing).combined(with: .opacity))
            }
        }
    }

    private var gear: some View {
        Button { setMenu(!menuOpen) } label: {
            IconView(.settings, size: 20).foregroundStyle(menuOpen ? Theme.Accent.honey : Theme.Text.secondary)
                .frame(width: Theme.minimumTapTarget, height: Theme.minimumTapTarget)
                .rotationEffect(.degrees(menuOpen && !reduceMotion ? 60 : 0))
        }
        .buttonStyle(.plain).accessibilityLabel(Copy.text("common.settings"))
    }

    private func setMenu(_ open: Bool) {
        if reduceMotion { menuOpen = open } else { withAnimation(.spring(response: 0.32, dampingFraction: 0.72)) { menuOpen = open } }
    }

    private var items: [SettingsMenuCard.Item] {
        [
            .init(title: Copy.text("home.actions.hiy"), glyph: .wave) { model.choosePayee() },
            .init(title: Copy.text("home.menu.hiyve"), glyph: .hex) { model.push(.newHiyve) },
            .init(title: Copy.text("home.menu.wallet"), glyph: .card) { model.push(.wallet) },
            .init(title: Copy.text("common.settings"), glyph: .icon(.settings)) { model.push(.settings) },
        ]
    }
}

/// The gear's menu: a pane of the same glass as the panel, rows with a glyph in a small glass tile, and a honey rim of light
/// on the row the pointer is on. Nothing is filled with a flat colour, so what is behind the panel still shows through.
struct SettingsMenuCard: View {
    struct Item: Identifiable {
        enum Glyph { case wave, card, hex, icon(HiyIcon) }
        let id = UUID()
        let title: String
        let glyph: Glyph
        let action: () -> Void
    }

    let items: [Item]
    let choose: (@escaping () -> Void) -> Void
    @State private var hovered: UUID?
    private let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)

    var body: some View {
        VStack(spacing: 4) {
            ForEach(items) { item in
                Button { choose(item.action) } label: {
                    HStack(spacing: 12) {
                        glyph(item.glyph).frame(width: 30, height: 30)
                            .background(Theme.Surface.fill3, in: Circle())
                            .overlay(Circle().strokeBorder(hovered == item.id ? Theme.Accent.honey.opacity(0.9) : Theme.Surface.frameRim, lineWidth: 1))
                        Text(item.title).font(Theme.font(Theme.Size.body + 2, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                        Spacer(minLength: 18)
                    }
                    .padding(.horizontal, 10).frame(height: 46).frame(minWidth: 184)
                    .background(hovered == item.id ? Theme.Surface.fill2 : .clear, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .onHover { inside in hovered = inside ? item.id : (hovered == item.id ? nil : hovered) }
            }
        }
        .padding(8)
        .modifier(MenuGlass(shape: shape))
        .shadow(color: .black.opacity(0.22), radius: 22, y: 10)
        .fixedSize()
    }

    @ViewBuilder
    private func glyph(_ glyph: Item.Glyph) -> some View {
        switch glyph {
        case .wave: IconView(.waveHand, size: 15).foregroundStyle(Theme.Accent.honey)
        case .icon(let icon): IconView(icon, size: 15).foregroundStyle(Theme.Accent.honey)
        case .hex:
            HexagonShape().stroke(Theme.Accent.honey, lineWidth: 1.6).frame(width: 14, height: 16)
        case .card:
            RoundedRectangle(cornerRadius: 3, style: .continuous).strokeBorder(Theme.Accent.honey, lineWidth: 1.6).frame(width: 15, height: 11)
                .overlay(alignment: .top) { Rectangle().fill(Theme.Accent.honey).frame(height: 2.5).padding(.top, 2.5) }
        }
    }
}

/// The glass behind the menu: the system's Liquid Glass where there is one, the blurred material before it.
private struct MenuGlass: ViewModifier {
    let shape: RoundedRectangle

    func body(content: Content) -> some View {
        if #available(macOS 26.0, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            content.background(.ultraThinMaterial, in: shape).overlay(shape.strokeBorder(Theme.Surface.frameRim, lineWidth: 1))
        }
    }
}




/// "Hiy 0.1.5 is ready": an update is downloaded and waits for a restart (D-102).
struct UpdateBanner: View {
    let version: String
    let install: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Text(Copy.text("update.banner.title", ["version": version])).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
            Spacer(minLength: 4)
            Button(action: install) {
                Text(Copy.text("update.banner.restart")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Action.primaryButtonText)
                    .padding(.horizontal, 12).frame(height: 30).background(Theme.Action.primaryButtonBackground, in: Capsule())
            }.buttonStyle(.plain)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.groupedList).stroke(Theme.Surface.frameRim, lineWidth: 1))
        .padding(.top, 10).padding(.horizontal, 4)
    }
}
