import AppKit
import Sparkle

/// What the menu bar controller needs from the thing that keeps the app up to date.
@MainActor
public protocol Updating: AnyObject {
    /// Told the version of an update that is downloaded and checked and will install when the app next quits.
    var onUpdateReady: (@MainActor (String) -> Void)? { get set }
    /// "Check for Updates…": asks now and says the answer on screen.
    func checkForUpdates()
    /// Quits, installs the update that is ready and opens the new version.
    func installReadyUpdate()
}

/// Automatic updates with Sparkle (D-102). An update is downloaded in the background and installed when the app quits, never in
/// the middle of something. It is accepted only if it is signed with the private half of the key whose public half is in
/// the Info.plist (`SUPublicEDKey`), so a feed alone cannot push code to the app. `defaults write app.hiy.mac HIYUpdateFeedURL <url>`
/// points a copy at another feed, which is how an update is tried on this Mac before it is published.
@MainActor
public final class SparkleUpdater: NSObject, Updating, SPUUpdaterDelegate {
    public var onUpdateReady: (@MainActor (String) -> Void)?
    private var installNow: (() -> Void)?
    private var controller: SPUStandardUpdaterController?

    public override init() {
        super.init()
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
    }

    public func checkForUpdates() { controller?.checkForUpdates(nil) }

    public func installReadyUpdate() { installNow?() }

    public func feedURLString(for updater: SPUUpdater) -> String? {
        UserDefaults.standard.string(forKey: "HIYUpdateFeedURL")
    }

    public func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
        installNow = immediateInstallHandler
        onUpdateReady?(item.displayVersionString)
        return true
    }
}
