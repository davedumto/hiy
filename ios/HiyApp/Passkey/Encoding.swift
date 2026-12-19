import Foundation

enum HexError: Error, Equatable {
    case oddLength
    case invalidCharacter
}

extension Data {
    /// Lowercase hex with no separators.
    var hexString: String {
        let digits = Array("0123456789abcdef")
        var out = ""
        out.reserveCapacity(count * 2)
        for byte in self {
            out.append(digits[Int(byte >> 4)])
            out.append(digits[Int(byte & 0x0f)])
        }
        return out
    }

    init(hexString: String) throws {
        let chars = Array(hexString.utf8)
        guard chars.count % 2 == 0 else { throw HexError.oddLength }
        var bytes = [UInt8]()
        bytes.reserveCapacity(chars.count / 2)
        var index = 0
        while index < chars.count {
            guard let high = Self.nibble(chars[index]), let low = Self.nibble(chars[index + 1]) else {
                throw HexError.invalidCharacter
            }
            bytes.append(high << 4 | low)
            index += 2
        }
        self.init(bytes)
    }

    private static func nibble(_ char: UInt8) -> UInt8? {
        switch char {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return char - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return char - UInt8(ascii: "a") + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"): return char - UInt8(ascii: "A") + 10
        default: return nil
        }
    }
}

enum Base64URLError: Error, Equatable {
    case invalidCharacter
    case invalidLength
    case nonCanonical
}

/// base64url without padding (RFC 4648 section 5). WebAuthn challenges and credential IDs use this form.
enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Strict: rejects padding, the standard alphabet, whitespace, and non-canonical trailing bits.
    static func decode(_ text: String) throws -> Data {
        var standard = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            switch scalar {
            case "A"..."Z", "a"..."z", "0"..."9": standard.append(scalar)
            case "-": standard.append("+")
            case "_": standard.append("/")
            default: throw Base64URLError.invalidCharacter
            }
        }
        var padded = String(standard)
        switch padded.unicodeScalars.count % 4 {
        case 0: break
        case 2: padded += "=="
        case 3: padded += "="
        default: throw Base64URLError.invalidLength
        }
        guard let data = Data(base64Encoded: padded) else { throw Base64URLError.invalidCharacter }
        guard encode(data) == text else { throw Base64URLError.nonCanonical }
        return data
    }
}
