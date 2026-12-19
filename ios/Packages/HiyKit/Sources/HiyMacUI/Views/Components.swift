import AppKit
import HiyCore
import SwiftUI

// Shared pieces of the Mac screens. Every colour, radius and size comes from `Theme`.

/// The panel's background: a faint tint over the glass, so what is behind the panel shows through (D-037).
/// The popover's tint. Where the system has Liquid Glass the glass view carries the tint (see `Glass.container`), so it
/// reaches the panel's edge band; the older blurred material has no tint of its own and takes it here.
struct PopoverBackground: View {
    var body: some View {
        if #available(macOS 26.0, *) { Color.clear } else { Theme.Surface.glassTint.ignoresSafeArea() }
    }
}

struct PrimaryButton: View {
    let title: String
    var isEnabled = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(Theme.font(17, Theme.Weight.button))
                .foregroundStyle(isEnabled ? Theme.Action.primaryButtonText : Theme.Text.disabled)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(isEnabled ? Theme.Action.primaryButtonBackground : Theme.Surface.fill3, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .frame(minHeight: Theme.minimumTapTarget)
    }
}

struct SecondaryButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(Theme.font(17, Theme.Weight.button))
                .foregroundStyle(Theme.Text.primary)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Theme.Action.secondaryButtonBackground, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
        }
        .buttonStyle(.plain)
        .frame(minHeight: Theme.minimumTapTarget)
    }
}

/// A round avatar (a person) or a rounded square (a hiyve), with the person's initial.
struct AvatarView: View {
    let initial: String
    let tintKey: String
    var size: CGFloat = 46
    var isHiyve = false
    /// A photo to show instead of the initial (the user's Mac account picture).
    var image: NSImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: isHiyve ? size * 0.3 : size / 2)
        Group {
            if let image {
                Image(nsImage: image).resizable().scaledToFill()
            } else {
                Text(initial)
                    .font(Theme.font(size * 0.38, Theme.Weight.headline))
                    .foregroundStyle(Theme.Text.onTint)
            }
        }
        .frame(width: size, height: size)
        .background(Theme.avatarTint(tintKey), in: shape)
        .clipShape(shape)
        .accessibilityHidden(true)
    }
}

/// A back / cancel bar with a centred title.
/// The back arrow, drawn as a symbol so it sits on the text's centre line instead of the baseline a typed "‹" does.
struct BackChevron: View {
    var body: some View {
        Image(systemName: "chevron.left").font(.system(size: Theme.Size.body + 1, weight: .semibold)).accessibilityHidden(true)
    }
}

private struct WalletCardNamespaceKey: EnvironmentKey { static let defaultValue: Namespace.ID? = nil }

extension EnvironmentValues {
    /// Set by the expanded window so the wallet card can travel between the sidebar and the Your Hiy screen.
    var walletCardNamespace: Namespace.ID? {
        get { self[WalletCardNamespaceKey.self] }
        set { self[WalletCardNamespaceKey.self] = newValue }
    }
}

extension View {
    /// Makes this the one wallet card that glides between the sidebar and the wallet screen (when there is a window to glide in).
    @ViewBuilder func walletCardGlide(_ namespace: Namespace.ID?) -> some View {
        if let namespace { matchedGeometryEffect(id: "walletCard", in: namespace) } else { self }
    }
}

private struct BalanceCardModelKey: EnvironmentKey { static let defaultValue: AppModel? = nil }

extension EnvironmentValues {
    /// Set by the dropdown so a pushed screen's back bar can carry the balance card under it.
    var balanceCardModel: AppModel? {
        get { self[BalanceCardModelKey.self] }
        set { self[BalanceCardModelKey.self] = newValue }
    }
}

