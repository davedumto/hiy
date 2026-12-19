import CryptoKit
import Foundation
@testable import HiyPasskey
import HiyCore

/// Hand-assembled CBOR/WebAuthn bytes. Written independently of the decoder under test so a bug
/// in the decoder cannot hide behind a matching bug in the encoder.
enum Fixtures {
    // MARK: CBOR encoding (just enough for fixtures)

    static func head(major: UInt8, length: Int) -> Data {
        let base = major << 5
        switch length {
        case 0..<24: return Data([base | UInt8(length)])
        case 24..<256: return Data([base | 24, UInt8(length)])
        default: return Data([base | 25, UInt8(length >> 8), UInt8(length & 0xff)])
        }
    }

    static func bytes(_ data: Data) -> Data { head(major: 2, length: data.count) + data }
    static func text(_ string: String) -> Data { head(major: 3, length: string.utf8.count) + Data(string.utf8) }
    static func int(_ value: Int) -> Data {
        value >= 0 ? head(major: 0, length: value) : head(major: 1, length: -1 - value)
    }
    static func map(_ pairs: [(Data, Data)]) -> Data {
        head(major: 5, length: pairs.count) + pairs.reduce(Data()) { $0 + $1.0 + $1.1 }
    }

    // MARK: COSE / authenticator data / attestation object

    /// COSE_Key for ES256 as an authenticator emits it: {1: 2, 3: -7, -1: 1, -2: x, -3: y}.
    static func coseKey(x: Data, y: Data, kty: Int = 2, alg: Int = -7, crv: Int = 1) -> Data {
        map([
            (int(1), int(kty)),
            (int(3), int(alg)),
            (int(-1), int(crv)),
            (int(-2), bytes(x)),
            (int(-3), bytes(y)),
        ])
    }

    static func p256Point(_ key: P256.Signing.PrivateKey = P256.Signing.PrivateKey()) -> (x: Data, y: Data) {
        let raw = key.publicKey.x963Representation // 0x04 || x || y
        return (raw.subdata(in: 1..<33), raw.subdata(in: 33..<65))
    }

    static let rpIDHash = Data(SHA256.hash(data: Data("hiy.example".utf8)))

    static func authenticatorData(
        flags: UInt8,
        signCount: UInt32 = 0,
        aaguid: Data = Data(repeating: 0, count: 16),
        credentialID: Data? = nil,
        coseKey: Data? = nil,
        extensions: Data? = nil
    ) -> Data {
        var data = rpIDHash
        data.append(flags)
        data.append(contentsOf: [UInt8(signCount >> 24), UInt8((signCount >> 16) & 0xff), UInt8((signCount >> 8) & 0xff), UInt8(signCount & 0xff)])
        if let credentialID, let coseKey {
            data.append(aaguid)
            data.append(contentsOf: [UInt8(credentialID.count >> 8), UInt8(credentialID.count & 0xff)])
            data.append(credentialID)
            data.append(coseKey)
        }
        if let extensions { data.append(extensions) }
        return data
    }

    static func attestationObject(
        format: String = "none",
        attStmt: Data = Data([0xa0]),
        authData: Data
    ) -> Data {
        map([
            (text("fmt"), text(format)),
            (text("attStmt"), attStmt),
            (text("authData"), bytes(authData)),
        ])
    }

    // MARK: DER

    /// Minimal DER INTEGER for an unsigned big-endian value.
    static func derInteger(_ value: [UInt8]) -> [UInt8] {
        var trimmed = Array(value.drop { $0 == 0 })
        if trimmed.isEmpty { trimmed = [0] }
        if trimmed[0] & 0x80 != 0 { trimmed.insert(0, at: 0) }
        return [0x02, UInt8(trimmed.count)] + trimmed
    }

    static func derSignature(r: [UInt8], s: [UInt8]) -> Data {
        let body = derInteger(r) + derInteger(s)
        return Data([0x30, UInt8(body.count)] + body)
    }

    // MARK: Assertions

    struct SignedAssertion {
        let authenticatorData: Data
        let clientDataJSON: Data
        let derSignature: Data
        let publicKey65: Data
    }

    static func clientDataJSON(type: String = "webauthn.get", challenge: Data, extra: String = "") -> Data {
        Data("{\"type\":\"\(type)\",\"challenge\":\"\(Base64URL.encode(challenge))\",\"origin\":\"https://hiy.example\"\(extra)}".utf8)
    }

    static func signAssertion(
        challenge: Data,
        flags: UInt8 = 0x1D, // UP | UV | BE | BS
        key: P256.Signing.PrivateKey = P256.Signing.PrivateKey()
    ) throws -> SignedAssertion {
        let authData = authenticatorData(flags: flags, signCount: 1)
        let clientData = clientDataJSON(challenge: challenge)
        var message = authData
        message.append(Data(SHA256.hash(data: clientData)))
        let signature = try key.signature(for: message)
        return SignedAssertion(
            authenticatorData: authData,
            clientDataJSON: clientData,
            derSignature: signature.derRepresentation,
            publicKey65: key.publicKey.x963Representation
        )
    }

    static func data(_ bytes: [UInt8]) -> Data { Data(bytes) }
}
