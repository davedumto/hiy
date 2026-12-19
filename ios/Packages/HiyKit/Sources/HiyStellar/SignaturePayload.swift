import Foundation
import HiyCore
import HiyPasskey
import stellarsdk

/// `WebAuthnSigData { signature: BytesN<64>, authenticator_data: Bytes, client_data: Bytes }`
/// as an ScVal map (OZ `webauthn.rs`). Keys sort to `authenticator_data`, `client_data`, `signature`.
public enum WebAuthnSigData {
    public static func scVal(_ assertion: WebAuthnAssertion) throws -> SCValXDR {
        try SCValXDR.symbolMap([
            (key: "signature", value: .bytes(assertion.signature)),
            (key: "authenticator_data", value: .bytes(assertion.authenticatorData)),
            (key: "client_data", value: .bytes(assertion.clientDataJSON)),
        ])
    }

    public static func xdr(_ assertion: WebAuthnAssertion) throws -> Data {
        try xdrBytes(scVal(assertion))
    }
}

/// `AuthPayload { signers: Map<Signer, Bytes>, context_rule_ids: Vec<u32> }`: the value that goes
/// in the entry's credentials `signature` field. A WebAuthn signer's `Bytes` is the XDR of its
/// `WebAuthnSigData`. Keys sort to `context_rule_ids`, `signers`.
///
/// One signer only (D-019): the host orders map keys by ScVal comparison, and with a single entry
/// there is nothing to order.
public enum AuthPayload {
    public static func scVal(
        signer: WebAuthnSigner,
        assertion: WebAuthnAssertion,
        contextRuleIDs: [UInt32] = AuthDigest.defaultContextRuleIDs
    ) throws -> SCValXDR {
        let signers = SCValXDR.map([SCMapEntryXDR(key: try signer.scVal(), val: .bytes(try WebAuthnSigData.xdr(assertion)))])
        return try SCValXDR.symbolMap([
            (key: "signers", value: signers),
            (key: "context_rule_ids", value: .u32Vec(contextRuleIDs)),
        ])
    }

    public static func xdr(
        signer: WebAuthnSigner,
        assertion: WebAuthnAssertion,
        contextRuleIDs: [UInt32] = AuthDigest.defaultContextRuleIDs
    ) throws -> Data {
        try xdrBytes(scVal(signer: signer, assertion: assertion, contextRuleIDs: contextRuleIDs))
    }
}
