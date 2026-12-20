import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { concat, fromHex, isLowS, toHex } from "../../../shared/core/src/index.ts";
import { decodeCbor, decodeCborPrefix, CborError } from "../src/wallet/cbor.ts";
import { PasskeyError, browserPasskeys, classifyPasskeyError, publicKeyFromAttestation, publicKeyFromSpki, type CredentialsLike } from "../src/wallet/webauthn.ts";
import { RP_ID, point65, spkiOf } from "./wallet/fakes.ts";

// A tiny CBOR writer, only for building test attestations.
const head = (major: number, n: number): number[] => (n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255]);
const bytes = (b: Uint8Array): number[] => [...head(2, b.length), ...b];
const text = (s: string): number[] => [...head(3, s.length), ...new TextEncoder().encode(s)];
const int = (n: number): number[] => (n >= 0 ? head(0, n) : head(1, -1 - n));

function coseKey(point: Uint8Array, over: { kty?: number; crv?: number } = {}): Uint8Array {
  return Uint8Array.from([...head(5, 5), ...int(1), ...int(over.kty ?? 2), ...int(3), ...int(-7), ...int(-1), ...int(over.crv ?? 1), ...int(-2), ...bytes(point.slice(1, 33)), ...int(-3), ...bytes(point.slice(33, 65))]);
}

function attestation(id: Uint8Array, point: Uint8Array, over: { flags?: number; key?: Uint8Array } = {}): Uint8Array {
  const authData = concat(new Uint8Array(32), Uint8Array.of(over.flags ?? 0x45), new Uint8Array(4), new Uint8Array(16), Uint8Array.of(id.length >> 8, id.length & 255), id, over.key ?? coseKey(point));
  return Uint8Array.from([...head(5, 3), ...text("fmt"), ...text("none"), ...text("attStmt"), ...head(5, 0), ...text("authData"), ...bytes(authData)]);
}

const keypair = () => generateKeyPairSync("ec", { namedCurve: "P-256" });

describe("CBOR reader", () => {
  it("reads integers, strings, bytes, arrays and maps", () => {
    assert.equal(decodeCbor(Uint8Array.of(0x18, 200)), 200);
    assert.equal(decodeCbor(Uint8Array.of(0x38, 9)), -10);
    assert.equal(decodeCbor(Uint8Array.from(text("hiy"))), "hiy");
    assert.deepEqual(decodeCbor(Uint8Array.from(bytes(Uint8Array.of(1, 2)))), Uint8Array.of(1, 2));
    assert.deepEqual(decodeCbor(Uint8Array.of(0x82, 1, 2)), [1, 2]);
    assert.equal((decodeCbor(Uint8Array.of(0xa1, 1, 2)) as Map<number, number>).get(1), 2);
  });
  it("refuses floats, tags, indefinite lengths, truncated data, trailing bytes and deep nesting", () => {
    for (const bad of [[0xf9, 0, 0], [0xc0, 0], [0x9f, 1, 0xff], [0x42, 1], [0x01, 0x02], new Array(12).fill(0x81).concat([1])]) {
      assert.throws(() => decodeCbor(Uint8Array.from(bad)), CborError, JSON.stringify(bad));
    }
  });
  it("the prefix reader says how much it used", () => {
    assert.equal(decodeCborPrefix(Uint8Array.of(0x01, 0x02)).length, 1);
  });
});

