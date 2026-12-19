import Foundation

/// The size of the menu bar dropdown (D-044). Width follows the reference app's dropdown (424 pt). Height follows what
/// the screen needs, between the reference app's 194 pt and the design's 652 pt.
public enum PopoverMetrics {
    public static let width: CGFloat = 424
    public static let minHeight: CGFloat = 194
    public static let maxHeight: CGFloat = 652

    /// Space the popover keeps above and below every screen (see `PopoverRootView`).
    public static let topMargin: CGFloat = 12
    public static let bottomMargin: CGFloat = 18

    /// The balance card that sits above every screen of the dropdown (`BalanceHeader`, compact), and the gap under it.
    public static let balanceCardHeight: CGFloat = 70
    public static let balanceCardGap: CGFloat = 8
    public static let balanceCardSpace = balanceCardHeight + balanceCardGap

    /// The height to give a screen that asks for `wanted` points of content. `nil` (a screen that does not measure itself,
    /// such as onboarding, a form or the settings) gets the full height. A screen that is only the margins plus a little
    /// still gets the floor, and a long conversation stops at the cap and scrolls.
    public static func height(forContent wanted: CGFloat?) -> CGFloat {
        guard let wanted, wanted.isFinite, wanted > 0 else { return maxHeight }
        return min(max((wanted + topMargin + bottomMargin).rounded(.up), minHeight), maxHeight)
    }

    /// The frame for a panel of `height`: same width, same top edge as `frame` (the panel grows and shrinks downwards).
    public static func frame(keepingTopOf frame: CGRect, height: CGFloat) -> CGRect {
        CGRect(x: frame.minX, y: frame.maxY - height, width: frame.width, height: height)
    }

    /// The small rectangle the panel grows from and shrinks to, a tenth of its size, centred under `anchorX` at its top edge.
    public static func collapsed(_ frame: CGRect, anchorX: CGFloat) -> CGRect {
        let scale: CGFloat = 0.1
        let size = CGSize(width: frame.width * scale, height: frame.height * scale)
        return CGRect(x: anchorX - size.width / 2, y: frame.maxY - size.height, width: size.width, height: size.height)
    }
}
