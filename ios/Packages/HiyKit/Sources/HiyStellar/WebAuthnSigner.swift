import CryptoKit
import Foundation
import HiyCore
import stellarsdk

public enum WebAuthnSignerError: Error, Equatable, Sendable {
    case verifierNotContract
    case publicKeyLength(Int)
    case publicKeyNotUncompressed
    case publicKeyNotOnCurve
    case emptyCredentialID
    /// The smart account accepts at most 256 bytes of `key_data`.
    case keyDataTooLong(Int)
}

/// The account's one signer: `Signer::External(verifier, key_data)` with `key_data` = the 65-byte
/// uncompressed P-256 key followed by the credential id (D-015).
public struct WebAuthnSigner: Sendable, Equatable {
    public static let maxKeyDataLength = 256

    public let verifier: StellarAddress
    public let publicKey65: Data
    public let credentialID: Data

    public init(verifier: StellarAddress, publicKey65: Data, credentialID: Data) throws {
        guard verifier.kind == .contract else { throw WebAuthnSignerError.verifierNotContract }
        guard publicKey65.count == 65 else { throw WebAuthnSignerError.publicKeyLength(publicKey65.count) }
        guard publicKey65.first == 0x04 else { throw WebAuthnSignerError.publicKeyNotUncompressed }
        guard (try? P256.Signing.PublicKey(x963Representation: publicKey65)) != nil else {
            throw WebAuthnSignerError.publicKeyNotOnCurve
        }
        guard !credentialID.isEmpty else { throw WebAuthnSignerError.emptyCredentialID }
        let length = publicKey65.count + credentialID.count
        guard length <= Self.maxKeyDataLength else { throw WebAuthnSignerError.keyDataTooLong(length) }
        self.verifier = verifier
        self.publicKey65 = publicKey65
        self.credentialID = credentialID
    }

    /// `publicKey65 || credentialID`.
    public var keyData: Data { publicKey65 + credentialID }

    /// `Vec[Symbol("External"), Address(verifier), Bytes(keyData)]`: how a tuple-variant enum is
    /// encoded as an ScVal.
    public func scVal() throws -> SCValXDR {
        .vec([.symbol("External"), .address(try verifier.scAddress()), .bytes(keyData)])
    }
}
