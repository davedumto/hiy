/**
 * WebAuthn assertion pieces, and the conversions a browser needs. A browser's authenticator returns an ASN.1 DER
 * signature; the Soroban verifier wants 64 bytes r || s with s in the low half of the curve order.
 */
import { xdr } from "@stellar/stellar-sdk/base";
import { P256_HALF_ORDER, P256_ORDER } from "./constants.ts";
import { concat, fromHex, sha256, toHex, utf8 } from "./bytes.ts";
import { symbolMap, u32Vec } from "./xdrHelpers.ts";

/**
 * clientDataJSON as a browser would produce it. Only used to rebuild vectors: a real assertion carries the browser's
 * own bytes, and those exact bytes are what gets signed and sent.
 */
export function buildClientDataJson(challenge: string, origin: string, type = "webauthn.get"): string {
  return JSON.stringify({ type, challenge, origin });
}

/** `rpIdHash (32) || flags (1) || signCount (4, big endian)`. 37 bytes, no extensions. */
export function buildAuthenticatorData(rpId: string, flags: number, signCount = 0): Uint8Array {
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xff) throw new RangeError("flags must be one byte");
  if (!Number.isInteger(signCount) || signCount < 0 || signCount > 0xffffffff) throw new RangeError("invalid signCount");
  const counter = new Uint8Array(4);
  new DataView(counter.buffer).setUint32(0, signCount, false);
  return concat(sha256(utf8(rpId)), Uint8Array.of(flags), counter);
}

/** The bytes the authenticator's ECDSA-SHA256 signature covers: `authenticatorData || sha256(clientDataJSON)`. */
export function webAuthnSignedMessage(authenticatorData: Uint8Array, clientDataJson: Uint8Array | string): Uint8Array {
  const bytes = typeof clientDataJson === "string" ? utf8(clientDataJson) : clientDataJson;
  return concat(authenticatorData, sha256(bytes));
}

function bigintFromBytes(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt("0x" + toHex(bytes));
}

function bytes32(n: bigint): Uint8Array {
  return fromHex(n.toString(16).padStart(64, "0"));
}

function splitRs(rs: Uint8Array): { r: bigint; s: bigint } {
  if (rs.length !== 64) throw new RangeError("signature must be 64 bytes (r || s)");
  const r = bigintFromBytes(rs.subarray(0, 32));
  const s = bigintFromBytes(rs.subarray(32));
  if (r === 0n || r >= P256_ORDER || s === 0n || s >= P256_ORDER) throw new RangeError("r or s out of range");
  return { r, s };
}

/** r || s, 64 bytes. Returns the low-S form: if s > n/2 it becomes n - s. */
export function normalizeLowS(rs: Uint8Array): Uint8Array {
  const { r, s } = splitRs(rs);
  return concat(bytes32(r), bytes32(s > P256_HALF_ORDER ? P256_ORDER - s : s));
}

export function isLowS(rs: Uint8Array): boolean {
  return splitRs(rs).s <= P256_HALF_ORDER;
}

/** Reads one DER INTEGER at `at`; returns its value and where the next element starts. */
function readDerInteger(der: Uint8Array, at: number): { value: bigint; next: number } {
  if (der[at] !== 0x02) throw new SyntaxError("DER signature: expected an INTEGER");
  const len = der[at + 1];
  if (len === undefined || len === 0 || len >= 0x80) throw new SyntaxError("DER signature: bad INTEGER length");
  const body = der.subarray(at + 2, at + 2 + len);
  if (body.length !== len) throw new SyntaxError("DER signature: truncated");
  if ((body[0]! & 0x80) !== 0) throw new SyntaxError("DER signature: negative INTEGER");
  return { value: bigintFromBytes(body), next: at + 2 + len };
}

/**
 * ASN.1 DER ECDSA signature (what `navigator.credentials.get` returns) to 64 bytes r || s in low-S form.
 * Strict: exactly one SEQUENCE of two positive INTEGERs and nothing after it.
 */
export function derToRawLowS(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) throw new SyntaxError("DER signature: expected a SEQUENCE");
  const seqLen = der[1];
  if (seqLen === undefined || seqLen >= 0x80) throw new SyntaxError("DER signature: bad SEQUENCE length");
  if (der.length !== 2 + seqLen) throw new SyntaxError("DER signature: length does not match");
  const r = readDerInteger(der, 2);
  const s = readDerInteger(der, r.next);
  if (s.next !== der.length) throw new SyntaxError("DER signature: trailing bytes");
  if (r.value === 0n || r.value >= P256_ORDER || s.value === 0n || s.value >= P256_ORDER) throw new RangeError("r or s out of range");
  return normalizeLowS(concat(bytes32(r.value), bytes32(s.value)));
}

/** `WebAuthnSigData { signature: BytesN<64>, authenticator_data: Bytes, client_data: Bytes }` as an ScVal map. */
export function webAuthnSigDataScVal(parts: {
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array | string;
}): xdr.ScVal {
  if (parts.signature.length !== 64) throw new RangeError("signature must be 64 bytes");
  const clientData = typeof parts.clientDataJson === "string" ? utf8(parts.clientDataJson) : parts.clientDataJson;
  return symbolMap([
    ["signature", xdr.ScVal.scvBytes(parts.signature)],
    ["authenticator_data", xdr.ScVal.scvBytes(parts.authenticatorData)],
    ["client_data", xdr.ScVal.scvBytes(clientData)],
  ]);
}

/**
 * `AuthPayload { signers: Map<Signer, Bytes>, context_rule_ids: Vec<u32> }`. The `Bytes` value of a WebAuthn signer
 * is the XDR of its `WebAuthnSigData`. One signer only.
 */
export function authPayloadScVal(signers: Array<{ signer: xdr.ScVal; sigData: xdr.ScVal }>, contextRuleIds: readonly number[]): xdr.ScVal {
  if (signers.length !== 1) throw new Error("authPayloadScVal supports exactly one signer");
  const only = signers[0]!;
  const signerMap = xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: only.signer, val: xdr.ScVal.scvBytes(only.sigData.toXDR()) })]);
  return symbolMap([
    ["signers", signerMap],
    ["context_rule_ids", u32Vec(contextRuleIds)],
  ]);
}
