import AppKit
import SwiftUI
import XCTest
@testable import HiyMacUI

@MainActor
final class HiyIconTests: XCTestCase {
    func testEveryIconFileLoadsAsAnImage() {
        XCTAssertEqual(HiyIcon.allCases.count, 17)
        for icon in HiyIcon.allCases {
            XCTAssertNotNil(icon.url, icon.rawValue)
            let image = icon.image
            XCTAssertNotNil(image, icon.rawValue)
            XCTAssertGreaterThan(image?.size.width ?? 0, 0, icon.rawValue)
        }
    }

    func testOnlyTheStrokeIconsAreTemplates() {
        for icon in HiyIcon.allCases {
            XCTAssertEqual(icon.image?.isTemplate, icon != .appIcon && icon != .wordmark, icon.rawValue)
        }
    }

    /// Renders an icon tinted with a colour and returns the colour of the most opaque pixel.
    private func rendered(_ icon: HiyIcon, tint: Color) throws -> NSColor {
        let renderer = ImageRenderer(content: IconView(icon, size: 48).foregroundStyle(tint))
        renderer.scale = 1
        let cg = try XCTUnwrap(renderer.cgImage)
        let rep = NSBitmapImageRep(cgImage: cg)
        var best: NSColor?
        for y in 0..<rep.pixelsHigh { for x in 0..<rep.pixelsWide {
            guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
            if c.alphaComponent > (best?.alphaComponent ?? 0) { best = c }
        } }
        return try XCTUnwrap(best)
    }

    /// The point of `currentColor`: the icon takes the colour it is given, and is not black.
    func testStrokeIconsTakeTheForegroundColour() throws {
        let pixel = try rendered(.check, tint: Color(.sRGB, red: 242.0 / 255, green: 242.0 / 255, blue: 247.0 / 255))
        XCTAssertGreaterThan(pixel.alphaComponent, 0.5, "the icon drew nothing")
        XCTAssertEqual(pixel.redComponent, 242.0 / 255, accuracy: 0.03)
        XCTAssertEqual(pixel.greenComponent, 242.0 / 255, accuracy: 0.03)
        let other = try rendered(.check, tint: Theme.Action.error)
        XCTAssertEqual(other.redComponent, 229.0 / 255, accuracy: 0.03)
        // Wider: the renderer converts colour spaces, which moves the low conversations by a few percent.
        XCTAssertEqual(other.blueComponent, 77.0 / 255, accuracy: 0.09)
    }
}
