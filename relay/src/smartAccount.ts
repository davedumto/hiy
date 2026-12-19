/**
 * Encoding for the OpenZeppelin WebAuthn smart account (stellar-contracts v0.8.0), offline.
 *
 * Everything here is pure: no network, no clock, no randomness except `generateSoftwarePasskey`.
 * The Swift client must reproduce these bytes exactly (D-010); `docs/vectors/auth-digest.json`
 * is the contract between the two.
 *
 * What gets signed, in order (D-016):
 *   1. The Soroban host hashes a `HashIdPreimage` for the auth entry. That hash is the
 *      `signature_payload` handed to the account's `__check_auth`.
 *   2. The account builds `AuthDigestPreimage { account, signature_payload, context_rule_ids }`
 *      and takes `digest = sha256(XDR(that struct as an ScVal map))`.
 *   3. The WebAuthn challenge is `base64url_nopad(digest)`.
 *   4. The authenticator signs `sha256(authenticatorData || sha256(clientDataJSON))`.
 *   5. The host requires the ECDSA `s` value to be in its low half (ordering, not the verifier).
 */
import { createHash, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { Address, xdr } from "@stellar/stellar-sdk";

/** The Default context rule is the first one added by the account constructor, so its id is 0. */
export const DEFAULT_CONTEXT_RULE_ID = 0;

/** NIST P-256 group order n, and floor(n / 2). A valid Soroban signature has s <= HALF_ORDER. */
export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export const P256_HALF_ORDER = P256_ORDER >> 1n;

/** WebAuthn authenticator data flags. */
export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;

/** The OZ account rejects `key_data` longer than 256 bytes (MAX_EXTERNAL_KEY_SIZE). */
export const MAX_KEY_DATA_BYTES = 256;

export function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

export function base64UrlNoPad(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

// ---------------------------------------------------------------------------
// Signer and key data
// ---------------------------------------------------------------------------

/** `key_data` for a WebAuthn signer: the 65-byte uncompressed P-256 key, then the credential id. */
export function webAuthnKeyData(publicKey65: Uint8Array, credentialId: Uint8Array): Buffer {
  if (publicKey65.length !== 65 || publicKey65[0] !== 0x04) {
    throw new RangeError("public key must be 65 bytes, uncompressed (0x04 || x || y)");
  }
  if (credentialId.length === 0) throw new RangeError("credential id must not be empty");
  const keyData = Buffer.concat([publicKey65, credentialId]);
  if (keyData.length > MAX_KEY_DATA_BYTES) {
    throw new RangeError(`key_data is ${keyData.length} bytes; the account accepts at most ${MAX_KEY_DATA_BYTES}`);
  }
  return keyData;
}

/** An ScVal map with Symbol keys, sorted by key as the host requires for contract structs. */
export function symbolMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  const sorted = [...entries].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]![0] === sorted[i - 1]![0]) throw new Error(`duplicate map key ${sorted[i]![0]}`);
  }
  return xdr.ScVal.scvMap(sorted.map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })));
}

/** `Signer::External(verifier, key_data)`: a tuple-variant enum is `Vec[Symbol(variant), ...fields]`. */
export function externalSignerScVal(verifier: string, keyData: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    new Address(verifier).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(keyData)),
  ]);
}

function u32Vec(ids: readonly number[]): xdr.ScVal {
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new RangeError(`invalid u32: ${id}`);
  }
  return xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvU32(id)));
}

// ---------------------------------------------------------------------------
// Host signature payload, auth digest, challenge
// ---------------------------------------------------------------------------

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

