/**
 * Comparing authorization entries. The relay accepts a signed entry only if it is the entry it
 * prepared, with nothing changed except the credentials `signature` and `signatureExpirationLedger`.
 */
import { xdr } from "@stellar/stellar-sdk";

/** The parts of an entry that must not change between prepare and submit. */
export type EntryPart = "credentialsType" | "address" | "nonce" | "rootInvocation";

function addressCredentials(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials | undefined {
  const c = entry.credentials;
  if (c.type === "sorobanCredentialsAddressV2") return c.addressV2;
  if (c.type === "sorobanCredentialsAddress") return c.address;
  return undefined;
}

/** Decodes a base64 entry. Throws on anything that is not a valid SorobanAuthorizationEntry. */
export function entryFromBase64(text: string): xdr.SorobanAuthorizationEntry {
  return xdr.SorobanAuthorizationEntry.fromXDR(text, "base64");
}

export function entryToBase64(entry: xdr.SorobanAuthorizationEntry): string {
  return entry.toXDR("base64");
}

/** The expiration ledger in the entry's address credentials, or undefined for any other credentials type. */
export function signatureExpirationOf(entry: xdr.SorobanAuthorizationEntry): number | undefined {
  return addressCredentials(entry)?.signatureExpirationLedger;
}

/**
 * Which parts differ between the prepared entry and the signed entry. An empty list means the two
 * are equal apart from the credentials signature and expiration ledger.
 */
export function entryDifferences(prepared: xdr.SorobanAuthorizationEntry, signed: xdr.SorobanAuthorizationEntry): EntryPart[] {
  const parts: EntryPart[] = [];
  const a = addressCredentials(prepared);
  const b = addressCredentials(signed);
  if (prepared.credentials.type !== signed.credentials.type || !a || !b) {
    parts.push("credentialsType");
  } else {
    if (a.address.toXDR("base64") !== b.address.toXDR("base64")) parts.push("address");
    if (a.nonce.toString() !== b.nonce.toString()) parts.push("nonce");
  }
  if (prepared.rootInvocation.toXDR("base64") !== signed.rootInvocation.toXDR("base64")) parts.push("rootInvocation");
  return parts;
}
