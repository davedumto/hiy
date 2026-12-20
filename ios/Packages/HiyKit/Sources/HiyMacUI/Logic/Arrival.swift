import Foundation
import HiyCore
import UserNotifications

/// Something that reached this wallet while the app was running: a hiy (money that landed, or one waiting to be accepted)
/// or an ask. The chime and the notification are made from this.
public struct Arrival: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case hiy, ask }
    public let kind: Kind
    public let name: String
    /// Already formatted, for example "$12.00".
    public let amount: String
    public let reason: String

    public init(kind: Kind, name: String, amount: String, reason: String) {
        self.kind = kind
        self.name = name
        self.amount = amount
        self.reason = reason
    }

    /// "Kemi hiy'd you $12.00" or "Kemi asked you for $12.00".
    public var title: String {
        Copy.text(kind == .hiy ? "notify.hiy.title" : "notify.ask.title", ["name": name, "amount": amount])
    }

    /// The reason the sender wrote, or a short line when there is none.
    public var body: String {
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? Copy.text("notify.hiy.bodyNoReason") : trimmed
    }
}

/// Shows an arrival as a macOS notification. The real one asks the system; tests use a recorder.
public protocol ArrivalNotifier: Sendable {
    /// Asks for permission if the person has never been asked. The system shows its question once, ever.
    @MainActor func requestPermissionIfNeeded() async
    /// Posts the notification when it is allowed. Do Not Disturb and Focus are the system's to apply.
    @MainActor func notify(_ arrival: Arrival) async
}

/// The system's notification centre. No push service: the notification is made by the app itself, while it runs.
@MainActor
public final class SystemNotifier: NSObject, ArrivalNotifier, UNUserNotificationCenterDelegate {
    /// Called when the person clicks a notification: the app opens its popover.
    public var onOpen: (@MainActor () -> Void)?
    /// The system's centre, or nil when this process is not an app bundle (a test run has none, and asking for the centre there
    /// stops the process).
    private let center: UNUserNotificationCenter?

    public override init() {
        center = Bundle.main.bundleURL.pathExtension == "app" ? UNUserNotificationCenter.current() : nil
        super.init()
        center?.delegate = self
    }

    public func requestPermissionIfNeeded() async {
        guard let center, await center.notificationSettings().authorizationStatus == .notDetermined else { return }
        // Alert only: the app plays its own soft chime, so the notification itself is silent and nothing sounds twice.
        _ = try? await center.requestAuthorization(options: [.alert])
    }

    public func notify(_ arrival: Arrival) async {
        guard let center else { return }
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = arrival.title
        content.body = arrival.body
        content.sound = nil
        try? await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        Task { @MainActor in self.onOpen?() }
        completionHandler()
    }
}
