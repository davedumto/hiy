import SwiftUI

/// What a screen reports to the popover about its own height (D-044). The last screen to report wins; a screen that does
/// not report leaves it `nil` and the popover keeps its full height.
struct WantedContentHeightKey: PreferenceKey {
    static let defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) { value = nextValue() ?? value }
}

/// The three heights a conversation needs: the whole screen, the scrolling area, and what the scrolling area holds. What
/// is not scrolling (header, composer, banners) is the first minus the second, so the screen asks for that plus the third.
struct ThreadMetrics: Equatable {
    var total: CGFloat?
    var viewport: CGFloat?
    var content: CGFloat?

    var wantedHeight: CGFloat? {
        guard let total, let viewport, let content, total >= viewport else { return nil }
        return total - viewport + content
    }
}

struct ThreadMetricsKey: PreferenceKey {
    static let defaultValue = ThreadMetrics()
    static func reduce(value: inout ThreadMetrics, nextValue: () -> ThreadMetrics) {
        let next = nextValue()
        value.total = next.total ?? value.total
        value.viewport = next.viewport ?? value.viewport
        value.content = next.content ?? value.content
    }
}

extension View {
    /// Reports this view's height as `part` of a conversation's metrics.
    func reportsHeight(as part: WritableKeyPath<ThreadMetrics, CGFloat?>) -> some View {
        background(GeometryReader { proxy in
            Color.clear.preference(key: ThreadMetricsKey.self, value: { var m = ThreadMetrics(); m[keyPath: part] = proxy.size.height; return m }())
        })
    }

    /// Reports the height this view would have if nothing stretched it, for a screen made of a stack with spacers.
    func reportsNaturalHeight() -> some View {
        background(alignment: .top) {
            fixedSize(horizontal: false, vertical: true).hidden().accessibilityHidden(true).allowsHitTesting(false)
                .background(GeometryReader { proxy in Color.clear.preference(key: WantedContentHeightKey.self, value: proxy.size.height) })
        }
    }
}
