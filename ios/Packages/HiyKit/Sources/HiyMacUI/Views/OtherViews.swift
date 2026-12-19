import HiyCore
import SwiftUI

/// B6: a new wallet's home. Real balance, real address.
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
            BalanceText(model: model)
            Text(Copy.text("home.balance.label")).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.tertiary)
            HStack(spacing: 10) {
                Button { model.push(.receive) } label: {
                    Text(Copy.text("common.receive")).font(Theme.font(Theme.Size.body + 3, Theme.Weight.button)).foregroundStyle(Theme.Action.primaryButtonText)
                        .padding(.horizontal, 26).frame(height: 44).background(Theme.Action.primaryButtonBackground, in: Capsule())
                }.buttonStyle(.plain)
                AddressPill(model: model)
            }.padding(.top, 6)
            Text(Copy.text("home.new.body")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary).padding(.top, 4)
            Button(Copy.text("home.sample.show")) { model.sampleDataOn = true }
                .buttonStyle(.plain).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).frame(minHeight: Theme.minimumTapTarget)
            Spacer()
            Spacer()
        }
    }
}

struct BalanceText: View {
    let model: AppModel
    var body: some View {
        VStack(spacing: 2) {
            AmountText(text: model.displayedBalance?.dollarsDisplay ?? "$0.00")
                .opacity(model.displayedBalance == nil && model.balance != .failed ? 0.5 : 1)
            if model.balance == .failed {
                Text(Copy.text(model.displayedBalance == nil ? "home.balance.failed" : "home.balance.stale"))
                    .font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
            }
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

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("balance.screen.title")) { model.pop() }
            ScrollView {
                VStack(spacing: 14) {
                    BalanceText(model: model).padding(.top, 8)
                    Text(Copy.text("common.balance")).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.tertiary)
                    HStack(spacing: 10) {
                        SecondaryButton(title: Copy.text("balance.actions.addMoney")) { model.push(.info(Copy.text("balance.actions.addMoney"))) }
                        SecondaryButton(title: Copy.text("balance.actions.cashOut")) { model.push(.info(Copy.text("balance.actions.cashOut"))) }
                    }
                    SecondaryButton(title: Copy.text("common.receive")) { model.push(.receive) }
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
                Text(Copy.text("receive.outside.address")).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.tertiary)
                Text(model.address?.string ?? "")
                    .font(.system(size: Theme.Size.body + 1, design: .monospaced)).foregroundStyle(Theme.Text.primary)
                    .multilineTextAlignment(.center).textSelection(.enabled).padding(16)
                    .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
                AddressPill(model: model)
                Text(Copy.text("receive.outside.note")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.tertiary)
                    .multilineTextAlignment(.center).padding(.horizontal, 24)
                Spacer()
                Spacer()
            }.padding(.horizontal, 16)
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
                        settingRow(Copy.text("settings.list.notifications")) { model.push(.info(Copy.text("settings.list.notifications"))) }
                        RowDivider()
                        settingRow(Copy.text("settings.list.permissions")) { model.push(.info(Copy.text("settings.list.permissions"))) }
                        RowDivider()
                        settingRow(Copy.text("settings.list.recovery")) { model.push(.info(Copy.text("settings.list.recovery"))) }
                        RowDivider()
                        settingRow(Copy.text("balance.screen.title")) { model.push(.wallet) }
                    }
                    GroupedList {
                        Toggle(isOn: $sample) { Text(Copy.text("settings.list.sample")).font(Theme.font(Theme.Size.body + 4)).foregroundStyle(Theme.Text.primary) }
                            .toggleStyle(.switch).padding(16)
                            .onChange(of: sample) { _, new in model.sampleDataOn = new }
                    }
                    GroupedList {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(Copy.text("settings.about.title")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.secondary)
                            Text(model.passkeyKind == .secureEnclave
                                 ? Copy.text("settings.about.enclave")
                                 : Copy.text("settings.about.software"))
                                .font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.tertiary)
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
        case Copy.text("balance.actions.addMoney"), Copy.text("balance.actions.cashOut"): return Copy.text("settings.placeholder.bank")
        case Copy.text("settings.list.signOut"): return Copy.text("settings.placeholder.signOut")
        default: return Copy.text("settings.placeholder.generic")
        }
    }
}
