import Foundation

/// Finds files of the monorepo from a test, so tests read the real golden vectors and deployments
/// file instead of keeping copies that could drift.
public enum RepoFiles {
    public struct NotFound: Error, CustomStringConvertible {
        public let marker: String
        public var description: String { "no parent directory contains \(marker)" }
    }

    /// The nearest ancestor of this source file that contains `marker` (a relative path).
    private static func ancestor(containing marker: String, from file: String = #filePath) throws -> URL {
        var directory = URL(fileURLWithPath: file).deletingLastPathComponent()
        while directory.path != "/" {
            if FileManager.default.fileExists(atPath: directory.appendingPathComponent(marker).path) { return directory }
            directory.deleteLastPathComponent()
        }
        throw NotFound(marker: marker)
    }

    /// The monorepo root: the directory holding `docs/vectors/auth-digest.json`.
    public static func repoRoot() throws -> URL { try ancestor(containing: "docs/vectors/auth-digest.json") }

    /// The HiyKit package directory (the one with `Package.swift`).
    public static func packageRoot() throws -> URL { try ancestor(containing: "Package.swift") }

    public static func repoFile(_ relativePath: String) throws -> URL {
        try repoRoot().appendingPathComponent(relativePath)
    }

    /// Every `.swift` file under `Sources/<module>` of the package.
    public static func sourceFiles(ofModule module: String) throws -> [URL] {
        let directory = try packageRoot().appendingPathComponent("Sources/\(module)")
        let enumerator = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)
        return (enumerator?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
    }
}

/// The golden vectors, loaded as JSON. `docs/vectors/auth-digest.json`.
public struct AuthDigestVector: Sendable {
    public let root: [String: any Sendable]

    public init() throws {
        let data = try Data(contentsOf: RepoFiles.repoFile("docs/vectors/auth-digest.json"))
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: any Sendable] else {
            throw NotFound(marker: "a JSON object at the top of auth-digest.json")
        }
        root = object
    }

    private struct NotFound: Error, CustomStringConvertible {
        let marker: String
        var description: String { marker }
    }

    private func leaf(_ path: String) throws -> any Sendable {
        var current: any Sendable = root
        for key in path.split(separator: ".") {
            guard let dictionary = current as? [String: any Sendable], let next = dictionary[String(key)] else {
                throw NotFound(marker: "vector path \(path)")
            }
            current = next
        }
        return current
    }

    /// A string leaf at a dotted path, e.g. `"steps.4_authDigest"` or `"inputs.transfer.to"`.
    public func string(_ path: String) throws -> String {
        guard let text = try leaf(path) as? String else { throw NotFound(marker: "vector path \(path) is not a string") }
        return text
    }

    public func int(_ path: String) throws -> Int {
        guard let number = try leaf(path) as? Int else { throw NotFound(marker: "vector path \(path) is not an integer") }
        return number
    }

    public func ints(_ path: String) throws -> [Int] {
        guard let numbers = try leaf(path) as? [Int] else { throw NotFound(marker: "vector path \(path) is not an integer array") }
        return numbers
    }
}
