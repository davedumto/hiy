/**
 * What the wallet signs to ask the relay for something that is not money (D-064): reserve or change a tag, open a
 * session. Same text as relay/src/server/signedRequest.ts and SignedRequest.swift. Nothing signed this way can move money.
 *
 *   hiy-signed-v1 \n action \n address \n subject \n nonce \n expiresAt
 */
import { sha256, toBase64, toHex, utf8 } from "./bytes.ts";

export const SIGNED_DOMAIN = "hiy-signed-v1";
/** How long a signature stays valid. The relay accepts at most five minutes. */
export const SIGNED_LIFETIME_SECONDS = 120;

export type SignedAction = "tag.reserve" | "tag.change" | "session.open";

export function signedMessage(action: SignedAction, address: string, subject: string, nonce: string, expiresAt: number): string {
  return [SIGNED_DOMAIN, action, address, subject, nonce, String(expiresAt)].join("\n");
}

/** The WebAuthn challenge for a signed request: sha256 of the text. */
export function signedChallenge(message: string): Uint8Array {
  return sha256(utf8(message));
}

/** 12 random bytes as hex, like the Mac app's nonce. `random` is injected so tests are deterministic. */
export function newNonce(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b as Uint8Array<ArrayBuffer>)): string {
  return toHex(random(new Uint8Array(12)));
}

export interface SignedFields {
  address: string;
  publicKey: string;
  credentialId: string;
  nonce: string;
  expiresAt: number;
  assertion: { authenticatorData: string; clientDataJson: string; signature: string };
}

/** The JSON body fields the relay reads, from a browser assertion (DER signature converted by the caller). */
export function signedFields(args: {
  address: string;
  publicKey65: Uint8Array;
  credentialId: Uint8Array;
  nonce: string;
  expiresAt: number;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
  /** 64 bytes r || s. */
  signature: Uint8Array;
}): SignedFields {
  return {
    address: args.address,
    publicKey: toHex(args.publicKey65),
    credentialId: toHex(args.credentialId),
    nonce: args.nonce,
    expiresAt: args.expiresAt,
    assertion: {
      authenticatorData: toBase64(args.authenticatorData),
      clientDataJson: toBase64(args.clientDataJson),
      signature: toBase64(args.signature),
    },
  };
}
