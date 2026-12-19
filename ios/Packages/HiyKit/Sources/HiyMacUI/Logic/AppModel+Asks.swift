import Foundation

extension AppModel {
    /// Asks are built in a later part (P5). Until then the Ask button is not shown.
    public var asksEnabled: Bool { false }

    func beginAsk(from person: Person) {}
}
