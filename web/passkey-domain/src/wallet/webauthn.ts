/**
 * Passkeys in the browser (D-105): create one, read its public key, sign a challenge with it.
 *
 * Everything that can be decided without a browser is a pure function here and is tested in Node. `browserPasskeys` is the thin
 * adapter over `navigator.credentials`; it takes the container as an argument so a test can hand it a fake.
 */
import { derToRawLowS, equalBytes, concat, fromHex } from "../../../../shared/core/src/index.ts";
import { decodeCborPrefix, CborError, type CborValue } from "./cbor.ts";

export type PasskeyFailure = "cancelled" | "unsupported" | "timeout" | "failed";

/** What went wrong with a passkey, in a form the screens can choose words for. */
export class PasskeyError extends Error {
  constructor(readonly kind: PasskeyFailure, message: string) {
    super(message);
    this.name = "PasskeyError";
  }
}

export interface CreatedPasskey {
  credentialId: Uint8Array;
  /** 65 bytes: 0x04 || x || y. */
  publicKey65: Uint8Array;
}

export interface Assertion {
  credentialId: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
  /** 64 bytes r || s, low-S, as the contract wants it. */
  signature: Uint8Array;
}

export interface PasskeyApi {
  supported(): boolean;
  create(label: string): Promise<CreatedPasskey>;
  /** Signs `challenge`. With `credentialId` only that passkey may answer; without it, any Hiy passkey on this device (recovery). */
  assert(challenge: Uint8Array, credentialId?: Uint8Array): Promise<Assertion>;
}

/** The DER prefix of a P-256 SubjectPublicKeyInfo; the 65-byte point follows. */
const P256_SPKI_PREFIX = fromHex("3059301306072a8648ce3d020106082a8648ce3d030107034200");

/** The 65-byte point from `getPublicKey()`'s SubjectPublicKeyInfo. Refuses any other curve or shape. */
export function publicKeyFromSpki(spki: Uint8Array): Uint8Array {
  if (spki.length !== P256_SPKI_PREFIX.length + 65 || !equalBytes(spki.subarray(0, P256_SPKI_PREFIX.length), P256_SPKI_PREFIX)) {
    throw new PasskeyError("failed", "the passkey's public key is not a P-256 key");
  }
  const point = spki.slice(P256_SPKI_PREFIX.length);
  if (point[0] !== 0x04) throw new PasskeyError("failed", "the passkey's public key is not an uncompressed point");
  return point;
}

/**
 * The same point from the attestation object, for a browser without `getPublicKey()`:
 * CBOR map { authData } -> rpIdHash(32) flags(1) signCount(4) aaguid(16) idLength(2) id COSE key.
 */
export function publicKeyFromAttestation(attestationObject: Uint8Array): { credentialId: Uint8Array; publicKey65: Uint8Array } {
  try {
    const { value: top } = decodeCborPrefix(attestationObject);
    if (!(top instanceof Map)) throw new CborError("the attestation is not a map");
    const authData = top.get("authData");
    if (!(authData instanceof Uint8Array) || authData.length < 55) throw new CborError("no authenticator data");
    if ((authData[32]! & 0x40) === 0) throw new CborError("no credential in the authenticator data");
    const idLength = (authData[53]! << 8) | authData[54]!;
    const idEnd = 55 + idLength;
    if (idLength === 0 || authData.length < idEnd) throw new CborError("the credential id does not fit");
    const credentialId = authData.slice(55, idEnd);
    const { value: cose } = decodeCborPrefix(authData.subarray(idEnd));
    if (!(cose instanceof Map)) throw new CborError("the key is not a map");
    const get = (k: number): CborValue | undefined => cose.get(k);
    const x = get(-2);
    const y = get(-3);
    if (get(1) !== 2 || get(-1) !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      throw new CborError("the key is not a P-256 key");
    }
    return { credentialId, publicKey65: concat(new Uint8Array([0x04]), x, y) };
  } catch (e) {
    if (e instanceof PasskeyError) throw e;
    throw new PasskeyError("failed", e instanceof Error ? e.message : "the attestation could not be read");
  }
}

