import Foundation

public enum AttestationObjectError: Error, Equatable, Sendable {
    case cbor(CBORError)
    case notAMap
    case missingField(String)
    case wrongType(String)
    case authenticatorData(AuthenticatorDataError)
    case noAttestedCredential
}

/// The CBOR `attestationObject` from a passkey registration:
/// `{ "fmt": text, "attStmt": map, "authData": bytes }`.
/// The attestation statement itself is not verified (SPEC 3.2 does not require it; the on-chain
/// verifier ignores attestation too, see docs/spikes/C-oz-smart-account.md, section 4).
public struct AttestationObject: Equatable, Sendable {
    public let format: String
    public let authenticatorData: AuthenticatorData
    public let rawAuthenticatorData: Data

    public init(parsing data: Data) throws {
        let root: CBORValue
        do {
            root = try CBORDecoder.decode(data)
        } catch let error as CBORError {
            throw AttestationObjectError.cbor(error)
        }
        guard case .map = root else { throw AttestationObjectError.notAMap }

        guard case .text(let format)? = root.mapValue(forTextKey: "fmt") else {
            throw root.mapValue(forTextKey: "fmt") == nil
                ? AttestationObjectError.missingField("fmt")
                : AttestationObjectError.wrongType("fmt")
        }
        guard let attStmt = root.mapValue(forTextKey: "attStmt") else {
            throw AttestationObjectError.missingField("attStmt")
        }
        guard case .map = attStmt else { throw AttestationObjectError.wrongType("attStmt") }
        guard case .bytes(let raw)? = root.mapValue(forTextKey: "authData") else {
            throw root.mapValue(forTextKey: "authData") == nil
                ? AttestationObjectError.missingField("authData")
                : AttestationObjectError.wrongType("authData")
        }

        self.format = format
        self.rawAuthenticatorData = raw
        do {
            self.authenticatorData = try AuthenticatorData(parsing: raw)
        } catch let error as AuthenticatorDataError {
            throw AttestationObjectError.authenticatorData(error)
        }
    }

    /// The credential created by this registration. A registration without one is invalid.
    public func registeredCredential() throws -> AttestedCredentialData {
        guard let credential = authenticatorData.attestedCredential else {
            throw AttestationObjectError.noAttestedCredential
        }
        return credential
    }
}
