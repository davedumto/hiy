import SwiftUI

#if canImport(AppKit)
import AppKit

/// The icons from `Hiy-design-assets/icons`, loaded from the bundled SVG files. The stroke icons draw with
/// `currentColor`; macOS renders that as black, and a template image uses only the shape, so SwiftUI's
/// foreground style tints it.
public enum HiyIcon: String, CaseIterable, Sendable {
    case check, collapse, copy, expand, link, pin, play, plus, record, retry, search, settings
    case chevronDown = "chevron-down"
    case voiceNote = "voice-note"
    case waveHand = "wave-hand"
    // Not tinted: they carry their own colours.
    case appIcon = "hiy-app-icon"
    case wordmark = "hiy-wordmark"

    public var isTemplate: Bool { self != .appIcon && self != .wordmark }

    public var url: URL? { Bundle.module.url(forResource: rawValue, withExtension: "svg", subdirectory: "Icons") }

    /// The decoded image, or nil if the file is missing or unreadable (a test makes sure it never is).
    @MainActor public var image: NSImage? { HiyIconCache.image(for: self) }
}

@MainActor
private enum HiyIconCache {
    private static var cache = [HiyIcon: NSImage]()

    static func image(for icon: HiyIcon) -> NSImage? {
        if let cached = cache[icon] { return cached }
        guard let url = icon.url, let image = NSImage(contentsOf: url) else { return nil }
        image.isTemplate = icon.isTemplate
        cache[icon] = image
        return image
    }
}

/// An icon at `size` points, tinted by the surrounding foreground style.
public struct IconView: View {
    private let icon: HiyIcon
    private let size: CGFloat

    public init(_ icon: HiyIcon, size: CGFloat = 20) {
        self.icon = icon
        self.size = size
    }

    public var body: some View {
        Group {
            if let image = icon.image {
                Image(nsImage: image).renderingMode(icon.isTemplate ? .template : .original).resizable().scaledToFit()
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
#endif
