import HiyCore
import SwiftUI

/// B6: a new wallet's home. The balance, large, with Add money and Cash out.
struct HomeReadyView: View {
    let model: AppModel

    var body: some View { content.reportsNaturalHeight() }

    private var content: some View {
        VStack(spacing: 10) {
            HStack {
                Spacer()
                Button { model.push(.settings) } label: {
                    IconView(.settings, size: 20).foregroundStyle(Theme.Text.secondary).frame(width: Theme.minimumTapTarget, height: Theme.minimumTapTarget)
                }.buttonStyle(.plain).accessibilityLabel(Copy.text("common.settings"))
            }.padding(.horizontal, 12)
            Spacer()
            BalanceHeader(model: model, style: .full).padding(.horizontal, 22)
            Text(Copy.text("home.new.body")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).padding(.top, 8)
            #if DEBUG
            Button(Copy.text("debug.home.sample")) { model.sampleDataOn = true }
                .buttonStyle(.plain).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).frame(minHeight: Theme.minimumTapTarget)
            #endif
            Spacer()
            Spacer()
        }
    }
}

struct AddressPill: View {
    let model: AppModel
    @State private var copied = false

    var body: some View {
        Button {
            model.copyAddress()
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
        } label: {
            HStack(spacing: 8) {
                Text(copied ? Copy.text("common.copied") : model.address.map(AddressText.short) ?? "—")
                    .font(.system(size: Theme.Size.body + 1, design: .monospaced)).foregroundStyle(Theme.Text.secondary)
                IconView(.copy, size: 14).foregroundStyle(Theme.Text.secondary)
            }
            .padding(.horizontal, 16).frame(height: 44).background(Theme.Surface.fill3, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Copy.text("home.address.label"))
        .accessibilityHint(Copy.text("home.address.hint"))
    }
}

/// G1: balance (real), Add money and Cash out (sample), history (real sends first, then sample).
struct WalletScreen: View {
    let model: AppModel
    @Environment(\.walletCardNamespace) private var walletCard

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("balance.screen.title")) { model.pop() }
            // One wallet card, pinned: in the window it glides here from the sidebar and back; only the history scrolls under it.
            BalanceHeader(model: model, style: .full).padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 6).walletCardGlide(walletCard)
            ScrollView {
                VStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(Dictionary(grouping: model.walletHistory, by: \.day).keys.sorted { $0 == Copy.text("common.today") ? true : $1 != Copy.text("common.today") && $0 < $1 }), id: \.self) { day in
                            SectionLabel(day)
                            GroupedList {
                                let entries = model.walletHistory.filter { $0.day == day }
                                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                                    if index > 0 { RowDivider() }
                                    HStack(spacing: 12) {
                                        if let tint = entry.tintKey { AvatarView(initial: String(entry.title.split(separator: " ").last?.prefix(1) ?? "?"), tintKey: tint, size: 34, isHiyve: true) }
                                        VStack(alignment: .leading) {
                                            Text(entry.title).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                                            Text(entry.detail).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                                        }
                                        Spacer()
                                        Text(entry.amountText).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                                    }.padding(.horizontal, 16).padding(.vertical, 10)
                                }
                            }
                        }
                    }
                    SampleDataNote(text: Copy.text("balance.history.sampleNote"))
                }.padding(.horizontal, 16).padding(.bottom, 16)
            }
        }
        .task { model.refreshBalance() }
    }
}

/// Receive: the full address and a copy button. Real.
struct ReceiveScreen: View {
    let model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("receive.outside.title")) { model.pop() }
            VStack(spacing: 16) {
                Spacer()
                // The warning comes first, above the address, so nobody copies it before reading it.
                Text(Copy.text("receive.outside.warning")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Accent.honey)
                    .multilineTextAlignment(.center).padding(12)
                    .background(Theme.Surface.fill3, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
                Text(Copy.text("receive.outside.address")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary)
                Text(model.address?.string ?? "")
                    .font(.system(size: Theme.Size.body + 1, design: .monospaced)).foregroundStyle(Theme.Text.primary)
                    .multilineTextAlignment(.center).textSelection(.enabled).padding(16)
                    .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
                AddressPill(model: model)
                TestMoneyRow(model: model)
                Text(Copy.text("receive.outside.note")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.tertiary)
                    .multilineTextAlignment(.center).padding(.horizontal, 24)
                Spacer()
                Spacer()
            }.padding(.horizontal, 16)
        }
    }
}

/// "Add money" on the test network: the faucet gives a new Hiy test USDC once (D-064).
struct TestMoneyRow: View {
    let model: AppModel

