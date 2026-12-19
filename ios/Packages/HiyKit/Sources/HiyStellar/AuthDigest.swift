import CryptoKit
import Foundation
import HiyCore
import stellarsdk

public enum AuthDigestError: Error, Equatable, Sendable {
    /// Only v2 address credentials are signed (D-018). The arm decides which preimage the host hashes.
    case unsupportedCredentials(CredentialsKind)
    case emptyContextRuleIDs
}

/// What the passkey is asked to sign, and every value on the way to it:
///
///     entry + expiration ledger
///       -> host HashIdPreimage (envelope type 10, v2)       hostPreimage
///       -> SHA-256                                          hostPayload      (the host's `signature_payload`)
///       -> AuthDigestPreimage {account, context_rule_ids, signature_payload}   preimage
///       -> SHA-256                                          digest           (what the passkey signs over)
///       -> base64url, no padding                            challenge        (43 characters)
///
/// Golden vector: `docs/vectors/auth-digest.json`, steps 1 to 5.
public struct AuthDigest: Sendable, Equatable {
    /// Rule 0 is the default rule every account is created with; with no policies its one signer must sign.
    public static let defaultContextRuleIDs: [UInt32] = [0]

    public let hostPreimage: Data
    public let hostPayload: Data
    public let preimage: Data
    public let digest: Data

    public var challenge: String { Base64URL.encode(digest) }

    public init(
        entry: SorobanAuthorizationEntryXDR,
        signatureExpirationLedger: UInt32,
        networkPassphrase: String,
        contextRuleIDs: [UInt32] = AuthDigest.defaultContextRuleIDs
    ) throws {
        guard case .addressV2(let credentials) = entry.credentials else {
            throw AuthDigestError.unsupportedCredentials(CredentialsKind(entry.credentials))
        }
        guard !contextRuleIDs.isEmpty else { throw AuthDigestError.emptyContextRuleIDs }

        let networkID = Data(SHA256.hash(data: Data(networkPassphrase.utf8)))
        let host = HashIDPreimageXDR.sorobanAuthorizationWithAddress(
            HashIDPreimageSorobanAuthorizationWithAddressXDR(
                networkID: WrappedData32(networkID),
                nonce: credentials.nonce,
                signatureExpirationLedger: signatureExpirationLedger,
                address: credentials.address,
                invocation: entry.rootInvocation
            )
        )
        hostPreimage = try xdrBytes(host)
        hostPayload = Data(SHA256.hash(data: hostPreimage))

        let authPreimage = try SCValXDR.symbolMap([
            (key: "account", value: .address(credentials.address)),
            (key: "context_rule_ids", value: .u32Vec(contextRuleIDs)),
            (key: "signature_payload", value: .bytes(hostPayload)),
        ])
        preimage = try xdrBytes(authPreimage)
        digest = Data(SHA256.hash(data: preimage))
    }
}
