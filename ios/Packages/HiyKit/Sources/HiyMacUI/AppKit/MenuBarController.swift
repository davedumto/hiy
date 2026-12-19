#if canImport(AppKit)
import AppKit
import Network
import SwiftUI

/// The menu bar side of the app: the status item, the glass panel (400 x 652), the expanded window (860 x 752) and the
/// menu from frame M1. Left click opens or closes the panel; right click (or control click) opens the menu.
///
/// The panel and the window are two views of one `AppModel`. Both are created once and
/// kept, so opening the panel is a `show`, not a rebuild. Nothing here runs on a timer.
@MainActor
public final class MenuBarController: NSObject, NSWindowDelegate {
    private let model: AppModel
    private let statusItem: NSStatusItem
    private let panel = GlassPanel(size: PopoverRootView.size)
    /// When the panel last closed because it lost focus, so the click on the status item that caused it is not a reopen.
    private var closedByFocusLossAt = Date.distantPast
    private var outsideClickMonitor: Any?
    private var window: NSWindow?
    private let pathMonitor = NWPathMonitor()
    /// Set while the window is closed by its own close button, so collapsing does not also pop the popover open.
    private var closingFromWindowButton = false

    public init(model: AppModel) {
        self.model = model
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()

        configureStatusItem()
        let host = NSHostingView(rootView: PopoverRootView(model: model))
        host.sizingOptions = []
        host.frame = NSRect(origin: .zero, size: PopoverRootView.size)
        let glass = Glass.container(wrapping: host, cornerRadius: Theme.Radius.popover)
        glass.frame = NSRect(origin: .zero, size: PopoverRootView.size)
        panel.contentView = glass
        panel.setContentSize(PopoverRootView.size)
        panel.onCancel = { [weak self] in self?.closePanel() }
        NotificationCenter.default.addObserver(self, selector: #selector(panelLostFocus), name: NSWindow.didResignKeyNotification, object: panel)

        model.onExpandedChanged = { [weak self] expanded in self?.expandedChanged(expanded) }
        startReachability()
    }

    // MARK: Status item

    private func configureStatusItem() {
        guard let button = statusItem.button else { return }
        button.image = Self.statusImage()
        button.image?.accessibilityDescription = "Hiy"
        button.target = self
        button.action = #selector(statusItemClicked)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        button.setAccessibilityLabel("Hiy")
    }

    /// The app icon from the design assets at menu bar size. If the SVG ever fails to load, the word "Hiy" is drawn
    /// instead, so the item never ends up invisible.
    static func statusImage() -> NSImage {
        if let icon = HiyIcon.appIcon.image {
            let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
                icon.draw(in: rect)
                return true
            }
            image.isTemplate = false
            return image
        }
        let text = NSAttributedString(string: "Hiy", attributes: [.font: NSFont.systemFont(ofSize: 11, weight: .heavy)])
        let image = NSImage(size: NSSize(width: 22, height: 18), flipped: false) { rect in
            let size = text.size()
            text.draw(at: NSPoint(x: (rect.width - size.width) / 2, y: (rect.height - size.height) / 2))
            return true
        }
        image.isTemplate = true
        return image
    }

    @objc private func statusItemClicked() {
        let event = NSApp.currentEvent
        if event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true {
            showMenu()
        } else {
            togglePopover()
        }
    }

    // MARK: Panel

    public func togglePopover() {
        if panel.isVisible {
            closePanel()
        } else if Date().timeIntervalSince(closedByFocusLossAt) > 0.25 {
            showPopover()
        }
    }