    var body: some View {
        VStack(spacing: 6) {
            switch model.testMoney {
            case .notAsked, .unavailable:
                SecondaryButton(title: Copy.text("receive.outside.faucet")) { model.requestTestMoney() }
                if model.testMoney == .unavailable {
                    Text(Copy.text("receive.outside.faucet.unavailable")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary)
                }
            case .asking:
                Text(Copy.text("receive.outside.faucet.asking")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            case .received(let amount):
                Text(Copy.text("receive.outside.faucet.received", ["amount": amount.dollarsDisplay])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            }
        }
    }
}

/// I1.
struct SettingsScreen: View {
    let model: AppModel
    @State private var sample = false

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("common.settings")) { model.pop() }
            ScrollView {
                VStack(spacing: 14) {
                    GroupedList {
                        HStack(spacing: 12) {
                            AvatarView(initial: model.avatarInitial, tintKey: "Me / Kemi", size: 44, image: model.accountPicture)
                            VStack(alignment: .leading) {
                                Text(model.displayName).font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.primary)
                                Text(Copy.text("settings.profile.caption")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                            }
                            Spacer()
                        }.padding(16)
                    }
                    GroupedList {
                        VStack(alignment: .leading, spacing: 6) {
                            Toggle(Copy.text("settings.picture.share"), isOn: Binding(get: { model.sharingPicture }, set: { model.setSharingPicture($0) }))
                                .font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.primary)
                            Text(model.pictureProblem ?? Copy.text("settings.picture.caption")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                        }.padding(16)
                    }
                    GroupedList {
                        settingRow(Copy.text("settings.list.notifications")) { model.push(.info(Copy.text("settings.list.notifications"))) }
                        RowDivider()
                        settingRow(Copy.text("settings.list.permissions")) { model.push(.info(Copy.text("settings.list.permissions"))) }
                        RowDivider()
                        settingRow(Copy.text("settings.list.recovery")) { model.push(.info(Copy.text("settings.list.recovery"))) }
                        RowDivider()
                        settingRow(Copy.text("balance.screen.title")) { model.push(.wallet) }
                    }
                    #if DEBUG
                    GroupedList {
                        Toggle(isOn: $sample) { Text(Copy.text("debug.settings.sample")).font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.primary) }
                            .toggleStyle(.switch).padding(16)
                            .onChange(of: sample) { _, new in model.sampleDataOn = new }
                    }
                    #endif
                    if model.canCheckForUpdates {
                        GroupedList {
                            settingRow(model.updateReady.map { Copy.text("settings.list.updateReady", ["version": $0]) } ?? Copy.text("settings.list.checkUpdates")) {
                                if model.updateReady != nil { model.installUpdate() } else { model.onCheckForUpdates?() }
                            }
                        }
                    }
                    GroupedList {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(Copy.text("settings.about.title")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.secondary)
                            Text(model.passkeyKind == .secureEnclave
                                 ? Copy.text("settings.about.enclave")
                                 : Copy.text("settings.about.software"))
                                .font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary)
                            if let version = model.appVersion {
                                Text(Copy.text("settings.about.version", ["version": version])).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(16)
                    }
                    GroupedList {
                        Button { model.push(.info(Copy.text("settings.list.signOut"))) } label: {
                            Text(Copy.text("settings.list.signOut")).font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Action.destructiveText)
                                .frame(maxWidth: .infinity, alignment: .leading).padding(16).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }.padding(.horizontal, 16).padding(.bottom, 16)
            }
        }
        .onAppear { sample = model.sampleDataOn }
    }

    private func settingRow(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title).font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("›").font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.secondary)
            }.padding(.horizontal, 16).frame(height: 56).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

/// A screen of the design with no backend behind it yet. It says so.
struct InfoScreen: View {
    let model: AppModel
    let title: String

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: title) { model.pop() }
            VStack(spacing: 12) {
                Spacer()
                PlaceholderTile(word: Copy.text("settings.placeholder.tile"))
                if title == Copy.text("balance.actions.cashOut") { Pill { Text(Copy.text("balance.header.testMode")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Accent.honey) } }
                Text(title).font(Theme.font(Theme.Size.onboardingHeadline, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                Text(Self.message(for: title)).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).multilineTextAlignment(.center)
                    .padding(.horizontal, 28)
                Spacer()
                Spacer()
            }
        }
    }

    static func message(for title: String) -> String {
        switch title {
        case Copy.text("balance.actions.cashOut"): return Copy.text("settings.placeholder.cashOut")
        case Copy.text("settings.list.signOut"): return Copy.text("settings.placeholder.signOut")
        case Copy.text("settings.list.notifications"): return Copy.text("settings.placeholder.notifications")
        case Copy.text("settings.list.permissions"): return Copy.text("settings.placeholder.permissions")
        case Copy.text("settings.list.recovery"): return Copy.text("settings.placeholder.recovery")
        case Copy.text("home.toolbar.search"): return Copy.text("settings.placeholder.search")
        default: return Copy.text("settings.placeholder.generic")
        }
    }
}