describe("the public key from a passkey", () => {
  it("SPKI: the 65-byte point comes out exactly", () => {
    const { publicKey } = keypair();
    assert.equal(toHex(publicKeyFromSpki(spkiOf(publicKey))), toHex(point65(publicKey)));
  });
  it("SPKI: another curve, a short key, a long key or an altered prefix is refused", () => {
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey;
    const good = spkiOf(keypair().publicKey);
    const altered = good.slice();
    altered[10] = altered[10]! ^ 1;
    for (const bad of [spkiOf(p384), good.slice(0, 90), concat(good, Uint8Array.of(0)), altered, new Uint8Array(0)]) {
      assert.throws(() => publicKeyFromSpki(bad), PasskeyError);
    }
  });
  it("attestation: the id and the point come out exactly, for ids of 16, 32 and 64 bytes", () => {
    for (const len of [16, 32, 64, 255]) {
      const point = point65(keypair().publicKey);
      const id = new Uint8Array(len).map((_, i) => (i * 7 + len) & 255);
      const parsed = publicKeyFromAttestation(attestation(id, point));
      assert.equal(toHex(parsed.credentialId), toHex(id));
      assert.equal(toHex(parsed.publicKey65), toHex(point));
    }
  });
  it("attestation: no credential flag, wrong curve or key type, a short coordinate and garbage are refused", () => {
    const point = point65(keypair().publicKey);
    const id = new Uint8Array(32).fill(7);
    const shortX = Uint8Array.from([...head(5, 5), ...int(1), ...int(2), ...int(3), ...int(-7), ...int(-1), ...int(1), ...int(-2), ...bytes(new Uint8Array(31)), ...int(-3), ...bytes(new Uint8Array(32))]);
    for (const bad of [
      attestation(id, point, { flags: 0x05 }),
      attestation(id, point, { key: coseKey(point, { crv: 2 }) }),
      attestation(id, point, { key: coseKey(point, { kty: 1 }) }),
      attestation(id, point, { key: shortX }),
      Uint8Array.of(1, 2, 3),
      new Uint8Array(0),
      attestation(id, point).slice(0, 60),
    ]) {
      assert.throws(() => publicKeyFromAttestation(bad), PasskeyError);
    }
  });
});

describe("browser errors", () => {
  const named = (name: string) => Object.assign(new Error(name), { name });
  it("a closed prompt is cancelled; the rest keep their meaning", () => {
    assert.equal(classifyPasskeyError(named("NotAllowedError")).kind, "cancelled");
    assert.equal(classifyPasskeyError(named("AbortError")).kind, "cancelled");
    assert.equal(classifyPasskeyError(named("NotSupportedError")).kind, "unsupported");
    assert.equal(classifyPasskeyError(named("SecurityError")).kind, "unsupported");
    assert.equal(classifyPasskeyError(named("TimeoutError")).kind, "timeout");
    assert.equal(classifyPasskeyError(named("UnknownError")).kind, "failed");
    assert.equal(classifyPasskeyError("weird").kind, "failed");
    const already = new PasskeyError("timeout", "x");
    assert.equal(classifyPasskeyError(already), already);
  });
});