struct NavBar: View {
    @Environment(\.balanceCardModel) private var balanceModel
    let title: String
    var leading = Copy.text("common.back")
    var showsChevron = true
    /// Something on the right of the bar (a menu), if the screen has one.
    var trailing: AnyView?
    /// Replaces the title text in the middle (the Hiy / Ask switch).
    var center: AnyView?
    let onLeading: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            bar
            // Inset to line up with the screens' own cards, and clear of whatever comes next.
            if let balanceModel, balanceModel.routeShowsBalanceCard { BalanceHeader(model: balanceModel, style: .compact).padding(.horizontal, 16).padding(.bottom, 14) }
        }
    }

    private var bar: some View {
        ZStack {
            if let center { center } else {
                Text(title).font(Theme.font(Theme.Size.body + 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
            }
            HStack {
                Button(action: onLeading) {
                    HStack(spacing: 6) {
                        if showsChevron { BackChevron() }
                        Text(leading).font(Theme.font(Theme.Size.body + 2))
                    }
                    .foregroundStyle(Theme.Text.primary)
                    .frame(minHeight: Theme.minimumTapTarget)
                    // The whole of it takes the click, the chevron and the gaps as well as the letters.
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Spacer()
                if let trailing { trailing }
            }
        }
        .padding(.horizontal, 16)
        .frame(height: 56)
    }
}

/// A rounded container for rows, as in the grouped lists of the frames.
struct GroupedList<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.groupedList))
    }
}

struct RowDivider: View {
    var body: some View { Theme.Surface.divider.frame(height: 1).padding(.horizontal, 16) }
}

struct Pill<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        content
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Theme.Surface.fill3, in: Capsule())
    }
}

/// "Sample data" label: shown wherever a screen is made of local sample data (D-034).
struct SampleDataNote: View {
    var text = SampleData.label

    var body: some View {
        Text(text)
            .font(Theme.font(Theme.Size.label))
            .foregroundStyle(Theme.Text.timeLabel)
            .lineLimit(1).minimumScaleFactor(0.8)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Theme.Surface.fill1, in: Capsule())
            .accessibilityLabel(Copy.text("common.sample.label"))
    }
}

struct Field: View {
    let placeholder: String
    @Binding var text: String
    var onSubmit: () -> Void = {}

    var body: some View {
        TextField("", text: $text, prompt: Text(placeholder).foregroundStyle(Theme.Text.disabled))
            .textFieldStyle(.plain)
            .font(Theme.font(Theme.Size.body + 2))
            .foregroundStyle(Theme.Text.primary)
            .padding(.horizontal, 16)
            .frame(height: 50)
            .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.field))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.field).stroke(Theme.Surface.frameRim, lineWidth: 1))
            .onSubmit(onSubmit)
    }
}

/// An amount in the large type of the design.
struct AmountText: View {
    let text: String
    var size = Theme.Size.amountLarge

    var body: some View {
        Text(text)
            .font(Theme.font(size, Theme.Weight.headline))
            .foregroundStyle(Theme.Text.primary)
            .minimumScaleFactor(0.5).lineLimit(1)
    }
}

/// The Apple-system-sheet placeholder tile the design uses where the system draws its own UI.
struct PlaceholderTile: View {
    let word: String
    var body: some View {
        Text(word)
            .font(Theme.font(Theme.Size.body, Theme.Weight.button))
            .foregroundStyle(Theme.Text.primary)
            .frame(width: 76, height: 76)
            .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: 24))
            .overlay(RoundedRectangle(cornerRadius: 24).stroke(Theme.Surface.frameRim, lineWidth: 1))
    }
}

struct Keypad: View {
    let onKey: (AmountEntry.Key) -> Void
    private let rows: [[String]] = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [".", "0", "⌫"]]

    var body: some View {
        VStack(spacing: 6) {
            ForEach(rows, id: \.self) { row in
                HStack(spacing: 6) {
                    ForEach(row, id: \.self) { key in
                        Button { onKey(Self.key(key)) } label: {
                            Text(key == "⌫" ? "⌫" : key)
                                .font(Theme.font(24)).foregroundStyle(Theme.Text.primary)
                                .frame(maxWidth: .infinity, minHeight: 46)
                                .background(Theme.Surface.fill3, in: RoundedRectangle(cornerRadius: 14))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(key == "⌫" ? Copy.text("hiy.send.amount.delete") : key == "." ? Copy.text("hiy.send.amount.point") : key)
                    }
                }
            }
        }
    }

    static func key(_ text: String) -> AmountEntry.Key {
        switch text {
        case ".": return .point
        case "⌫": return .delete
        default: return .digit(Int(text) ?? 0)
        }
    }
}