    public func showPopover() {
        guard !model.isExpanded else { return }
        model.refreshBalance()
        panel.setFrameOrigin(Self.panelOrigin(size: PopoverRootView.size, anchor: statusItem.button?.window?.frame, screen: statusItem.button?.window?.screen ?? NSScreen.main))
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        // An accessory app is not active by default, and a text field in an inactive window takes no typing.
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKey()
        panel.invalidateShadow()
        NSAnimationContext.runAnimationGroup { $0.duration = 0.12; panel.animator().alphaValue = 1 }
        outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in self?.closePanel() }
        }
    }

    private func closePanel() {
        if let outsideClickMonitor { NSEvent.removeMonitor(outsideClickMonitor) }
        outsideClickMonitor = nil
        panel.orderOut(nil)
    }

    @objc private func panelLostFocus() {
        guard panel.isVisible else { return }
        closedByFocusLossAt = Date()
        closePanel()
    }

    /// Centred under the status item, kept 8 pt inside the screen's visible area.
    static func panelOrigin(size: CGSize, anchor: NSRect?, screen: NSScreen?) -> NSPoint {
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        // No usable status item frame yet (it is laid out after launch): sit at the top right, where the menu bar items are.
        let usable = anchor.flatMap { $0.width > 0 && $0.minY >= visible.midY ? $0 : nil }
        let anchor = usable ?? NSRect(x: visible.maxX - 60, y: visible.maxY, width: 24, height: 24)
        let x = min(max(anchor.midX - size.width / 2, visible.minX + 8), visible.maxX - size.width - 8)
        let y = max(anchor.minY - size.height - 6, visible.minY + 8)
        return NSPoint(x: x, y: y)
    }

    // MARK: Expanded window

    private func expandedChanged(_ expanded: Bool) {
        if expanded {
            closePanel()
            openWindow()
        } else {
            let wasClosedByButton = closingFromWindowButton
            closingFromWindowButton = false
            window?.orderOut(nil)
            if !wasClosedByButton { showPopover() }
        }
    }

    private func openWindow() {
        let window = self.window ?? makeWindow()
        self.window = window
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: ExpandedRootView.size),
            styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.appearance = NSAppearance(named: .darkAqua)
        let host = NSHostingView(rootView: ExpandedRootView(model: model))
        host.sizingOptions = []
        // The window's own rounded corners shape the glass, so the container adds none.
        window.contentView = Glass.container(wrapping: host, cornerRadius: 0)
        window.setContentSize(ExpandedRootView.size)
        window.styleMask.remove(.resizable)
        window.setFrameAutosaveName("")
        window.delegate = self
        return window
    }

    public func windowWillClose(_ notification: Notification) {
        guard model.isExpanded else { return }
        closingFromWindowButton = true
        model.setExpanded(false)
    }

    // MARK: Menu (M1)

    private func showMenu() {
        let menu = NSMenu()
        let new = NSMenuItem(title: "New channel…", action: #selector(newChannel), keyEquivalent: "")
        new.attributedTitle = Self.titleWithBadge("New channel…", badge: "\(SampleData.hostedChannels) of \(SampleData.hostedChannelLimit)")
        new.target = self
        menu.addItem(new)
        menu.addItem(item("Search…", #selector(search)))
        let more = NSMenuItem(title: "More channels", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        for channel in SampleData.channels + model.paymentChannels {
            let entry = NSMenuItem(title: channel.title, action: #selector(openChannel(_:)), keyEquivalent: "")
            entry.representedObject = channel.id
            entry.target = self
            sub.addItem(entry)
        }
        more.submenu = sub
        menu.addItem(more)
        menu.addItem(.separator())
        menu.addItem(item("Open Hiy", #selector(openHiy)))
        menu.addItem(item("Settings…", #selector(openSettings), key: ","))
        menu.addItem(item("Quit Hiy", #selector(quit), key: "q"))
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    static func titleWithBadge(_ title: String, badge: String) -> NSAttributedString {
        let text = NSMutableAttributedString(string: title)
        text.append(NSAttributedString(string: "    \(badge)", attributes: [.foregroundColor: NSColor.secondaryLabelColor, .font: NSFont.systemFont(ofSize: 11)]))
        return text
    }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    @objc private func newChannel() { showPopover(); model.push(.info("New channel")) }
    @objc private func search() { showPopover(); model.push(.info("Search")) }
    @objc private func openHiy() { showPopover() }
    @objc private func openSettings() { showPopover(); model.push(.settings) }
    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func openChannel(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let channel = (SampleData.channels + model.paymentChannels).first(where: { $0.id == id }) else { return }
        if SampleData.channels.contains(where: { $0.id == id }) { model.sampleDataOn = true }
        model.select(channel)
        showPopover()
    }

    // MARK: Network

    private func startReachability() {
        pathMonitor.pathUpdateHandler = { [weak model] path in
            let online = path.status == .satisfied
            Task { @MainActor in model?.setOnline(online) }
        }
        pathMonitor.start(queue: DispatchQueue(label: "app.hiy.mac.reachability", qos: .utility))
    }

    // MARK: Test access

    var panelForTesting: NSPanel { panel }
    var isPanelShown: Bool { panel.isVisible }
    var statusItemForTesting: NSStatusItem { statusItem }
    var windowForTesting: NSWindow? { window }
}
#endif
