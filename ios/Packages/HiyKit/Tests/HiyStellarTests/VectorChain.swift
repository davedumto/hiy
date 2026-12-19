import CryptoKit
import Foundation
import HiyCore
import HiyPasskey
import HiyTestSupport
import XCTest
import stellarsdk
@testable import HiyStellar

/// Everything the engine computes from the golden vector's recorded inputs, so each test can assert
/// one field of `docs/vectors/auth-digest.json`.
struct VectorChain {
    let vector: AuthDigestVector
    let network: NetworkConfig
    let recordedEntry: SorobanAuthorizationEntryXDR
    let credentials: SorobanAddressCredentialsXDR
    let call: InvokeContractArgsXDR
    let expiration: UInt32
    let digest: AuthDigest
    let signer: WebAuthnSigner
    /// Built from the vector's recorded signature, authenticatorData and clientDataJSON.
    let assertion: WebAuthnAssertion
    let authPayload: SCValXDR
    let signedEntry: SorobanAuthorizationEntryXDR

    init() throws {
        vector = try AuthDigestVector()
        network = try NetworkConfig.bundledTestnet()
        recordedEntry = try SorobanAuthorizationEntryXDR(fromBase64: try vector.string("recordedAuthEntry.xdrRecordedBySimulation"))
        guard case .addressV2(let credentials) = recordedEntry.credentials else { throw XCTSkip("recorded entry is not v2") }
        guard case .contractFn(let call) = recordedEntry.rootInvocation.function else { throw XCTSkip("not a contract call") }
        self.credentials = credentials
        self.call = call
        expiration = UInt32(try vector.int("signatureExpirationLedger"))
        digest = try AuthDigest(
            entry: recordedEntry, signatureExpirationLedger: expiration, networkPassphrase: try vector.string("network.passphrase"),
            contextRuleIDs: try vector.ints("inputs.contextRuleIds").map { UInt32($0) })

        let credentialID = try Data(hexString: try vector.string("inputs.credentialId"))
        signer = try WebAuthnSigner(
            verifier: try StellarAddress(try vector.string("inputs.verifierContract")),
            publicKey65: try Data(hexString: try vector.string("inputs.publicKey65")),
            credentialID: credentialID)
        assertion = try WebAuthnAssertion(
            credentialID: credentialID,
            authenticatorData: try Data(hexString: try vector.string("steps.6_authenticatorData")),
            clientDataJSON: Data(try vector.string("steps.7_clientDataJSON").utf8),
            signature: try Data(hexString: try vector.string("steps.9_rawSignatureRS")))
        authPayload = try AuthPayload.scVal(signer: signer, assertion: assertion)
        signedEntry = try AuthEntrySigner.place(authPayload, expirationLedger: expiration, in: recordedEntry)
    }

    func intent() throws -> TransferIntent {
        try TransferIntent(
            from: try StellarAddress(try vector.string("inputs.transfer.from")),
            to: try StellarAddress(try vector.string("inputs.transfer.to")),
            amount: try USDCAmount(baseUnitsString: try vector.string("inputs.transfer.amountBaseUnits")))
    }
}

extension Data {
    var base64: String { base64EncodedString() }
}

/// Helpers to build variations of the recorded entry for negative tests.
enum Entries {
    static func editingCall(_ entry: SorobanAuthorizationEntryXDR, _ edit: (inout InvokeContractArgsXDR) -> Void) -> SorobanAuthorizationEntryXDR {
        var entry = entry
        guard case .contractFn(var call) = entry.rootInvocation.function else { preconditionFailure("not a contract call") }
        edit(&call)
        entry.rootInvocation.function = .contractFn(call)
        return entry
    }

    static func editingCredentials(_ entry: SorobanAuthorizationEntryXDR, _ edit: (inout SorobanAddressCredentialsXDR) -> Void) -> SorobanAuthorizationEntryXDR {
        var entry = entry
        guard case .addressV2(var credentials) = entry.credentials else { preconditionFailure("not v2") }
        edit(&credentials)
        entry.credentials = .addressV2(credentials)
        return entry
    }

    static func address(_ text: String) throws -> SCAddressXDR { try StellarAddress(text).scAddress() }
}
