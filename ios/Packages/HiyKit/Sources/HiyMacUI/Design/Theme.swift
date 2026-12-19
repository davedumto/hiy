import AppKit
import SwiftUI

extension Color {
    init(_ rgba: DesignTokens.RGBA) {
        self.init(.sRGB, red: rgba.red, green: rgba.green, blue: rgba.blue, opacity: rgba.alpha)
    }
}

/// The design tokens as SwiftUI values. A missing or unparseable token is a build defect, caught by
/// `ThemeTests` (which touches every value here), so the lookups trap with the token's name instead of
/// falling back to a made-up colour.
public enum Theme {
    private static let tokens: DesignTokens = {
        do { return try DesignTokens.bundled() } catch { fatalError("Hiy design tokens: \(error)") }
    }()

    private static func resolve<T>(_ read: () throws -> T) -> T {
        do { return try read() } catch { fatalError("Hiy design token: \(error)") }
    }

    private static func color(_ read: (DesignTokens) throws -> DesignTokens.RGBA) -> Color {
        Color(resolve { try read(tokens) })
    }

    /// A colour that follows the system appearance. The design canvas is dark only, so its tokens are the dark values and
    /// the light values are written here, in the same family: ink and glass swap, the layout does not change.
    private static func adaptive(dark: Color, light: Color) -> Color {
        Color(nsColor: adaptiveNS(dark: NSColor(dark), light: NSColor(light)))
    }

