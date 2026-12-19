import Foundation

struct AuthenticatorFlags: OptionSet, Equatable {
    let rawValue: UInt8

    static let userPresent = AuthenticatorFlags(rawValue: 0x01)
    static let userVerified = AuthenticatorFlags(rawValue: 0x04)
    static let backupEligible = AuthenticatorFlags(rawValue: 0x08)
    static let backupState = AuthenticatorFlags(rawValue: 0x10)
    static let attestedCredentialData = AuthenticatorFlags(rawValue: 0x40)
    static let extensionData = AuthenticatorFlags(rawValue: 0x80)
}

struct AttestedCredentialData: Equatable {
    let aaguid: Data
    let credentialID: Data
    let publicKey: COSEP256Key
}

enum AuthenticatorDataError: Error, Equatable {
    case tooShort(Int)
    case truncatedCredentialData
    case credentialIDLength(Int)
    case cbor(CBORError)
    case cose(COSEError)
    case trailingBytes(Int)
}

/// WebAuthn authenticator data (https://www.w3.org/TR/webauthn-2/#sctn-authenticator-data):
/// rpIdHash (32) | flags (1) | signCount (4, big-endian) | [attested credential data] | [extensions].
struct AuthenticatorData: Equatable {
    static let minimumLength = 37
    /// WebAuthn limits credential IDs to 1023 bytes.
    static let maximumCredentialIDLength = 1023

    let rpIDHash: Data
    let flags: AuthenticatorFlags
    let signCount: UInt32
    let attestedCredential: AttestedCredentialData?

    init(parsing data: Data) throws {
        let bytes = [UInt8](data)
        guard bytes.count >= Self.minimumLength else { throw AuthenticatorDataError.tooShort(bytes.count) }

        rpIDHash = Data(bytes[0..<32])
        flags = AuthenticatorFlags(rawValue: bytes[32])
        signCount = bytes[33..<37].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }

        var offset = Self.minimumLength
        var credential: AttestedCredentialData?

        if flags.contains(.attestedCredentialData) {
            // aaguid (16) + credentialIdLength (2)
            guard bytes.count >= offset + 18 else { throw AuthenticatorDataError.truncatedCredentialData }
            let aaguid = Data(bytes[offset..<offset + 16])
            offset += 16
            let idLength = Int(bytes[offset]) << 8 | Int(bytes[offset + 1])
            offset += 2
            guard idLength > 0, idLength <= Self.maximumCredentialIDLength else {
                throw AuthenticatorDataError.credentialIDLength(idLength)
            }
            guard bytes.count >= offset + idLength else { throw AuthenticatorDataError.truncatedCredentialData }
            let credentialID = Data(bytes[offset..<offset + idLength])
            offset += idLength

            let (keyValue, consumed) = try Self.decodeFirst(Data(bytes[offset...]))
            offset += consumed
            do {
                credential = AttestedCredentialData(
                    aaguid: aaguid,
                    credentialID: credentialID,
                    publicKey: try COSEP256Key(cbor: keyValue)
                )
            } catch let error as COSEError {
                throw AuthenticatorDataError.cose(error)
            }
        }

        if flags.contains(.extensionData) {
            let (_, consumed) = try Self.decodeFirst(Data(bytes[offset...]))
            offset += consumed
        }

        guard offset == bytes.count else { throw AuthenticatorDataError.trailingBytes(bytes.count - offset) }
        attestedCredential = credential
    }

    private static func decodeFirst(_ data: Data) throws -> (value: CBORValue, consumed: Int) {
        do {
            return try CBORDecoder.decodeFirst(data)
        } catch let error as CBORError {
            throw AuthenticatorDataError.cbor(error)
        }
    }
}