/** The `HashIdPreimage` the Soroban host hashes to get the `signature_payload` for an auth entry. */
export function hostSignaturePreimage(input: HostPayloadInput): xdr.HashIdPreimage {
  const networkId = sha256(Buffer.from(input.networkPassphrase));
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
export function hostSignaturePayload(input: HostPayloadInput): Buffer {
  return sha256(hostSignaturePreimage(input).toXDR());
}

/** `AuthDigestPreimage { account, context_rule_ids, signature_payload }` as the ScVal map the account hashes. */
export function authDigestPreimageScVal(
  account: Address,
  signaturePayload: Uint8Array,
  contextRuleIds: readonly number[],
): xdr.ScVal {
  if (signaturePayload.length !== 32) throw new RangeError("signature_payload must be 32 bytes");
  return symbolMap([
    ["account", account.toScVal()],
    ["signature_payload", xdr.ScVal.scvBytes(Buffer.from(signaturePayload))],
    ["context_rule_ids", u32Vec(contextRuleIds)],
  ]);
}

export interface AuthDigest {
  /** XDR of the `AuthDigestPreimage` ScVal, the bytes that are hashed. */
  preimageXdr: Buffer;
  digest: Buffer;
  /** `base64url_nopad(digest)`, 43 characters. This is the WebAuthn challenge. */
  challenge: string;
}

export function authDigest(
  account: Address,
  signaturePayload: Uint8Array,
  contextRuleIds: readonly number[],
): AuthDigest {
  const preimageXdr = Buffer.from(authDigestPreimageScVal(account, signaturePayload, contextRuleIds).toXDR());
  const digest = sha256(preimageXdr);
  return { preimageXdr, digest, challenge: base64UrlNoPad(digest) };
}

// ---------------------------------------------------------------------------
// WebAuthn assertion pieces
// ---------------------------------------------------------------------------

/**
 * clientDataJSON as a browser or Apple's AuthenticationServices would produce it. The OZ verifier
 * reads only `type` and `challenge`; `origin` is included because a real assertion carries it.
 */
export function buildClientDataJson(challenge: string, origin: string, type = "webauthn.get"): string {
  return JSON.stringify({ type, challenge, origin });
}

/** `rpIdHash (32) || flags (1) || signCount (4, big endian)`. 37 bytes, no extensions. */
export function buildAuthenticatorData(rpId: string, flags: number, signCount = 0): Buffer {
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xff) throw new RangeError("flags must be one byte");
  if (!Number.isInteger(signCount) || signCount < 0 || signCount > 0xffffffff) throw new RangeError("invalid signCount");
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount);
  return Buffer.concat([sha256(Buffer.from(rpId)), Buffer.from([flags]), counter]);
}

/** The bytes the authenticator's ECDSA-SHA256 signature covers: `authenticatorData || sha256(clientDataJSON)`. */
export function webAuthnSignedMessage(authenticatorData: Uint8Array, clientDataJson: string): Buffer {
  return Buffer.concat([authenticatorData, sha256(Buffer.from(clientDataJson))]);
}

/** r || s, 64 bytes. Returns the low-S form: if s > n/2 it becomes n - s. */
export function normalizeLowS(rs: Uint8Array): Buffer {
  const { r, s } = splitRs(rs);
  return joinRs(r, s > P256_HALF_ORDER ? P256_ORDER - s : s);
}

/** The other valid encoding of the same signature: s -> n - s. Used to build a high-S negative case. */
export function flipS(rs: Uint8Array): Buffer {
  const { r, s } = splitRs(rs);
  return joinRs(r, P256_ORDER - s);
}

export function isLowS(rs: Uint8Array): boolean {
  return splitRs(rs).s <= P256_HALF_ORDER;
}

function splitRs(rs: Uint8Array): { r: bigint; s: bigint } {
  if (rs.length !== 64) throw new RangeError("signature must be 64 bytes (r || s)");
  const buf = Buffer.from(rs);
  const r = BigInt("0x" + buf.subarray(0, 32).toString("hex"));
  const s = BigInt("0x" + buf.subarray(32).toString("hex"));
  if (r === 0n || r >= P256_ORDER || s === 0n || s >= P256_ORDER) throw new RangeError("r or s out of range");
  return { r, s };
}

function joinRs(r: bigint, s: bigint): Buffer {
  return Buffer.from(r.toString(16).padStart(64, "0") + s.toString(16).padStart(64, "0"), "hex");
}

