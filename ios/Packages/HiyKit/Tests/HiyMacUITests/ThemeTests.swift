import XCTest
import HiyTestSupport
@testable import HiyMacUI

final class ThemeTests: XCTestCase {
    func testEveryTokenTheModuleReadsResolves() {
        Theme.touchEverything()
    }

    func testEveryColourInTheFileParses() throws {
        let tokens = try DesignTokens.bundled()
        // The one value that is a gradient and the Apple system-sheet blue are not plain colours.
        let plain = tokens.allColorValues.filter { !$0.value.hasPrefix("linear-gradient") && !$0.key.contains("appleSystemBlue") }
        XCTAssertGreaterThan(plain.count, 20)
        for (key, value) in plain { XCTAssertNoThrow(try DesignTokens.parseColor(value), key) }
    }

    func testParsesHexAndRGBA() throws {
        let hex = try DesignTokens.parseColor("#F2F2F7")
        XCTAssertEqual(hex.red, 242.0 / 255, accuracy: 1e-9)
        XCTAssertEqual(hex.alpha, 1)
        let rgba = try DesignTokens.parseColor("rgba(255,255,255,0.12)")
        XCTAssertEqual(rgba.alpha, 0.12, accuracy: 1e-9)
        XCTAssertEqual(rgba.red, 1)
    }

    func testRejectsBadColours() {
        for bad in ["", "#FFF", "#GGGGGG", "rgba(1,2,3)", "rgba(256,0,0,1)", "rgba(0,0,0,1.5)", "red", "transparent, 1.5px ring rgba(255,255,255,0.4)"] {
            XCTAssertThrowsError(try DesignTokens.parseColor(bad), bad)
        }
    }

    func testPopoverGradientHasTheThreeDesignStops() throws {
        let stops = try DesignTokens.bundled().surfaceGradient("menuBarPopover")
        XCTAssertEqual(stops.map(\.location), [0, 0.55, 1])
        XCTAssertEqual(stops.first?.color, try DesignTokens.parseColor("#252527"))
        XCTAssertEqual(stops.last?.color, try DesignTokens.parseColor("#434347"))
    }

    func testGradientRefusesOtherAnglesAndUnorderedStops() {
        XCTAssertThrowsError(try DesignTokens.parseGradient("linear-gradient(90deg, #000000 0%, #FFFFFF 100%, #000000 100%)"))
        XCTAssertThrowsError(try DesignTokens.parseGradient("linear-gradient(180deg, #000000 50%, #FFFFFF 10%)"))
        XCTAssertThrowsError(try DesignTokens.parseGradient("#000000"))
    }

    func testNumbersFromTheDesign() throws {
        let t = try DesignTokens.bundled()
        XCTAssertEqual(try t.radius("popover"), 40)
        XCTAssertEqual(try t.size("amountLarge"), 50)
        XCTAssertEqual(try t.weight("wordmark"), 800)
        XCTAssertEqual(t.minimumTapTarget, 44)
    }

    func testMissingTokenIsAnErrorNotADefault() throws {
        let t = try DesignTokens.bundled()
        XCTAssertThrowsError(try t.surface("nope")) { XCTAssertEqual($0 as? DesignTokenError, .missing("surface.nope")) }
        XCTAssertThrowsError(try DesignTokens(json: Data("{}".utf8)))
    }

    func testCSSWeightsMapToSwiftUIWeights() {
        XCTAssertEqual(Theme.fontWeight(600), .semibold)
        XCTAssertEqual(Theme.fontWeight(700), .bold)
        XCTAssertEqual(Theme.fontWeight(800), .heavy)
    }

    /// The bundled copy must be byte-identical to the design file. Skipped where the design folder is absent.
    func testBundledTokensMatchTheDesignAssets() throws {
        let design = try RepoFiles.repoFile("Hiy-design-assets/tokens/colors.json")
        try XCTSkipUnless(FileManager.default.fileExists(atPath: design.path), "Hiy-design-assets is not checked out")
        let bundled = try XCTUnwrap(Bundle.module.url(forResource: "colors", withExtension: "json"))
        XCTAssertEqual(try Data(contentsOf: bundled), try Data(contentsOf: design), "copy Hiy-design-assets/tokens/colors.json again")
    }

    func testNoHardCodedColoursInTheMacUISources() throws {
        // Colours come from tokens. A literal `Color(red:` / `.white` / `Color.black` in a view is a design drift.
        let banned = ["Color(red:", "Color(.sRGB", "Color.white", "Color.black", ".foregroundStyle(.white", ".foregroundStyle(.black", "NSColor(red"]
        for file in try RepoFiles.sourceFiles(ofModule: "HiyMacUI") where file.lastPathComponent != "Theme.swift" {
            let text = try String(contentsOf: file, encoding: .utf8)
            for token in banned { XCTAssertFalse(text.contains(token), "\(file.lastPathComponent) has \(token)") }
        }
    }
}
