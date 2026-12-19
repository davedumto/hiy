import Foundation

/// The words the app shows (D-051). One JSON file, `shared/copy/en.json`, holds every line for every platform;
/// a bundled copy of it sits in `Resources/copy-en.json` and a test fails if the two differ by one byte.
/// A key is `feature.screen.element` and names the screen that shows it (D-052).
public enum Copy {
    /// What the person uses to approve on this platform (D-057). Fills `{biometric}` unless a caller passes its own.
    #if os(macOS)
    public static let biometric = "Touch ID"
    #else
    public static let biometric = "Face ID"
    #endif

    public enum Failure: Error, Equatable, Sendable {
        case missingKey(String)
        case missingValue(key: String, placeholder: String)
    }

    /// The line for `key` with each `{placeholder}` replaced. A missing key or value is a programming error:
    /// it stops a debug build, and a release build shows the key so the mistake is visible and not a blank.
    public static func text(_ key: String, _ values: [String: String] = [:]) -> String {
        do {
            return try render(key, values)
        } catch {
            assertionFailure("Hiy copy: \(error)")
            return key
        }
    }

    /// Like `text` but throws instead of stopping. Tests use it for the error paths.
    static func render(_ key: String, _ values: [String: String]) throws -> String {
        guard let line = lines[key] else { throw Failure.missingKey(key) }
        var out = ""
        var rest = line[...]
        while let open = rest.firstIndex(of: "{") {
            out += rest[..<open]
            guard let close = rest[open...].firstIndex(of: "}") else { break }
            let name = String(rest[rest.index(after: open)..<close])
            guard let value = values[name] ?? (name == "biometric" ? biometric : nil) else {
                throw Failure.missingValue(key: key, placeholder: name)
            }
            out += value
            rest = rest[rest.index(after: close)...]
        }
        return out + rest
    }

    /// Every key, for tests and lints.
    public static var allKeys: [String] { lines.keys.sorted() }

    /// The names inside `{...}` in the line for `key`, in order.
    public static func placeholders(in key: String) -> [String] {
        guard let line = lines[key] else { return [] }
        var names: [String] = []
        var rest = line[...]
        while let open = rest.firstIndex(of: "{"), let close = rest[open...].firstIndex(of: "}") {
            names.append(String(rest[rest.index(after: open)..<close]))
            rest = rest[rest.index(after: close)...]
        }
        return names
    }

    private static let lines: [String: String] = {
        guard let url = Bundle.module.url(forResource: "copy-en", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let entries = try? JSONDecoder().decode([String: String].self, from: data)
        else { preconditionFailure("Hiy copy: copy-en.json is missing or is not a flat object of strings") }
        return entries
    }()
}