    static func adaptiveNS(dark: NSColor, light: NSColor) -> NSColor {
        NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .aqua ? light : dark
        }
    }

    private static func color(_ read: (DesignTokens) throws -> DesignTokens.RGBA, light: Color) -> Color {
        adaptive(dark: color(read), light: light)
    }

    private static func ink(_ white: Double, _ alpha: Double = 1) -> Color { Color(.sRGB, white: white, opacity: alpha) }

    // MARK: Surfaces

    public enum Surface {
        public static let macWindowDetail = Theme.color({ try $0.surface("macWindowDetail") }, light: Theme.ink(0.96))
        public static let macWindowSidebar = Theme.color({ try $0.surface("macWindowSidebar") }, light: Theme.ink(0.92))
        public static let frameRim = Theme.color({ try $0.surface("frameRim") }, light: Theme.ink(0, 0.10))
        public static let fill1 = Theme.color({ try $0.surface("fill1") }, light: Theme.ink(0, 0.04))
        public static let fill2 = Theme.color({ try $0.surface("fill2") }, light: Theme.ink(0, 0.06))
        public static let fill3 = Theme.color({ try $0.surface("fill3") }, light: Theme.ink(0, 0.10))
        public static let bubbleMine = Theme.color({ try $0.surface("bubbleMine") }, light: Theme.ink(1, 0.78))
        public static let bubbleTheirs = Theme.color({ try $0.surface("bubbleTheirs") }, light: Theme.ink(1, 0.62))
        public static let divider = Theme.color({ try $0.surface("divider") }, light: Theme.ink(0, 0.10))

        /// The faint darkening laid over the glass so text stays readable on a bright wallpaper (D-037). Not a design token:
        /// the frames paint opaque surfaces; on glass those become these translucent tints.
        public static let glassTint = Color(nsColor: glassTintNS)
        public static let glassTintNS = Theme.adaptiveNS(dark: NSColor.black.withAlphaComponent(0.22), light: NSColor.white.withAlphaComponent(0.20))
        /// The sidebar sits a little darker than the detail pane, as the opaque frames do.
        public static let glassSidebarTint = Theme.adaptive(dark: Color.black.opacity(0.18), light: Color.black.opacity(0.05))

        /// The balance card: honey over the glass, richer in the light appearance where the glass is paler.
        public static var walletCard: LinearGradient {
            LinearGradient(
                colors: [Theme.adaptive(dark: Accent.honey.opacity(0.34), light: Accent.honey.opacity(0.62)),
                         Theme.adaptive(dark: Accent.honey.opacity(0.10), light: Accent.honey.opacity(0.24))],
                startPoint: .topLeading, endPoint: .bottomTrailing)
        }
        /// The card's edge and the two soft discs drawn in its corner.
        public static let walletCardRim = Theme.adaptive(dark: Accent.honey.opacity(0.45), light: Accent.honey.opacity(0.70))
        public static let walletCardDisc = Theme.adaptive(dark: Color.white.opacity(0.07), light: Color.white.opacity(0.30))

        /// The popover's vertical gradient.
        public static var menuBarPopover: LinearGradient {
            let stops = Theme.resolve { try Theme.tokens.surfaceGradient("menuBarPopover") }
            return LinearGradient(
                stops: stops.map { Gradient.Stop(color: Color($0.color), location: $0.location) },
                startPoint: .top, endPoint: .bottom)
        }
    }

    // MARK: Text

    public enum Text {
        public static let primary = Theme.color({ try $0.text("primary") }, light: Theme.ink(0.11))
        public static let secondary = Theme.color({ try $0.text("secondary") }, light: Theme.ink(0.33))
        public static let tertiary = Theme.color({ try $0.text("tertiary") }, light: Theme.ink(0.40))
        public static let timeLabel = Theme.color({ try $0.text("timeLabel") }, light: Theme.ink(0.40))
        /// Text on an avatar's tint, which is a mid-tone in both appearances.
        public static let onTint = Theme.ink(0.95)
        public static let disabled = Theme.color({ try $0.text("disabled") }, light: Theme.ink(0.50))
    }

    // MARK: Actions

    /// The honey accent (the product's one colour). The design canvas has no token for it yet, so it lives here until it does
    /// (`Resources/colors.json` must stay byte-equal to the canvas file).
    public enum Accent {
        public static let honey = Color(red: 0.96, green: 0.72, blue: 0.20)
    }

    public enum Action {
        public static let primaryButtonBackground = Theme.color({ try $0.action("primaryButtonBg") }, light: Theme.ink(0.11))
        public static let primaryButtonText = Theme.color({ try $0.action("primaryButtonText") }, light: Theme.ink(0.95))
        public static let secondaryButtonBackground = Theme.color({ try $0.action("secondaryButtonBg") }, light: Theme.ink(0, 0.08))
        public static let error = Theme.color { try $0.action("error") }
        public static let destructiveText = Theme.color({ try $0.action("destructiveText") }, light: Color(.sRGB, red: 0.78, green: 0.17, blue: 0.15, opacity: 1))
    }

    // MARK: Avatars

    /// The tint of a named avatar in the design (`Me / Kemi`, `Tobi`, ...).
    public static func avatarTint(_ name: String) -> Color { color { try $0.avatarTint(name) } }

    // MARK: Shape

    public enum Radius {
        public static let popover = Theme.resolve { try Theme.tokens.radius("popover") }
        public static let macWindow = Theme.resolve { try Theme.tokens.radius("macWindow") }
        public static let bubble = Theme.resolve { try Theme.tokens.radius("bubble") }
        public static let hiyCard = Theme.resolve { try Theme.tokens.radius("paymentCard") } // legacy-names:line the design canvas names this token paymentCard
        public static let groupedList = Theme.resolve { try Theme.tokens.radius("groupedList") }
        public static let field = Theme.resolve { try Theme.tokens.radius("field") }
        public static let button = Theme.resolve { try Theme.tokens.radius("button") }
        public static let composer = Theme.resolve { try Theme.tokens.radius("composer") }
        public static let pill = Theme.resolve { try Theme.tokens.radius("pill") }
    }

    // MARK: Type

    public enum Size {
        public static let amountLarge = Theme.resolve { try Theme.tokens.size("amountLarge") }
        /// A hiy card's amount: the largest thing on the card, a step under the amount screen (W4).
        public static let amountCard = Theme.resolve { try Theme.tokens.size("amountLarge") * 0.8 }
        public static let onboardingHeadline = Theme.resolve { try Theme.tokens.size("onboardingHeadline") }
        public static let screenTitle = Theme.resolve { try Theme.tokens.size("screenTitle") }
        public static let sidebarTitleMac = Theme.resolve { try Theme.tokens.size("sidebarTitleMac") }
        public static let body = Theme.resolve { try Theme.tokens.size("body") }
        public static let small = Theme.resolve { try Theme.tokens.size("small") }
        public static let label = Theme.resolve { try Theme.tokens.size("label") }
    }

    public enum Weight {
        public static let headline = fontWeight(Theme.resolve { try Theme.tokens.weight("headline") })
        public static let button = fontWeight(Theme.resolve { try Theme.tokens.weight("button") })
        public static let wordmark = fontWeight(Theme.resolve { try Theme.tokens.weight("wordmark") })
    }

    public static let minimumTapTarget = tokens.minimumTapTarget

    /// CSS weights to SwiftUI's. Only the three the design uses (600, 700, 800) plus the neighbours.
    static func fontWeight(_ css: Double) -> Font.Weight {
        switch css {
        case ..<450: return .regular
        case ..<550: return .medium
        case ..<650: return .semibold
        case ..<750: return .bold
        case ..<850: return .heavy
        default: return .black
        }
    }

    /// System font (SF Pro) at a token size.
    public static func font(_ size: Double, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }

    /// Touches every token the module reads, for `ThemeTests`.
    static func touchEverything() {
        _ = [Surface.macWindowDetail, Surface.macWindowSidebar, Surface.frameRim, Surface.fill1, Surface.fill2, Surface.fill3,
             Surface.bubbleMine, Surface.bubbleTheirs, Surface.divider, Text.primary, Text.secondary, Text.tertiary,
             Text.timeLabel, Text.onTint, Text.disabled, Action.primaryButtonBackground, Action.primaryButtonText,
             Action.secondaryButtonBackground, Action.error, Action.destructiveText]
        _ = [Surface.walletCardRim, Surface.walletCardDisc]
        _ = Surface.walletCard
        _ = Surface.menuBarPopover
        _ = [Radius.popover, Radius.macWindow, Radius.bubble, Radius.hiyCard, Radius.groupedList, Radius.field, Radius.button,
             Radius.composer, Radius.pill]
        _ = [Size.amountLarge, Size.amountCard, Size.onboardingHeadline, Size.screenTitle, Size.sidebarTitleMac, Size.body, Size.small, Size.label]
        _ = [Weight.headline, Weight.button, Weight.wordmark]
        _ = minimumTapTarget
    }
}
