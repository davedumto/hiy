/**
 * Requests that are not money but still need the wallet's own say: reserving or changing a tag, opening a session
 * (D-064). The wallet signs a short text with its passkey (a WebAuthn assertion whose challenge is the SHA-256 of that
 * text) and the relay checks the signature against the wallet's own public key. Nothing here can move money.
 *
 *   hiy-signed-v1 \n action \n address \n subject \n nonce \n expiresAt
 *
 * - `action` and `subject` are inside the text, so a signature for one action or tag cannot be used for another.
 * - `address` is inside it, so a signature for one wallet is refused for another.
 * - `nonce` is single use; `expiresAt` is at most five minutes away.
 */
import { createPublicKey } from "node:crypto";
import { FLAG_UP, FLAG_UV, base64UrlNoPad, sha256, verifyRs, webAuthnKeyData, webAuthnSignedMessage } from "../smartAccount.js";
import type { ChainGateway } from "./chain.js";
import { ApiError } from "./errors.js";
import type { Store } from "./store.js";

export const SIGNED_DOMAIN = "hiy-signed-v1";
/** How far ahead of now a signed request may be valid. */
export const MAX_SIGNED_LIFETIME_SECONDS = 300;

export type SignedAction = "tag.reserve" | "tag.change" | "session.open";

export interface Assertion {
  /** base64 of the authenticator data. */
  authenticatorData: string;
  /** base64 of the exact clientDataJSON bytes. */
  clientDataJson: string;
  /** base64 of the 64-byte r || s. */
  signature: string;
}

export interface SignedFields {
  address: string;
  /** The 65-byte uncompressed P-256 key, hex. Needed by a wallet the relay has not seen deployed. */
  publicKey: string;
  /** The passkey credential id, hex. Part of the account's key data, so it fixes the address. */
  credentialId: string;
  nonce: string;
  expiresAt: number;
  assertion: Assertion;
}

/** The exact text a wallet signs. */
export function signedMessage(action: SignedAction, address: string, subject: string, nonce: string, expiresAt: number): string {
  return [SIGNED_DOMAIN, action, address, subject, nonce, String(expiresAt)].join("\n");
}

export interface SignedRequestDeps {
  store: Store;
  chain: ChainGateway;
  /** Milliseconds. */
  now: () => number;
}

/** The public key P-256 as a Node KeyObject from 65 uncompressed bytes. */
function publicKeyObject(key65: Buffer): ReturnType<typeof createPublicKey> {
  // DER SubjectPublicKeyInfo for P-256 = fixed 26-byte prefix + the 65-byte point.
  const prefix = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");
  return createPublicKey({ key: Buffer.concat([prefix, key65]), format: "der", type: "spki" });
}

/**
 * Checks a signed request and returns the wallet's address. Throws `policy_denied` for anything wrong with the
 * signature or the key and `conflict` for a nonce already used. Never signs, never sends.
 */
export async function verifySigned(d: SignedRequestDeps, action: SignedAction, subject: string, f: SignedFields): Promise<string> {
  const nowSeconds = Math.floor(d.now() / 1000);
  if (f.expiresAt <= nowSeconds) throw new ApiError("expired", "this signed request has expired");
  if (f.expiresAt > nowSeconds + MAX_SIGNED_LIFETIME_SECONDS) {
    throw new ApiError("invalid_request", `expiresAt may be at most ${MAX_SIGNED_LIFETIME_SECONDS} seconds ahead`);
  }

  const publicKey65 = Buffer.from(f.publicKey, "hex");
  const credentialId = Buffer.from(f.credentialId, "hex");
  let keyData: Buffer;
  try {
    keyData = webAuthnKeyData(publicKey65, credentialId);
  } catch (e) {
    throw new ApiError("invalid_request", e instanceof Error ? e.message : "bad key");
  }
  // The key must be the wallet's: the address it fixes, or the key the relay stored when it deployed the wallet.
  const stored = d.store.getAccount(f.address);
  if (stored) {
    if (stored.publicKey.toLowerCase() !== f.publicKey.toLowerCase()) throw new ApiError("policy_denied", "this key is not the wallet's key");
  } else if ((await d.chain.predictAddress(keyData)) !== f.address) {
    throw new ApiError("policy_denied", "this key is not the wallet's key");
  }

  const message = signedMessage(action, f.address, subject, f.nonce, f.expiresAt);
  const authenticatorData = Buffer.from(f.assertion.authenticatorData, "base64");
  const clientDataBytes = Buffer.from(f.assertion.clientDataJson, "base64");
  const signature = Buffer.from(f.assertion.signature, "base64");
  if (authenticatorData.length < 37 || signature.length !== 64) throw new ApiError("policy_denied", "the signature is malformed");
  const flags = authenticatorData[32]!;
  if ((flags & FLAG_UP) === 0 || (flags & FLAG_UV) === 0) throw new ApiError("policy_denied", "the person did not confirm with Touch ID");

  let client: { type?: unknown; challenge?: unknown };
  try {
    client = JSON.parse(clientDataBytes.toString("utf8")) as { type?: unknown; challenge?: unknown };
  } catch {
    throw new ApiError("policy_denied", "the signature is malformed");
  }
  if (client.type !== "webauthn.get" || client.challenge !== base64UrlNoPad(sha256(Buffer.from(message)))) {
    throw new ApiError("policy_denied", "the signature is for something else");
  }
  const signedBytes = webAuthnSignedMessage(authenticatorData, clientDataBytes.toString("utf8"));
  if (!verifyRs(publicKeyObject(publicKey65), signedBytes, signature)) throw new ApiError("policy_denied", "the signature does not match");

  if (!d.store.useNonce(f.nonce, f.address, f.expiresAt, nowSeconds)) throw new ApiError("conflict", "this request was already used");
  return f.address;
}