describe("the browser adapter", () => {
  const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

  function fakeCredentials(over: { spki?: boolean; id?: Uint8Array; throws?: unknown; nothing?: boolean } = {}) {
    const { publicKey } = keypair();
    const id = over.id ?? new Uint8Array(32).fill(9);
    const seen: Array<{ kind: string; options: any }> = [];
    const credentials: CredentialsLike = {
      async create(options) {
        seen.push({ kind: "create", options });
        if (over.throws) throw over.throws;
        if (over.nothing) return null;
        return {
          rawId: buf(id),
          response: {
            attestationObject: buf(attestation(id, point65(publicKey))),
            ...(over.spki === false ? {} : { getPublicKey: () => buf(spkiOf(publicKey)) }),
          },
        };
      },
      async get(options) {
        seen.push({ kind: "get", options });
        if (over.throws) throw over.throws;
        if (over.nothing) return null;
        // A DER signature with r and s, s deliberately high.
        const r = new Uint8Array(32).fill(1);
        const s = fromHex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550");
        const der = Uint8Array.from([0x30, 69, 2, 32, ...r, 2, 33, 0, ...s]);
        return { rawId: buf(id), response: { authenticatorData: buf(new Uint8Array(37)), clientDataJSON: buf(new Uint8Array(5)), signature: buf(der) } };
      },
    };
    return { credentials, seen, publicKey, id };
  }

  const make = (credentials: CredentialsLike | undefined, allowed = true) => browserPasskeys({ credentials, rpId: RP_ID, allowed, random: (b) => b.fill(3) });

  it("create asks for a discoverable, user-verified ES256 passkey for this domain and returns the key from SPKI", async () => {
    const f = fakeCredentials();
    const made = await make(f.credentials).create("My Hiy");
    const pk = f.seen[0]!.options.publicKey;
    assert.equal(pk.rp.id, RP_ID);
    assert.deepEqual(pk.pubKeyCredParams, [{ type: "public-key", alg: -7 }]);
    assert.equal(pk.authenticatorSelection.residentKey, "required");
    assert.equal(pk.authenticatorSelection.userVerification, "required");
    assert.equal(pk.attestation, "none");
    assert.equal(pk.user.name, "My Hiy");
    assert.equal(pk.challenge.length, 32);
    assert.equal(toHex(made.credentialId), toHex(f.id));
    assert.equal(toHex(made.publicKey65), toHex(point65(f.publicKey)));
  });

  it("create falls back to the attestation object when getPublicKey is missing", async () => {
    const f = fakeCredentials({ spki: false });
    assert.equal(toHex((await make(f.credentials).create("x")).publicKey65), toHex(point65(f.publicKey)));
  });

  it("create refuses a passkey whose attestation names a different id than the browser reported", async () => {
    const f = fakeCredentials({ spki: false });
    const original = f.credentials.create.bind(f.credentials);
    f.credentials.create = async (o) => ({ ...((await original(o)) as object), rawId: buf(new Uint8Array(32).fill(1)) });
    await assert.rejects(() => make(f.credentials).create("x"), (e: PasskeyError) => e.kind === "failed");
  });

  it("create and assert: a closed prompt is cancelled, nothing returned is cancelled, an odd error is failed", async () => {
    const closed = Object.assign(new Error("x"), { name: "NotAllowedError" });
    await assert.rejects(() => make(fakeCredentials({ throws: closed }).credentials).create("x"), (e: PasskeyError) => e.kind === "cancelled");
    await assert.rejects(() => make(fakeCredentials({ nothing: true }).credentials).create("x"), (e: PasskeyError) => e.kind === "cancelled");
    await assert.rejects(() => make(fakeCredentials({ throws: closed }).credentials).assert(new Uint8Array(32)), (e: PasskeyError) => e.kind === "cancelled");
    await assert.rejects(() => make(fakeCredentials({ nothing: true }).credentials).assert(new Uint8Array(32)), (e: PasskeyError) => e.kind === "cancelled");
    await assert.rejects(() => make(fakeCredentials({ throws: new Error("boom") }).credentials).assert(new Uint8Array(32)), (e: PasskeyError) => e.kind === "failed");
  });

  it("nothing works, and nothing is asked of the browser, when passkeys are not allowed here", async () => {
    const f = fakeCredentials();
    for (const api of [make(f.credentials, false), make(undefined)]) {
      assert.equal(api.supported(), false);
      await assert.rejects(() => api.create("x"), (e: PasskeyError) => e.kind === "unsupported");
      await assert.rejects(() => api.assert(new Uint8Array(32)), (e: PasskeyError) => e.kind === "unsupported");
    }
    assert.equal(f.seen.length, 0);
  });

  it("assert names the one passkey when given an id, any when not, requires user verification, and returns a low-S 64-byte signature", async () => {
    const f = fakeCredentials();
    const api = make(f.credentials);
    const challenge = new Uint8Array(32).fill(5);
    const one = await api.assert(challenge, f.id);
    assert.deepEqual(f.seen[0]!.options.publicKey.allowCredentials, [{ type: "public-key", id: f.id }]);
    assert.equal(f.seen[0]!.options.publicKey.userVerification, "required");
    assert.equal(f.seen[0]!.options.publicKey.rpId, RP_ID);
    assert.equal(one.signature.length, 64);
    assert.ok(isLowS(one.signature));
    await api.assert(challenge);
    assert.deepEqual(f.seen[1]!.options.publicKey.allowCredentials, []);
  });

  it("assert refuses a signature that is not DER", async () => {
    const f = fakeCredentials();
    const original = f.credentials.get.bind(f.credentials);
    f.credentials.get = async (o) => {
      const r = (await original(o)) as any;
      return { ...r, response: { ...r.response, signature: buf(new Uint8Array(10)) } };
    };
    await assert.rejects(() => make(f.credentials).assert(new Uint8Array(32)), (e: PasskeyError) => e.kind === "failed");
  });
});
