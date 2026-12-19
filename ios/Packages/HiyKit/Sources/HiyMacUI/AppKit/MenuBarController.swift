#if canImport(AppKit)
import AppKit
import Network
import SwiftUI

/// The menu bar side of the app: the status item, the popover (360 x 652), the expanded window (640 x 752) and the
/// menu from frame M1. Left click opens or closes the popover; right click (or control click) opens the menu.
///
/// The popover and the window are two views of one `AppModel`. Both hosting controllers are created once and
/// kept, so opening the popover is a `show`, not a rebuild. Nothing here runs on a timer.
@MainActor
public final class MenuBarController: NSObject, NSPopoverDelegate, NSWindowDelegate {
    private let model: AppModel
    private let statusItem: NSStatusItem
    private let popover = NSPopover()
    private var window: NSWindow?
    private let pathMonitor = NWPathMonitor()
    /// Set while the window is closed by its own close button, so collapsing does not also pop the popover open.
    private var closingFromWindowButton = false

    public init(model: AppModel) {
        self.model = model
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()

        configureStatusItem()
        popover.behavior = .transient
        popover.animates = true
        popover.delegate = self
        popover.contentSize = PopoverRootView.size
        let host = NSHostingController(rootView: PopoverRootView(model: model))
        host.sizingOptions = []
        popover.contentViewController = host
        popover.contentSize = PopoverRootView.size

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

    // MARK: Popover

    public func togglePopover() {
        if popover.isShown { popover.performClose(nil) } else { showPopover() }
    }

    public func showPopover() {
        guard !model.isExpanded, let button = statusItem.button else { return }
        model.refreshBalance()
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        // An accessory app is not active by default, and a text field in an inactive window takes no typing.
        NSApp.activate(ignoringOtherApps: true)
        popover.contentViewController?.view.window?.makeKey()
    }

    // MARK: Expanded window

    private func expandedChanged(_ expanded: Bool) {
        if expanded {
            popover.performClose(nil)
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
        window.appearance = NSAppearance(named: .darkAqua)
        let host = NSHostingController(rootView: ExpandedRootView(model: model))
        host.sizingOptions = []
        window.contentViewController = host
        // After the controller: attaching it resets the window to the controller's own size.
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
        for channel in SampleData.channels {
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
        guard let id = sender.representedObject as? String, let channel = SampleData.channels.first(where: { $0.id == id }) else { return }
        model.sampleDataOn = true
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

    var popoverForTesting: NSPopover { popover }
    var statusItemForTesting: NSStatusItem { statusItem }
    var windowForTesting: NSWindow? { window }
}
#endif
