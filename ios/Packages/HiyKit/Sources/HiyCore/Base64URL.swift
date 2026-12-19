import Foundation

public enum Base64URLError: Error, Equatable {
    case invalidCharacter
    case invalidLength
    case nonCanonical
}

/// base64url without padding (RFC 4648 section 5). WebAuthn challenges and credential IDs use this form.
public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Strict: rejects padding, the standard alphabet, whitespace, and non-canonical trailing bits.
    public static func decode(_ text: String) throws -> Data {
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
