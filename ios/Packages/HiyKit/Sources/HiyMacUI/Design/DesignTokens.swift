import Foundation

public enum DesignTokenError: Error, Equatable, Sendable {
    case resourceMissing
    case malformed(String)
    case missing(String)
    case unparseableColor(String)
    case unparseableGradient(String)
}

/// `tokens/colors.json` from the design assets, parsed at run time. Every colour, radius, type size and the
/// tap target in the Mac UI comes from here and nowhere else, so a change in the design file reaches the
/// app by copying one file. A test fails if the bundled copy drifts from `Hiy-design-assets/tokens`.
public struct DesignTokens: Sendable {
    public struct RGBA: Equatable, Sendable {
        public let red: Double
        public let green: Double
        public let blue: Double
        public let alpha: Double
    }

    public struct GradientStop: Equatable, Sendable {
        public let color: RGBA
        /// 0...1 from the top.
        public let location: Double
    }

    private struct Raw: Decodable {
        let surface: [String: String]
        let text: [String: String]
        let action: [String: String]
        let avatarTints: [String: String]
        let radius: [String: Double]
        let type: TypeTokens
        let minimumTapTarget: Double

        struct TypeTokens: Decodable {
            let sizes: [String: Double]
            let weights: [String: Double]
        }
    }

    private let raw: Raw

    public init(json: Data) throws {
        do { raw = try JSONDecoder().decode(Raw.self, from: json) } catch {
            throw DesignTokenError.malformed(String(describing: error))
        }
    }

    /// The copy of `colors.json` bundled with this module.
    public static func bundled() throws -> DesignTokens {
        guard let url = Bundle.module.url(forResource: "colors", withExtension: "json"),
              let data = try? Data(contentsOf: url)
        else { throw DesignTokenError.resourceMissing }
        return try DesignTokens(json: data)
    }

    // MARK: Lookup

    public func surface(_ key: String) throws -> RGBA { try Self.color(raw.surface[key], "surface.\(key)") }
    public func text(_ key: String) throws -> RGBA { try Self.color(raw.text[key], "text.\(key)") }
    public func action(_ key: String) throws -> RGBA { try Self.color(raw.action[key], "action.\(key)") }
    public func avatarTint(_ key: String) throws -> RGBA { try Self.color(raw.avatarTints[key], "avatarTints.\(key)") }

    public func surfaceGradient(_ key: String) throws -> [GradientStop] {
        guard let text = raw.surface[key] else { throw DesignTokenError.missing("surface.\(key)") }
        return try Self.parseGradient(text)
    }

    public func radius(_ key: String) throws -> Double { try Self.number(raw.radius[key], "radius.\(key)") }
    public func size(_ key: String) throws -> Double { try Self.number(raw.type.sizes[key], "type.sizes.\(key)") }
    public func weight(_ key: String) throws -> Double { try Self.number(raw.type.weights[key], "type.weights.\(key)") }
    public var minimumTapTarget: Double { raw.minimumTapTarget }

    /// Every key of every group, so a test can prove each one parses.
    public var allColorValues: [String: String] {
        var all = [String: String]()
        for (k, v) in raw.surface { all["surface.\(k)"] = v }
        for (k, v) in raw.text { all["text.\(k)"] = v }
        for (k, v) in raw.action { all["action.\(k)"] = v }
        return all
    }

    private static func color(_ text: String?, _ path: String) throws -> RGBA {
        guard let text else { throw DesignTokenError.missing(path) }
        return try parseColor(text)
    }

    private static func number(_ value: Double?, _ path: String) throws -> Double {
        guard let value else { throw DesignTokenError.missing(path) }
        return value
    }

    // MARK: Parsing

    /// `#RRGGBB` or `rgba(r,g,b,a)` with r, g, b in 0...255 and a in 0...1.
    public static func parseColor(_ text: String) throws -> RGBA {
        let value = text.trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("#") {
            let hex = value.dropFirst()
            guard hex.count == 6, let n = UInt32(hex, radix: 16) else { throw DesignTokenError.unparseableColor(text) }
            return RGBA(
                red: Double((n >> 16) & 0xFF) / 255, green: Double((n >> 8) & 0xFF) / 255, blue: Double(n & 0xFF) / 255, alpha: 1)
        }
        if value.hasPrefix("rgba("), value.hasSuffix(")") {
            let parts = value.dropFirst(5).dropLast().split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
            guard parts.count == 4, let r = parts[0], let g = parts[1], let b = parts[2], let a = parts[3],
                  (0...255).contains(r), (0...255).contains(g), (0...255).contains(b), (0...1).contains(a)
            else { throw DesignTokenError.unparseableColor(text) }
            return RGBA(red: r / 255, green: g / 255, blue: b / 255, alpha: a)
        }
        throw DesignTokenError.unparseableColor(text)
    }

    /// `linear-gradient(180deg, #252527 0%, #2E2E31 55%, #434347 100%)`. Only the vertical (180deg) form is
    /// used by the design; any other angle is refused rather than drawn wrong.
    public static func parseGradient(_ text: String) throws -> [GradientStop] {
        let value = text.trimmingCharacters(in: .whitespaces)
        guard value.hasPrefix("linear-gradient("), value.hasSuffix(")") else { throw DesignTokenError.unparseableGradient(text) }
        let inner = value.dropFirst("linear-gradient(".count).dropLast()
        let parts = inner.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        guard parts.count >= 3, parts[0] == "180deg" else { throw DesignTokenError.unparseableGradient(text) }
        var stops = [GradientStop]()
        for part in parts.dropFirst() {
            let pieces = part.split(separator: " ")
            guard pieces.count == 2, pieces[1].hasSuffix("%"), let percent = Double(pieces[1].dropLast()), (0...100).contains(percent)
            else { throw DesignTokenError.unparseableGradient(text) }
            stops.append(GradientStop(color: try parseColor(String(pieces[0])), location: percent / 100))
        }
        guard stops.map(\.location) == stops.map(\.location).sorted() else { throw DesignTokenError.unparseableGradient(text) }
        return stops
    }
}
