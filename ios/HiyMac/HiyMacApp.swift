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

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let model = try MacEnvironment.makeModel()
            controller = MenuBarController(model: model)
            // Debug aid for screenshots and tests: open the popover straight away.
            if ProcessInfo.processInfo.environment["HIY_OPEN_POPOVER"] == "1" { controller?.showPopover() }
        } catch {
            NSLog("Hiy could not start: \(error)")
            NSApp.terminate(nil)
        }
    }
}
