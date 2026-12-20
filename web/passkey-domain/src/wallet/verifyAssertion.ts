/** Checks that an assertion really came from the key it says it did, with the browser's own WebCrypto (works in Node too). */
import { toBase64Url, webAuthnSignedMessage, FLAG_UP, FLAG_UV, fromUtf8 } from "../../../../shared/core/src/index.ts";
import type { Assertion } from "./webauthn.ts";

export type AssertionVerifier = (publicKey65: Uint8Array, challenge: Uint8Array, assertion: Assertion) => Promise<boolean>;

/**
 * True only when: the client data says `webauthn.get` for exactly this challenge, the authenticator data says the person was
 * present and verified, and the ECDSA P-256 signature over authenticatorData || sha256(clientDataJSON) matches the key.
 */
export const verifyAssertion: AssertionVerifier = async (publicKey65, challenge, assertion) => {
  try {
    const client = JSON.parse(fromUtf8(assertion.clientDataJson)) as { type?: unknown; challenge?: unknown };
    if (client.type !== "webauthn.get" || client.challenge !== toBase64Url(challenge)) return false;
    if (assertion.authenticatorData.length < 37) return false;
    const flags = assertion.authenticatorData[32]!;
    if ((flags & FLAG_UP) === 0 || (flags & FLAG_UV) === 0) return false;
    if (assertion.signature.length !== 64) return false;
    const key = await crypto.subtle.importKey("raw", publicKey65 as Uint8Array<ArrayBuffer>, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const signed = webAuthnSignedMessage(assertion.authenticatorData, assertion.clientDataJson);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, assertion.signature as Uint8Array<ArrayBuffer>, signed as Uint8Array<ArrayBuffer>);
  } catch {
    return false;
  }
};

