import AppKit
import HiyMacUI

/// Hiy for the Mac: a menu bar app. `LSUIElement` (Info.plist) keeps it out of the Dock, and the activation policy
/// below keeps it out of the app switcher. There is no main window; the status item opens the popover.
@main
enum HiyMacApp {
    @MainActor private static var delegate: AppDelegate?

    @MainActor
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        Self.delegate = delegate
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var controller: MenuBarController?
    private var model: AppModel?
    /// Links that arrived before the app finished starting (a click on a `hiy://` link launches it).
    private var earlyLinks: [URL] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let model = try MacEnvironment.makeModel()
            self.model = model
            controller = MenuBarController(model: model, updater: SparkleUpdater())
            for url in earlyLinks { handle(url) }
            earlyLinks = []
            // Debug aid for screenshots and tests: open the popover straight away.
            if ProcessInfo.processInfo.environment["HIY_OPEN_POPOVER"] == "1" { controller?.showPopover() }
        } catch {
            NSLog("Hiy could not start: \(error)")
            NSApp.terminate(nil)
        }
    }

    /// `hiy://` links (D-070): they open a screen, filled in. Nothing is sent without the person's own confirmation.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls { handle(url) }
    }

    private func handle(_ url: URL) {
        guard let model else { return earlyLinks.append(url) }
        guard DeepLink(url) != nil else { return }
        controller?.showPopover()
        Task { await model.open(url) }
    }
}
