#if canImport(AppKit)
import AppKit

/// The translucent look of the Mac app (D-037): the system's Liquid Glass where it exists (macOS 26 and later), a
/// blurred window material before that. Both let what is behind the window show through; the SwiftUI content sits
/// on top with only a faint tint, so the panel reads as glass and not as a painted surface.
enum Glass {
    /// Puts `content` inside a glass view whose corners are rounded by `cornerRadius`. `tint` darkens the glass itself, edge
    /// band included. A tint drawn by the SwiftUI content stops short of that band and shows as a darker square inside it.
    @MainActor
    static func container(wrapping content: NSView, cornerRadius: CGFloat, tint: NSColor? = nil) -> NSView {
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.style = .regular
            glass.tintColor = tint
            glass.cornerRadius = cornerRadius
            glass.contentView = content
            return glass
        }
        let effect = NSVisualEffectView()
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = cornerRadius
        effect.layer?.cornerCurve = .continuous
        effect.layer?.masksToBounds = true
        content.translatesAutoresizingMaskIntoConstraints = false
        effect.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: effect.leadingAnchor), content.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
            content.topAnchor.constraint(equalTo: effect.topAnchor), content.bottomAnchor.constraint(equalTo: effect.bottomAnchor),
        ])
        return effect
    }

    /// True when `view` is one of the two glass containers above.
    @MainActor
    static func isGlass(_ view: NSView?) -> Bool {
        if #available(macOS 26.0, *), view is NSGlassEffectView { return true }
        return view is NSVisualEffectView
    }
}

/// The menu bar panel: a borderless, transparent window that holds the glass. It replaces `NSPopover`, whose arrow and
/// small corners could not match the design's 40 pt popover. It can take the keyboard, closes on Escape, and tells its
/// owner when it stops being the key window (the owner closes it, as a popover that is "transient" would).
final class GlassPanel: NSPanel {
    var onCancel: (() -> Void)?

    init(size: CGSize) {
        super.init(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .popUpMenu
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        animationBehavior = .none
    }

    /// The window's shadow is cut from what the window has drawn. A transparent window caches it, so after the panel is
    /// shown or resized the cache still holds the old frame and the shadow reads as a square edge around the rounded
    /// glass. Throwing it away once the glass has redrawn gives a shadow that follows the corners.
    func refreshShadow() {
        invalidateShadow()
        DispatchQueue.main.async { [weak self] in self?.invalidateShadow() }
    }

    override func setFrame(_ frameRect: NSRect, display flag: Bool) {
        super.setFrame(frameRect, display: flag)
        refreshShadow()
    }

    override func orderFrontRegardless() {
        super.orderFrontRegardless()
        refreshShadow()
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
}
#endif
