import HiyTestSupport
import XCTest

/// SPEC 8: money is Int64 base units, never a floating-point or decimal type. This scans the
/// production sources of every HiyKit module (comments excluded) so a stray `Double` fails the build.
final class SourceLintTests: XCTestCase {
    private static let modules = ["HiyCore", "HiyPasskey", "HiyStellar"]
    private static let forbidden = try! NSRegularExpression(
        pattern: #"\b(Double|Float|Float16|Float32|Float64|Float80|CGFloat|Decimal|NSDecimalNumber|NSNumber)\b"#)

    func testNoFloatingPointTypesInAnyModule() throws {
        var offenders = [String]()
        var scanned = 0
        for module in Self.modules {
            for file in try RepoFiles.sourceFiles(ofModule: module) {
                scanned += 1
                let text = try String(contentsOf: file, encoding: .utf8)
                for (index, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
                    let code = line.range(of: "//").map { String(line[..<$0.lowerBound]) } ?? String(line)
                    let range = NSRange(code.startIndex..., in: code)
                    if Self.forbidden.firstMatch(in: code, range: range) != nil {
                        offenders.append("\(file.lastPathComponent):\(index + 1): \(line.trimmingCharacters(in: .whitespaces))")
                    }
                }
            }
        }
        XCTAssertGreaterThan(scanned, 10, "the lint must actually find the sources")
        XCTAssertEqual(offenders, [])
    }
}
