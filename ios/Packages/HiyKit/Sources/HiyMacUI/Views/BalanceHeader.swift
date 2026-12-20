import HiyCore
import SwiftUI

/// The balance, always on screen (P8). `.full` is the large block at the top of the sidebar and on the home;
/// `.compact` is the pill that sits above every screen of the narrow menu bar dropdown.
struct BalanceHeader: View {
    enum Style { case full, compact, chip }

    let model: AppModel
    var style: Style = .full
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var flash: BalanceMovement?

    var body: some View {
        Group {
            switch style {
            case .full: full.overlay(alignment: .topTrailing) { testModeBadge }
            case .compact: compact.overlay(alignment: .topTrailing) { testModeBadge }
            case .chip: chip
            }
        }
        .onChange(of: model.lastBalance) { _, _ in
            guard let movement = model.balanceMovement else { return }
            flash = movement
            Task { try? await Task.sleep(for: .seconds(1.2)); flash = nil }
        }
    }

    /// Everything here runs on the test network, so the main screen says so (the web app's balance card has the same badge).
    private var testModeBadge: some View {
        Text(Copy.text("balance.header.testMode"))
            .font(Theme.font(Theme.Size.small, Theme.Weight.button))
            .foregroundStyle(Theme.Accent.honey)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Theme.Surface.fill3, in: Capsule())
            .padding(8)
    }

    // MARK: Full

    private var full: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(Copy.text("balance.header.label")).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.tertiary)
            amountButton(size: Theme.Size.amountLarge * 0.7)
            status
            HStack(spacing: 8) {
                Button { model.push(.receive) } label: {
                    Text(Copy.text("balance.actions.addMoney")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button))
                        .foregroundStyle(Theme.Action.primaryButtonText).padding(.horizontal, 18).frame(height: 34)
                        .background(Theme.Action.primaryButtonBackground, in: Capsule())
                }.buttonStyle(.plain)
                Button { model.push(.info(Copy.text("balance.actions.cashOut"))) } label: {
                    Text(Copy.text("balance.actions.cashOut")).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button))
                        .foregroundStyle(Theme.Text.primary).padding(.horizontal, 18).frame(height: 34)
                        .background(Theme.Surface.fill3, in: Capsule())
                }.buttonStyle(.plain)
            }.padding(.top, 4)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WalletCardBackground())
    }

    // MARK: Compact

    private var compact: some View {
        HStack(alignment: .bottom, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(Copy.text("balance.header.label")).font(Theme.font(Theme.Size.small, .semibold)).foregroundStyle(Theme.Text.secondary)
                amountButton(size: 30)
            }
            Spacer(minLength: 0)
            if let line = statusText {
                Text(line).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary).lineLimit(1).padding(.bottom, 4)
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 12)
        .frame(height: PopoverMetrics.balanceCardHeight)
        .background(WalletCardBackground())
        .accessibilityElement(children: .combine)
    }

    /// The balance on one line, small, for a bar that has no room for the card.
    private var chip: some View {
        amountButton(size: Theme.Size.body)
            .padding(.horizontal, 12).frame(height: 28)
            .background { Capsule().fill(Theme.Accent.honey.opacity(0.22)).overlay(Capsule().strokeBorder(Theme.Surface.walletCardRim, lineWidth: 1)) }
            .accessibilityElement(children: .combine)
    }

    // MARK: Parts

    private func amountButton(size: CGFloat) -> some View {
        Button { model.toggleBalanceHidden() } label: {
            amountContent(size: size)
        }
        .buttonStyle(.plain)
        .help(Copy.text(model.balanceHidden ? "balance.header.show" : "balance.header.hide"))
        .accessibilityLabel(Copy.text("balance.header.label"))
        .accessibilityValue(accessibilityValue)
        .accessibilityHint(Copy.text(model.balanceHidden ? "balance.header.show" : "balance.header.hide"))
    }

    @ViewBuilder
    private func amountContent(size: CGFloat) -> some View {
        switch model.balanceView {
        case .skeleton:
            Skeleton(size: size, animates: !reduceMotion)
        case .unavailable:
            Text(Copy.text("home.balance.failed")).font(Theme.font(Theme.Size.body + 1)).foregroundStyle(Theme.Text.secondary)
        case .value(let amount, _), .stale(let amount, _):
            Text(BalanceFormat.amount(amount, hidden: model.balanceHidden))
                .font(Theme.font(size, Theme.Weight.headline))
                .foregroundStyle(tint)
                .minimumScaleFactor(0.5).lineLimit(1)
                .contentTransition(reduceMotion ? .identity : .numericText(value: Double(amount.baseUnits / 100_000)))
                .animation(reduceMotion ? nil : .easeOut(duration: 0.4), value: amount)
        }
    }

    private var tint: Color {
        switch flash {
        case .up: return Theme.Accent.honey
        default: return Theme.Text.primary
        }
    }

    @ViewBuilder
    private var status: some View {
        if let line = statusText {
            Text(line).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.timeLabel)
        }
    }

    /// "Updating..." while a read runs, "As of 14:05" when the last read failed, nothing otherwise.
    var statusText: String? {
        switch model.balanceView {
        case .value(_, let updating): return updating ? Copy.text("balance.header.updating") : nil
        case .stale(_, let date): return BalanceFormat.asOf(date)
        case .skeleton, .unavailable: return nil
        }
    }

    private var accessibilityValue: String {
        guard let amount = model.balanceView.amount else { return statusText ?? "" }
        return model.balanceHidden ? Copy.text("balance.header.hidden") : amount.dollarsDisplay
    }
}

/// The grey bar where the amount will be, while the first read runs. Never "$0.00".
private struct Skeleton: View {
    let size: CGFloat
    let animates: Bool
    @State private var dim = false

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.2)
            .fill(Theme.Surface.fill3)
            .frame(width: size * 3.4, height: size * 0.9)
            .opacity(animates && dim ? 0.45 : 1)
            .onAppear {
                guard animates else { return }
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
            }
            .accessibilityLabel(Copy.text("balance.header.updating"))
    }
}

/// The look of the balance: a card of honey glass with a thin warm edge and two soft discs in the corner, as a wallet
/// card is. It sits on the glass, so what is behind the panel still shows a little through it.
struct WalletCardBackground: View {
    private let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)

    var body: some View {
        shape.fill(Theme.Surface.walletCard)
            .overlay(alignment: .topTrailing) {
                ZStack {
                    Circle().fill(Theme.Surface.walletCardDisc).frame(width: 120, height: 120).offset(x: 36, y: -44)
                    Circle().fill(Theme.Surface.walletCardDisc).frame(width: 70, height: 70).offset(x: -4, y: 40)
                }
                .clipShape(shape)
                .allowsHitTesting(false)
            }
            .overlay(shape.strokeBorder(Theme.Surface.walletCardRim, lineWidth: 1))
            .clipShape(shape)
    }
}
