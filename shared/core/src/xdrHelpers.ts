/** The ScVal shapes the OZ smart account reads. Same encoding as relay/src/smartAccount.ts. */
import { Address, xdr } from "@stellar/stellar-sdk/base";
import { MAX_KEY_DATA_BYTES } from "./constants.ts";
import { concat, utf8 } from "./bytes.ts";

/** `key_data` for a WebAuthn signer: the 65-byte uncompressed P-256 key, then the credential id. */
export function webAuthnKeyData(publicKey65: Uint8Array, credentialId: Uint8Array): Uint8Array {
  if (publicKey65.length !== 65 || publicKey65[0] !== 0x04) {
    throw new RangeError("public key must be 65 bytes, uncompressed (0x04 || x || y)");
  }
  if (credentialId.length === 0) throw new RangeError("credential id must not be empty");
  const keyData = concat(publicKey65, credentialId);
  if (keyData.length > MAX_KEY_DATA_BYTES) {
    throw new RangeError(`key_data is ${keyData.length} bytes; the account accepts at most ${MAX_KEY_DATA_BYTES}`);
  }
  return keyData;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** An ScVal map with Symbol keys, sorted by key as the host requires for contract structs. */
export function symbolMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  const sorted = [...entries].sort(([a], [b]) => compareBytes(utf8(a), utf8(b)));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]![0] === sorted[i - 1]![0]) throw new Error(`duplicate map key ${sorted[i]![0]}`);
  }
  return xdr.ScVal.scvMap(sorted.map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })));
}

/** `Signer::External(verifier, key_data)`: a tuple-variant enum is `Vec[Symbol(variant), ...fields]`. */
export function externalSignerScVal(verifier: string, keyData: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("External"), new Address(verifier).toScVal(), xdr.ScVal.scvBytes(keyData)]);
}

export function u32Vec(ids: readonly number[]): xdr.ScVal {
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new RangeError(`invalid u32: ${id}`);
  }
  return xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvU32(id)));
}