/** The browser's errors, as a failure kind. A person closing the prompt is `NotAllowedError` (or `AbortError`). */
export function classifyPasskeyError(e: unknown): PasskeyError {
  if (e instanceof PasskeyError) return e;
  const name = typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
  const message = e instanceof Error ? e.message : "the passkey did not answer";
  if (name === "NotAllowedError" || name === "AbortError") return new PasskeyError("cancelled", message);
  if (name === "NotSupportedError" || name === "SecurityError") return new PasskeyError("unsupported", message);
  if (name === "TimeoutError") return new PasskeyError("timeout", message);
  return new PasskeyError("failed", message);
}

/** The part of `navigator.credentials` this file uses. */
export interface CredentialsLike {
  create(options: { publicKey: unknown }): Promise<unknown>;
  get(options: { publicKey: unknown }): Promise<unknown>;
}

export interface BrowserPasskeyDeps {
  credentials: CredentialsLike | undefined;
  /** The domain the passkeys belong to (D-105). */
  rpId: string;
  /** Whether this page may use passkeys at all: secure context, top frame. */
  allowed: boolean;
  random?: (bytes: Uint8Array) => Uint8Array;
}

interface AttestationResponseLike {
  attestationObject: ArrayBuffer;
  getPublicKey?: () => ArrayBuffer | null;
}
interface AssertionResponseLike {
  authenticatorData: ArrayBuffer;
  clientDataJSON: ArrayBuffer;
  signature: ArrayBuffer;
}
interface PublicKeyCredentialLike<R> {
  rawId: ArrayBuffer;
  response: R;
}

const TIMEOUT_MS = 120_000;

export function browserPasskeys(deps: BrowserPasskeyDeps): PasskeyApi {
  const random = deps.random ?? ((b: Uint8Array) => crypto.getRandomValues(b as Uint8Array<ArrayBuffer>));
  const usable = (): CredentialsLike => {
    if (!deps.allowed || !deps.credentials) throw new PasskeyError("unsupported", "passkeys are not available on this page");
    return deps.credentials;
  };
  return {
    supported: () => deps.allowed && deps.credentials !== undefined,

    async create(label) {
      const credentials = usable();
      let credential: PublicKeyCredentialLike<AttestationResponseLike> | null;
      try {
        credential = (await credentials.create({
          publicKey: {
            rp: { id: deps.rpId, name: "Hiy" },
            user: { id: random(new Uint8Array(16)), name: label, displayName: label },
            challenge: random(new Uint8Array(32)),
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
            attestation: "none",
            timeout: TIMEOUT_MS,
          },
        })) as PublicKeyCredentialLike<AttestationResponseLike> | null;
      } catch (e) {
        throw classifyPasskeyError(e);
      }
      if (!credential) throw new PasskeyError("cancelled", "no passkey was made");
      const credentialId = new Uint8Array(credential.rawId);
      const spki = credential.response.getPublicKey?.() ?? null;
      if (spki) return { credentialId, publicKey65: publicKeyFromSpki(new Uint8Array(spki)) };
      const parsed = publicKeyFromAttestation(new Uint8Array(credential.response.attestationObject));
      if (!equalBytes(parsed.credentialId, credentialId)) throw new PasskeyError("failed", "the passkey's id does not match its attestation");
      return { credentialId, publicKey65: parsed.publicKey65 };
    },

    async assert(challenge, credentialId) {
      const credentials = usable();
      let credential: PublicKeyCredentialLike<AssertionResponseLike> | null;
      try {
        credential = (await credentials.get({
          publicKey: {
            rpId: deps.rpId,
            challenge,
            userVerification: "required",
            allowCredentials: credentialId ? [{ type: "public-key", id: credentialId }] : [],
            timeout: TIMEOUT_MS,
          },
        })) as PublicKeyCredentialLike<AssertionResponseLike> | null;
      } catch (e) {
        throw classifyPasskeyError(e);
      }
      if (!credential) throw new PasskeyError("cancelled", "no passkey answered");
      let signature: Uint8Array;
      try {
        signature = derToRawLowS(new Uint8Array(credential.response.signature));
      } catch {
        throw new PasskeyError("failed", "the passkey's signature could not be read");
      }
      return {
        credentialId: new Uint8Array(credential.rawId),
        authenticatorData: new Uint8Array(credential.response.authenticatorData),
        clientDataJson: new Uint8Array(credential.response.clientDataJSON),
        signature,
      };
    },
  };
}