/** `WebAuthnSigData { signature: BytesN<64>, authenticator_data: Bytes, client_data: Bytes }` as an ScVal map. */
export function webAuthnSigDataScVal(parts: {
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: string;
}): xdr.ScVal {
  if (parts.signature.length !== 64) throw new RangeError("signature must be 64 bytes");
  return symbolMap([
    ["signature", xdr.ScVal.scvBytes(Buffer.from(parts.signature))],
    ["authenticator_data", xdr.ScVal.scvBytes(Buffer.from(parts.authenticatorData))],
    ["client_data", xdr.ScVal.scvBytes(Buffer.from(parts.clientDataJson))],
  ]);
}

/**
 * `AuthPayload { signers: Map<Signer, Bytes>, context_rule_ids: Vec<u32> }`. The `Bytes` value of a
 * WebAuthn signer is the XDR of its `WebAuthnSigData`. One signer only: the host orders map keys by
 * ScVal comparison and we do not implement that ordering for several signers.
 */
export function authPayloadScVal(
  signers: Array<{ signer: xdr.ScVal; sigData: xdr.ScVal }>,
  contextRuleIds: readonly number[],
): xdr.ScVal {
  if (signers.length !== 1) throw new Error("authPayloadScVal supports exactly one signer");
  const only = signers[0]!;
  const signerMap = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: only.signer, val: xdr.ScVal.scvBytes(only.sigData.toXDR()) }),
  ]);
  return symbolMap([
    ["signers", signerMap],
    ["context_rule_ids", u32Vec(contextRuleIds)],
  ]);
}

// ---------------------------------------------------------------------------
// Software passkey (stands in for the Secure Enclave in tests and the e2e script)
// ---------------------------------------------------------------------------

export interface SoftwarePasskey {
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** 0x04 || x || y */
  publicKey65: Buffer;
}

export function generateSoftwarePasskey(): SoftwarePasskey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  // SPKI for P-256 ends with the 65-byte uncompressed point.
  const spki = publicKey.export({ type: "spki", format: "der" });
  const publicKey65 = Buffer.from(spki.subarray(spki.length - 65));
  if (publicKey65[0] !== 0x04) throw new Error("unexpected SPKI layout: point is not uncompressed");
  return { privateKey, publicKey, publicKey65 };
}

/** ECDSA-SHA256 over `message`, returned as 64-byte r || s in low-S form. */
export function signLowS(privateKey: KeyObject, message: Uint8Array): Buffer {
  return normalizeLowS(sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }));
}

/** Local check that `rs` verifies for `message` under `publicKey` (accepts either S form). */
export function verifyRs(publicKey: KeyObject, message: Uint8Array, rs: Uint8Array): boolean {
  return verify("sha256", message, { key: publicKey, dsaEncoding: "ieee-p1363" }, rs);
}

// ---------------------------------------------------------------------------
// Building an assertion and signing an auth entry
// ---------------------------------------------------------------------------

export interface AssertionOptions {
  rpId: string;
  origin: string;
  /** Authenticator flags. Default UP | UV, which the OZ verifier requires. */
  flags?: number;
  signCount?: number;
  /** Default "webauthn.get". Anything else must be rejected by the verifier. */
  clientDataType?: string;
  /** Produce the high-S twin of the signature instead of the low-S form. For negative tests only. */
  highS?: boolean;
  /** Sign this challenge instead of the computed one. For negative tests only. */
  challengeOverride?: string;
}

export interface Assertion {
  authenticatorData: Buffer;
  clientDataJson: string;
  /** r || s, 64 bytes. */
  signature: Buffer;
  /** The `WebAuthnSigData` ScVal. */
  sigData: xdr.ScVal;
}

/** What an authenticator would return for `challenge`, signed by `privateKey`. */
export function buildAssertion(privateKey: KeyObject, challenge: string, options: AssertionOptions): Assertion {
  const authenticatorData = buildAuthenticatorData(options.rpId, options.flags ?? FLAG_UP | FLAG_UV, options.signCount ?? 0);
  const clientDataJson = buildClientDataJson(options.challengeOverride ?? challenge, options.origin, options.clientDataType);
  const lowS = signLowS(privateKey, webAuthnSignedMessage(authenticatorData, clientDataJson));
  const signature = options.highS ? flipS(lowS) : lowS;
  return {
    authenticatorData,
    clientDataJson,
    signature,
    sigData: webAuthnSigDataScVal({ signature, authenticatorData, clientDataJson }),
  };
}

