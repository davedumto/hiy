#if canImport(AppKit)
import AppKit
import HiyCore
import Network
import SwiftUI

/// The menu bar side of the app: the status item, the glass panel (424 wide, 194 to 652 tall), the expanded window (860 x 752) and the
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
    /// True from the moment the panel starts shrinking until it is gone, so a second click does not start a second close.
    private var isClosing = false
    private var window: NSWindow?
    private let pathMonitor = NWPathMonitor()
    /// Set while the window is closed by its own close button, so collapsing does not also pop the popover open.
    private var closingFromWindowButton = false
    /// Keeps the app up to date; nil in tests.
    private let updater: (any Updating)?

    public init(model: AppModel, receiveChime: any Chime = SystemChime(), notifier: any ArrivalNotifier = SystemNotifier(), updater: (any Updating)? = nil) {
        self.model = model
        self.updater = updater
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()

        configureStatusItem()
        let host = NSHostingView(rootView: PopoverRootView(model: model))
        host.sizingOptions = []
        let size = NSSize(width: PopoverMetrics.width, height: model.popoverHeight)
        host.frame = NSRect(origin: .zero, size: size)
        host.autoresizingMask = [.width, .height]
        let glass = Glass.container(wrapping: host, cornerRadius: Theme.Radius.popover, tint: Theme.Surface.glassTintNS)
        glass.frame = NSRect(origin: .zero, size: size)
        panel.contentView = glass
        panel.setContentSize(size)
        panel.onCancel = { [weak self] in self?.closePanel() }
        NotificationCenter.default.addObserver(self, selector: #selector(panelLostFocus), name: NSWindow.didResignKeyNotification, object: panel)

        // An arrival sounds the chime (the system's own sound setting applies) and, when the app is not the one in front, posts a
        // notification. Permission is asked for right after the first hiy, never at launch. Focus and Do Not Disturb are the system's.
        model.onArrival = { arrival in
            receiveChime.play()
            Task { @MainActor in
                await notifier.requestPermissionIfNeeded()
                if !NSApp.isActive { await notifier.notify(arrival) }
            }
        }
        model.onHiySent = { Task { @MainActor in await notifier.requestPermissionIfNeeded() } }
        (notifier as? SystemNotifier)?.onOpen = { [weak self] in self?.showPopover() }
        model.onExpandedChanged = { [weak self] expanded in self?.expandedChanged(expanded) }
        model.onPopoverHeightChanged = { [weak self] height in self?.resizePanel(toHeight: height) }
        if let updater {
            updater.onUpdateReady = { [weak model] version in model?.updateIsReady(version: version) }
            model.onInstallUpdate = { [weak updater] in updater?.installReadyUpdate() }
            model.onCheckForUpdates = { [weak updater] in updater?.checkForUpdates() }
        }
        startReachability()
    }

    // MARK: Status item

    private func configureStatusItem() {
        guard let button = statusItem.button else { return }
        button.image = Self.statusImage()
        button.image?.accessibilityDescription = Copy.text("common.brand")
        button.target = self
        button.action = #selector(statusItemClicked)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        button.setAccessibilityLabel(Copy.text("common.brand"))
    }

    /// The menu bar icon: a solid circle with "Hiy" cut out of it, as a template image so macOS tints it like the other
    /// icons (white on a dark bar, black on a light one). Drawn here so it never depends on an image loading.
    static let statusImageSide: CGFloat = 20

    static func statusImage() -> NSImage {
        let side = statusImageSide
        // A template image keeps only its shape (alpha): the colour is whatever macOS paints it, so this is not a theme colour.
        let ink = NSColor(white: 0, alpha: 1)
        let text = NSAttributedString(string: Copy.text("common.brand"), attributes: [
            .font: NSFont.systemFont(ofSize: 10, weight: .heavy), .foregroundColor: ink])
        let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            ink.setFill()
            NSBezierPath(ovalIn: rect).fill()
            NSGraphicsContext.current?.compositingOperation = .clear
            let size = text.size()
            text.draw(at: NSPoint(x: (rect.width - size.width) / 2, y: (rect.height - size.height) / 2))
            NSGraphicsContext.current?.compositingOperation = .sourceOver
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
        if isClosing { return }
        if panel.isVisible {
            closePanel()
        } else if Date().timeIntervalSince(closedByFocusLossAt) > 0.25 {
            // Opened from the menu bar: the dropdown starts on the list of chats, not on whichever thread was open last.
            model.closeThread()
            showPopover()
        }
    }

    public func showPopover() {
        guard !model.isExpanded, !isClosing else { return }
        model.refreshBalance()
        let size = CGSize(width: PopoverMetrics.width, height: model.popoverHeight)
        let anchor = statusItem.button?.window?.frame
        let target = NSRect(
            origin: Self.panelOrigin(size: size, anchor: anchor, screen: statusItem.button?.window?.screen ?? NSScreen.main), size: size)
        // It grows out of the menu bar item and settles in about a quarter of a second (D-044). With reduced motion it fades.
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        panel.setFrame(reduceMotion ? target : PopoverMetrics.collapsed(target, anchorX: target.midX), display: false)
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        // An accessory app is not active by default, and a text field in an inactive window takes no typing.
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKey()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = reduceMotion ? Motion.fade : Motion.open
            context.timingFunction = Motion.openCurve
            panel.animator().setFrame(target, display: true)
            panel.animator().alphaValue = 1
        }
        outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.model.keepsPanelOpen else { return }
                self.closePanel()
            }
        }
    }

    private func closePanel() {
        if let outsideClickMonitor { NSEvent.removeMonitor(outsideClickMonitor) }
        outsideClickMonitor = nil
        guard panel.isVisible, !isClosing else { return }
        isClosing = true
        let full = panel.frame
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        NSAnimationContext.runAnimationGroup { context in
            context.duration = reduceMotion ? Motion.fade : Motion.close
            context.timingFunction = Motion.closeCurve
            if !reduceMotion { panel.animator().setFrame(PopoverMetrics.collapsed(full, anchorX: full.midX), display: true) }
            panel.animator().alphaValue = 0
        } completionHandler: { [weak self] in
            // AppKit calls this on the main thread.
            MainActor.assumeIsolated {
                guard let self else { return }
                self.panel.orderOut(nil)
                // Back to full size and opacity, so the next open starts from a known state.
                self.panel.setFrame(full, display: false)
                self.panel.alphaValue = 1
                self.isClosing = false
            }
        }
    }

    /// The screen under the panel needs a different height (D-044). The top edge stays under the menu bar item.
    private func resizePanel(toHeight height: CGFloat) {
        let target = PopoverMetrics.frame(keepingTopOf: panel.frame, height: height)
        guard panel.isVisible, !isClosing else {
            // Not on screen: just set it, so the next open starts at the right size.
            if !isClosing { panel.setFrame(target, display: false) }
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : Motion.resize
            context.timingFunction = Motion.openCurve
            panel.animator().setFrame(target, display: true)
        }
    }

    @objc private func panelLostFocus() {
        guard panel.isVisible, !isClosing else { return }
        // Touch ID takes the keyboard while a hiy is being sent. The dropdown stays, and takes the keyboard back once the
        // sheet is gone, so the result (sent, or why not) is on screen where the person left it.
        if model.keepsPanelOpen {
            Task { @MainActor [weak self] in await self?.reclaimFocusAfterSending() }
            return
        }
        closedByFocusLossAt = Date()
        closePanel()
    }

    private func reclaimFocusAfterSending() async {
        for _ in 0..<300 where model.keepsPanelOpen { try? await Task.sleep(for: .milliseconds(200)) }
        guard panel.isVisible, !isClosing else { return }
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKey()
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
        // The balance is the first line of the menu too (P8).
        let balanceLine = NSMenuItem(title: Self.balanceMenuTitle(model), action: nil, keyEquivalent: "")
        balanceLine.isEnabled = false
        menu.addItem(balanceLine)
        menu.addItem(.separator())
        let new = NSMenuItem(title: Copy.text("menu.item.hiyve"), action: #selector(newConversation), keyEquivalent: "")
        new.target = self
        menu.addItem(new)
        menu.addItem(item(Copy.text("menu.item.search"), #selector(search)))
        let more = NSMenuItem(title: Copy.text("menu.item.more"), action: nil, keyEquivalent: "")
        let sub = NSMenu()
        for conversation in model.conversations {
            let entry = NSMenuItem(title: conversation.title, action: #selector(openConversation(_:)), keyEquivalent: "")
            entry.representedObject = conversation.id
            entry.target = self
            sub.addItem(entry)
        }
        more.submenu = sub
        menu.addItem(more)
        menu.addItem(.separator())
        menu.addItem(item(Copy.text("menu.item.open"), #selector(openHiy)))
        menu.addItem(item(Copy.text("menu.item.settings"), #selector(openSettings), key: ","))
        if let version = model.updateReady {
            menu.addItem(item(Copy.text("menu.item.updateReady", ["version": version]), #selector(installUpdate)))
        } else if updater != nil {
            menu.addItem(item(Copy.text("menu.item.checkUpdates"), #selector(checkForUpdates)))
        }
        menu.addItem(item(Copy.text("menu.item.quit"), #selector(quit), key: "q"))
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    /// "Your Hiy $12.34", or "Your Hiy ••••" while hidden, or "Your Hiy" alone before the first read.
    static func balanceMenuTitle(_ model: AppModel) -> String {
        let label = Copy.text("balance.header.label")
        guard let amount = model.balanceView.amount else { return label }
        return "\(label)  \(BalanceFormat.amount(amount, hidden: model.balanceHidden))"
    }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    @objc private func newConversation() { showPopover(); model.push(.info(Copy.text("menu.item.hiyve.title"))) }
    @objc private func search() { showPopover(); model.push(.info(Copy.text("home.toolbar.search"))) }
    @objc private func openHiy() { showPopover() }
    @objc private func openSettings() { showPopover(); model.push(.settings) }
    @objc private func installUpdate() { model.installUpdate() }
    @objc private func checkForUpdates() { model.onCheckForUpdates?() }
    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func openConversation(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let conversation = model.conversations.first(where: { $0.id == id }) else { return }
        model.select(conversation)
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
    /// False as soon as the panel starts to close, not when its shrinking ends.
    var isPanelShown: Bool { panel.isVisible && !isClosing }
    var statusItemForTesting: NSStatusItem { statusItem }
    var windowForTesting: NSWindow? { window }
}

/// How the panel moves (D-044), read from the reference app's dropdown: it grows from a small rectangle in about a
/// quarter of a second, fast at first and easing out, and shrinks back faster than it grew.
enum Motion {
    static let open: TimeInterval = 0.24
    static let close: TimeInterval = 0.16
    static let resize: TimeInterval = 0.2
    /// With reduced motion the panel only fades.
    static let fade: TimeInterval = 0.12
    static var openCurve: CAMediaTimingFunction { CAMediaTimingFunction(controlPoints: 0.2, 0.9, 0.3, 1) }
    static var closeCurve: CAMediaTimingFunction { CAMediaTimingFunction(controlPoints: 0.4, 0, 1, 1) }
}
#endif
