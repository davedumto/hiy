/**
 * What the passkey signs, step by step (D-016):
 *   1. host signature payload = sha256(HashIdPreimage of the auth entry)
 *   2. digest = sha256(XDR(AuthDigestPreimage { account, context_rule_ids, signature_payload }))
 *   3. WebAuthn challenge = base64url(digest), 43 characters
 */
import { Address, xdr } from "@stellar/stellar-sdk/base";
import { sha256, toBase64Url, utf8 } from "./bytes.ts";
import { symbolMap, u32Vec } from "./xdrHelpers.ts";

/** Which address credentials the auth entry carries. v2 binds the address into the host payload (CAP-71). */
export type CredentialsVersion = "v1" | "v2";

export interface HostPayloadInput {
  networkPassphrase: string;
  credentials: CredentialsVersion;
  nonce: bigint;
  signatureExpirationLedger: number;
  /** The address that must authorize (the smart account). Only used by v2. */
  address: Address;
  invocation: xdr.SorobanAuthorizedInvocation;
}

export function hostSignaturePreimage(input: HostPayloadInput): xdr.HashIdPreimage {
  const networkId = sha256(utf8(input.networkPassphrase));
  if (input.credentials === "v1") {
    return xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId,
        nonce: input.nonce,
        signatureExpirationLedger: input.signatureExpirationLedger,
        invocation: input.invocation,
      }),
    );
  }
  return xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(
    new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
      networkId,
      nonce: input.nonce,
      signatureExpirationLedger: input.signatureExpirationLedger,
      address: input.address.toScAddress(),
      invocation: input.invocation,
    }),
  );
}

/** The 32-byte `signature_payload` the host passes to `__check_auth`. */
export function hostSignaturePayload(input: HostPayloadInput): Uint8Array {
  return sha256(hostSignaturePreimage(input).toXDR());
}

export function authDigestPreimageScVal(account: Address, signaturePayload: Uint8Array, contextRuleIds: readonly number[]): xdr.ScVal {
  if (signaturePayload.length !== 32) throw new RangeError("signature_payload must be 32 bytes");
  return symbolMap([
    ["account", account.toScVal()],
    ["signature_payload", xdr.ScVal.scvBytes(signaturePayload)],
    ["context_rule_ids", u32Vec(contextRuleIds)],
  ]);
}

export interface AuthDigest {
  /** XDR of the `AuthDigestPreimage` ScVal, the bytes that are hashed. */
  preimageXdr: Uint8Array;
  digest: Uint8Array;
  /** `base64url_nopad(digest)`. This is the WebAuthn challenge. */
  challenge: string;
}

export function authDigest(account: Address, signaturePayload: Uint8Array, contextRuleIds: readonly number[]): AuthDigest {
  const preimageXdr = authDigestPreimageScVal(account, signaturePayload, contextRuleIds).toXDR();
  const digest = sha256(preimageXdr);
  return { preimageXdr, digest, challenge: toBase64Url(digest) };
}

/**
 * One context rule id per authorization context: the root call and every sub-invocation each count (OZ
 * ContextRuleIdsLengthMismatch, #3014, otherwise). A plain transfer has one context; an escrow `create_claim` has two.
 */
export function contextRuleIdsFor(root: xdr.SorobanAuthorizedInvocation, ruleId: number): number[] {
  const count = (i: xdr.SorobanAuthorizedInvocation): number => 1 + i.subInvocations.reduce((n: number, sub: xdr.SorobanAuthorizedInvocation) => n + count(sub), 0);
  return Array.from({ length: count(root) }, () => ruleId);
}