/** The address credentials of an auth entry: which version, who, and the nonce. */
export function inspectEntry(entry: xdr.SorobanAuthorizationEntry): {
  version: CredentialsVersion;
  address: Address;
  nonce: bigint;
} {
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
  const next = new xdr.SorobanAddressCredentials({
    address: base.address,
    nonce: base.nonce,
    signatureExpirationLedger,
    signature,
  });
  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: entry.rootInvocation,
    credentials:
      c.type === "sorobanCredentialsAddressV2"
        ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(next)
        : xdr.SorobanCredentials.sorobanCredentialsAddress(next),
  });
}

export interface SignedEntry {
  signedEntry: xdr.SorobanAuthorizationEntry;
  /** Every intermediate value, in the order it is computed. These are the golden vectors. */
  steps: {
    credentialsVersion: CredentialsVersion;
    nonce: bigint;
    signatureExpirationLedger: number;
    hostSignaturePreimageXdr: Buffer;
    hostSignaturePayload: Buffer;
    authDigestPreimageXdr: Buffer;
    authDigest: Buffer;
    challenge: string;
    assertion: Assertion;
    sigDataXdr: Buffer;
    authPayloadXdr: Buffer;
  };
}

/**
 * Sign a recorded auth entry with a (software) passkey: host payload, auth digest, challenge,
 * assertion, then WebAuthnSigData and AuthPayload placed in the entry's credentials.
 */
/**
 * One context rule id per authorization context: the root call and every sub-invocation each count (OZ
 * ContextRuleIdsLengthMismatch, #3014, otherwise). A plain transfer has one context; an escrow `create_claim` has two.
 */
export function defaultContextRuleIds(root: xdr.SorobanAuthorizedInvocation): number[] {
  const count = (i: xdr.SorobanAuthorizedInvocation): number => 1 + i.subInvocations.reduce((n: number, sub: xdr.SorobanAuthorizedInvocation) => n + count(sub), 0);
  return Array.from({ length: count(root) }, () => DEFAULT_CONTEXT_RULE_ID);
}

export function signAuthEntry(args: {
  entry: xdr.SorobanAuthorizationEntry;
  networkPassphrase: string;
  signatureExpirationLedger: number;
  /** The `Signer::External` ScVal that is registered on the account. */
  signer: xdr.ScVal;
  /** The key that signs. Normally the signer's own key; a different key is a negative test. */
  privateKey: KeyObject;
  assertion: AssertionOptions;
  contextRuleIds?: readonly number[];
}): SignedEntry {
  const { version, address, nonce } = inspectEntry(args.entry);
  const contextRuleIds = args.contextRuleIds ?? defaultContextRuleIds(args.entry.rootInvocation);

  const hostInput: HostPayloadInput = {
    networkPassphrase: args.networkPassphrase,
    credentials: version,
    nonce,
    signatureExpirationLedger: args.signatureExpirationLedger,
    address,
    invocation: args.entry.rootInvocation,
  };
  const hostPreimage = hostSignaturePreimage(hostInput);
  const payload = sha256(hostPreimage.toXDR());
  const digest = authDigest(address, payload, contextRuleIds);
  const assertion = buildAssertion(args.privateKey, digest.challenge, args.assertion);
  const authPayload = authPayloadScVal([{ signer: args.signer, sigData: assertion.sigData }], contextRuleIds);

  return {
    signedEntry: withExpirationAndSignature(args.entry, args.signatureExpirationLedger, authPayload),
    steps: {
      credentialsVersion: version,
      nonce,
      signatureExpirationLedger: args.signatureExpirationLedger,
      hostSignaturePreimageXdr: Buffer.from(hostPreimage.toXDR()),
      hostSignaturePayload: payload,
      authDigestPreimageXdr: digest.preimageXdr,
      authDigest: digest.digest,
      challenge: digest.challenge,
      assertion,
      sigDataXdr: Buffer.from(assertion.sigData.toXDR()),
      authPayloadXdr: Buffer.from(authPayload.toXDR()),
    },
  };
}
