/** Reading and completing a Soroban authorization entry. */
import { Address, xdr } from "@stellar/stellar-sdk/base";
import { DEFAULT_CONTEXT_RULE_ID } from "./constants.ts";
import { authDigest, contextRuleIdsFor, hostSignaturePayload, type CredentialsVersion } from "./digest.ts";
import { authPayloadScVal, derToRawLowS, webAuthnSigDataScVal } from "./signature.ts";

/** The address credentials of an auth entry: which version, who, and the nonce. */
export function inspectEntry(entry: xdr.SorobanAuthorizationEntry): { version: CredentialsVersion; address: Address; nonce: bigint } {
  const c = entry.credentials;
  if (c.type === "sorobanCredentialsAddressV2") {
    return { version: "v2", address: Address.fromScAddress(c.addressV2.address), nonce: BigInt(c.addressV2.nonce) };
  }
  if (c.type === "sorobanCredentialsAddress") {
    return { version: "v1", address: Address.fromScAddress(c.address.address), nonce: BigInt(c.address.nonce) };
  }
  throw new Error(`auth entry has unsupported credentials type ${c.type}`);
}

/** A copy of `entry` with its expiration ledger and signature replaced. */
export function withExpirationAndSignature(
  entry: xdr.SorobanAuthorizationEntry,
  signatureExpirationLedger: number,
  signature: xdr.ScVal,
): xdr.SorobanAuthorizationEntry {
  const c = entry.credentials;
  if (c.type !== "sorobanCredentialsAddressV2" && c.type !== "sorobanCredentialsAddress") {
    throw new Error(`auth entry has unsupported credentials type ${c.type}`);
  }
  const base = c.type === "sorobanCredentialsAddressV2" ? c.addressV2 : c.address;
  const next = new xdr.SorobanAddressCredentials({ address: base.address, nonce: base.nonce, signatureExpirationLedger, signature });
  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: entry.rootInvocation,
    credentials:
      c.type === "sorobanCredentialsAddressV2" ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(next) : xdr.SorobanCredentials.sorobanCredentialsAddress(next),
  });
}

/** What the passkey must be asked to sign for this entry: the challenge, and the context rule ids to put in the payload. */
export interface SigningRequest {
  challenge: string;
  contextRuleIds: number[];
}

export function signingRequest(args: { entry: xdr.SorobanAuthorizationEntry; networkPassphrase: string; signatureExpirationLedger: number }): SigningRequest {
  const { version, address, nonce } = inspectEntry(args.entry);
  const contextRuleIds = contextRuleIdsFor(args.entry.rootInvocation, DEFAULT_CONTEXT_RULE_ID);
  const payload = hostSignaturePayload({
    networkPassphrase: args.networkPassphrase,
    credentials: version,
    nonce,
    signatureExpirationLedger: args.signatureExpirationLedger,
    address,
    invocation: args.entry.rootInvocation,
  });
  return { challenge: authDigest(address, payload, contextRuleIds).challenge, contextRuleIds };
}

/** What `navigator.credentials.get` returns, as bytes. */
export interface BrowserAssertion {
  authenticatorData: Uint8Array;
  /** The exact clientDataJSON bytes the browser produced. */
  clientDataJson: Uint8Array;
  /** ASN.1 DER. */
  signatureDer: Uint8Array;
}

/**
 * Puts a browser assertion into the entry: DER to low-S r||s, WebAuthnSigData, AuthPayload, expiration ledger.
 * Refuses an assertion whose clientDataJSON challenge is not the one this entry needs.
 */
export function completeEntry(args: {
  entry: xdr.SorobanAuthorizationEntry;
  networkPassphrase: string;
  signatureExpirationLedger: number;
  signer: xdr.ScVal;
  assertion: BrowserAssertion;
}): xdr.SorobanAuthorizationEntry {
  const request = signingRequest(args);
  const client = JSON.parse(new TextDecoder().decode(args.assertion.clientDataJson)) as { type?: unknown; challenge?: unknown };
  if (client.type !== "webauthn.get" || client.challenge !== request.challenge) {
    throw new Error("the signature is for something else: the challenge does not match this entry");
  }
  const sigData = webAuthnSigDataScVal({
    signature: derToRawLowS(args.assertion.signatureDer),
    authenticatorData: args.assertion.authenticatorData,
    clientDataJson: args.assertion.clientDataJson,
  });
  const payload = authPayloadScVal([{ signer: args.signer, sigData }], request.contextRuleIds);
  return withExpirationAndSignature(args.entry, args.signatureExpirationLedger, payload);
}
