import Foundation
import HiyCore
import HiyPasskey
import stellarsdk

public enum AuthEntrySignerError: Error, Equatable, Sendable {
    case invalidEntryXDR(String)
    /// The passkey answered with a different credential than the account's signer.
    case credentialMismatch
    /// The assertion does not verify against the signer's public key. Never submitted.
    case assertionSignatureInvalid
    /// The assertion would be refused by the on-chain verifier (flags, challenge, type, size).
    case verifierWouldReject([String])
    case expirationLedgerOverflow
}

/// An authorization entry with the user's passkey signature in place, ready for `/v1/transfers/submit`.
public struct SignedAuthEntry: Sendable, Equatable {
    /// base64 XDR of the signed `SorobanAuthorizationEntry`.
    public let entryXDR: String
    public let signatureExpirationLedger: UInt32
    public let digest: AuthDigest
    public let assertion: WebAuthnAssertion
}

/// Signs the authorization entry the relay prepared, in the only order that is safe:
///
///     1. guard             the entry is exactly what the user approved (D-022): `InvocationGuard` for a
///                          transfer, `EscrowInvocationGuard` for an escrow call
///     2. AuthDigest        entry + expiration ledger -> the 32-byte challenge
///     3. passkey           the user verifies with Face ID; the Secure Enclave signs
///     4. local check       the assertion verifies against the signer's key and the OZ verifier's rules
///     5. AuthPayload       the signature goes into the entry
///
/// The passkey is never asked to sign before the guard has passed, and a signature that would fail
/// on chain is never returned.
public struct AuthEntrySigner: Sendable {
    /// About 8 minutes at 5 s per ledger. Long enough for Face ID, short enough to limit a stolen entry.
    public static let defaultValidityLedgers: UInt32 = 100

    public let network: NetworkConfig
    public let signer: WebAuthnSigner
    public let passkey: any PasskeySigner
    /// An explicit list of context rule ids, for tests. `nil` (the default) uses the default rule for every
    /// authorization context in the entry: the smart account needs exactly one id per context, and a call
    /// with a sub-invocation (an escrow `create_drop` plus its USDC transfer) has two.
    public let contextRuleIDs: [UInt32]?

    public init(
        network: NetworkConfig,
        signer: WebAuthnSigner,
        passkey: any PasskeySigner,
        contextRuleIDs: [UInt32]? = nil
    ) {
        self.network = network
        self.signer = signer
        self.passkey = passkey
        self.contextRuleIDs = contextRuleIDs
    }

    /// The expiration ledger for an entry prepared at `latestLedger`.
    public static func expirationLedger(latestLedger: UInt32, validForLedgers: UInt32 = defaultValidityLedgers) throws -> UInt32 {
        let (sum, overflow) = latestLedger.addingReportingOverflow(validForLedgers)
        guard !overflow else { throw AuthEntrySignerError.expirationLedgerOverflow }
        return sum
    }

    /// A plain USDC transfer: the entry must be exactly `intent` (`InvocationGuard`).
    public func sign(
        authEntryXDR: String,
        intent: TransferIntent,
        signatureExpirationLedger: UInt32
    ) async throws -> SignedAuthEntry {
        try await sign(authEntryXDR: authEntryXDR, signatureExpirationLedger: signatureExpirationLedger) {
            try InvocationGuard(network: network).verify($0, intent: intent)
        }
    }

    /// An escrow call: the entry must be exactly `escrowIntent` (`EscrowInvocationGuard`). Throws before
    /// the passkey is asked when the network has no escrow configured.
    public func sign(
        authEntryXDR: String,
        escrowIntent: EscrowIntent,
        signatureExpirationLedger: UInt32
    ) async throws -> SignedAuthEntry {
        try await sign(authEntryXDR: authEntryXDR, signatureExpirationLedger: signatureExpirationLedger) {
            try EscrowInvocationGuard(network: network).verify($0, intent: escrowIntent)
        }
    }

    /// The signing primitive. `verify` is the guard for what the user approved: it runs first and
    /// anything it throws propagates before the passkey is touched. Callers pass a guard, never a no-op.
    public func sign(
        authEntryXDR: String,
        signatureExpirationLedger: UInt32,
        verify: (SorobanAuthorizationEntryXDR) throws -> Void
    ) async throws -> SignedAuthEntry {
        let entry: SorobanAuthorizationEntryXDR
        do {
            entry = try SorobanAuthorizationEntryXDR(fromBase64: authEntryXDR)
        } catch {
            throw AuthEntrySignerError.invalidEntryXDR(String(describing: error))
        }

        try verify(entry)
        let contextRuleIDs = self.contextRuleIDs ?? Self.defaultContextRuleIDs(for: entry)
        let digest = try AuthDigest(
            entry: entry,
            signatureExpirationLedger: signatureExpirationLedger,
            networkPassphrase: network.passphrase,
            contextRuleIDs: contextRuleIDs
        )

        let assertion = try await passkey.sign(challenge: digest.digest)
        try check(assertion, against: digest)

        let payload = try AuthPayload.scVal(signer: signer, assertion: assertion, contextRuleIDs: contextRuleIDs)
        let signed = try Self.place(payload, expirationLedger: signatureExpirationLedger, in: entry)
        return SignedAuthEntry(
            entryXDR: try xdrBytes(signed).base64EncodedString(),
            signatureExpirationLedger: signatureExpirationLedger,
            digest: digest,
            assertion: assertion
        )
    }

    /// The default rule id for each context of `entry`: the root call and every sub-invocation, depth first.
    /// The account rejects a payload whose length differs (OZ `ContextRuleIdsLengthMismatch`, 3014).
    static func defaultContextRuleIDs(for entry: SorobanAuthorizationEntryXDR) -> [UInt32] {
        func count(_ invocation: SorobanAuthorizedInvocationXDR) -> Int {
            1 + invocation.subInvocations.reduce(0) { $0 + count($1) }
        }
        return Array(repeating: AuthDigest.defaultContextRuleIDs[0], count: count(entry.rootInvocation))
    }

    private func check(_ assertion: WebAuthnAssertion, against digest: AuthDigest) throws {
        guard assertion.credentialID == signer.credentialID else { throw AuthEntrySignerError.credentialMismatch }
        let problems = OZVerifierRules.violations(
            authenticatorData: assertion.authenticatorData,
            clientDataJSON: assertion.clientDataJSON,
            challengeDigest: digest.digest
        )
        guard problems.isEmpty else { throw AuthEntrySignerError.verifierWouldReject(problems) }
        guard WebAuthnVerifier.isValid(
            rawSignature: assertion.signature,
            publicKey65: signer.publicKey65,
            authenticatorData: assertion.authenticatorData,
            clientDataJSON: assertion.clientDataJSON
        ) else { throw AuthEntrySignerError.assertionSignatureInvalid }
    }

    /// A copy of `entry` with the signature and the expiration ledger set. Everything else, the nonce,
    /// the address and the root invocation, is kept as the guard saw it.
    static func place(
        _ signature: SCValXDR,
        expirationLedger: UInt32,
        in entry: SorobanAuthorizationEntryXDR
    ) throws -> SorobanAuthorizationEntryXDR {
        guard case .addressV2(var credentials) = entry.credentials else {
            throw AuthDigestError.unsupportedCredentials(CredentialsKind(entry.credentials))
        }
        credentials.signature = signature
        credentials.signatureExpirationLedger = expirationLedger
        var signed = entry
        signed.credentials = .addressV2(credentials)
        return signed
    }
}
