import { createHash } from "node:crypto";

/**
 * A fingerprint of the fields that make up a request, for idempotency: the same key with the same
 * fingerprint is a retry, the same key with another fingerprint is a conflict. JSON of an array keeps
 * the field order fixed and the boundaries unambiguous.
 */
export function requestHash(fields: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
