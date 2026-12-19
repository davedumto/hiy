import Foundation

/// Stellar StrKey: `version (1) || payload (32) || CRC16-XModem (2, little-endian)`, base32 (RFC 4648,
/// upper case, no padding). Only the two address kinds a Hiy payment can name are supported.
///
/// 35 bytes encode to exactly 56 characters with no spare bits, so there is no non-canonical form.
enum StrKey {
    static let encodedLength = 56
    static let payloadLength = 32

    /// The version byte is `type << 3`: G = 6, C = 2 (SEP-23). S = 18 is a secret seed.
    static let accountVersion: UInt8 = 6 << 3
    static let contractVersion: UInt8 = 2 << 3
    static let secretSeedVersion: UInt8 = 18 << 3

    private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".utf8)

    static func encode(version: UInt8, payload: Data) -> String {
        precondition(payload.count == payloadLength, "StrKey payload must be 32 bytes")
        var bytes = [version] + [UInt8](payload)
        let checksum = crc16(bytes)
        bytes.append(UInt8(checksum & 0xff))
        bytes.append(UInt8(checksum >> 8))

        var out = [UInt8]()
        out.reserveCapacity(encodedLength)
        var buffer: UInt32 = 0
        var bits = 0
        for byte in bytes {
            buffer = buffer << 8 | UInt32(byte)
            bits += 8
            while bits >= 5 {
                out.append(alphabet[Int(buffer >> UInt32(bits - 5)) & 0x1f])
                bits -= 5
            }
        }
        // 35 bytes = 280 bits = 56 groups of 5: nothing is left over.
        precondition(bits == 0 && out.count == encodedLength)
        return String(decoding: out, as: UTF8.self)
    }

    /// Validates length, alphabet and checksum. The caller decides which version bytes it accepts.
    static func decode(_ text: String) throws -> (version: UInt8, payload: Data) {
        let characters = Array(text.utf8)
        guard !characters.isEmpty else { throw StellarAddressError.empty }
        guard characters.count == encodedLength else { throw StellarAddressError.wrongLength(characters.count) }

        var bytes = [UInt8]()
        bytes.reserveCapacity(35)
        var buffer: UInt32 = 0
        var bits = 0
        for character in characters {
            guard let value = alphabet.firstIndex(of: character) else { throw StellarAddressError.invalidCharacter }
            buffer = buffer << 5 | UInt32(value)
            bits += 5
            if bits >= 8 {
                bytes.append(UInt8((buffer >> UInt32(bits - 8)) & 0xff))
                bits -= 8
            }
        }
        precondition(bits == 0 && bytes.count == 35)

        let body = Array(bytes[0..<33])
        let storedChecksum = UInt16(bytes[33]) | UInt16(bytes[34]) << 8
        guard crc16(body) == storedChecksum else { throw StellarAddressError.invalidChecksum }
        return (body[0], Data(body[1...]))
    }

    /// CRC-16/XMODEM: polynomial 0x1021, initial value 0, no reflection, no final xor.
    static func crc16(_ bytes: [UInt8]) -> UInt16 {
        var crc: UInt16 = 0
        for byte in bytes {
            crc ^= UInt16(byte) << 8
            for _ in 0..<8 {
                crc = crc & 0x8000 != 0 ? crc << 1 ^ 0x1021 : crc << 1
            }
        }
        return crc
    }
}
