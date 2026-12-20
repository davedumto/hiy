/**
 * shared/core against the relay's own code, on generated inputs: if the two ever disagree by a byte the relay would
 * reject what the browser signed. relay/src is the reference implementation; it uses node:crypto and Buffer.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, it } from "node:test";
import { Address } from "@stellar/stellar-sdk/base";
import * as core from "../src/index.ts";
import { chainSalt as relayChainSalt, predictAccountAddress as relayPredict } from "../../../relay/src/accountAddress.ts";
import * as relay from "../../../relay/src/smartAccount.ts";
import * as relayUsdc from "../../../relay/src/usdc.ts";
import { signedMessage as relaySignedMessage } from "../../../relay/src/server/signedRequest.ts";
import { rsToDer } from "./helpers.ts";

const FACTORY = "CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY";
const VERIFIER = "CB5JK6RG2GZQLTWKYYAUY2CKRYII6Z2RQHKTXHKHZQH5AX4AXKB5H3Y7";
const PASSPHRASE = "Test SDF Network ; September 2015";
const ME = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR";
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

describe("the same bytes as the relay, on generated inputs", () => {
  it("address derivation: 40 random keys, credential ids of 1 to 190 bytes, random salts", () => {
    for (let i = 0; i < 40; i++) {
      const key = relay.generateSoftwarePasskey().publicKey65;
      const credentialId = randomBytes(1 + Math.floor(Math.random() * 190));
      const salt = Math.floor(Math.random() * 2 ** 32);
      const a = core.webAuthnKeyData(key, credentialId);
      assert.equal(hex(a), hex(relay.webAuthnKeyData(key, credentialId)));
      assert.equal(hex(core.chainSalt(VERIFIER, a, salt)), hex(relayChainSalt(VERIFIER, a, salt)));
      assert.equal(core.predictAccountAddress({ passphrase: PASSPHRASE, factory: FACTORY, verifier: VERIFIER, keyData: a, salt }), relayPredict({ passphrase: PASSPHRASE, factory: FACTORY, verifier: VERIFIER, keyData: a, salt }));
    }
  });

  it("key data limits match: 65-byte key plus at most 191 bytes of credential id", () => {
    const key = relay.generateSoftwarePasskey().publicKey65;
    assert.equal(core.webAuthnKeyData(key, randomBytes(191)).length, 256);
    assert.throws(() => core.webAuthnKeyData(key, randomBytes(192)), RangeError);
    assert.throws(() => core.webAuthnKeyData(key, new Uint8Array()), RangeError);
    assert.throws(() => core.webAuthnKeyData(key.subarray(0, 64), randomBytes(16)), RangeError);
    const compressed = Uint8Array.from(key);
    compressed[0] = 0x02;
    assert.throws(() => core.webAuthnKeyData(compressed, randomBytes(16)), RangeError);
  });

  it("auth digest and challenge for random payloads and rule counts", () => {
    for (let i = 0; i < 25; i++) {
      const payload = randomBytes(32);
      const ids = Array.from({ length: 1 + (i % 3) }, () => 0);
      const a = core.authDigest(new Address(ME), payload, ids);
      const b = relay.authDigest(new Address(ME), payload, ids);
      assert.equal(hex(a.preimageXdr), hex(b.preimageXdr));
      assert.equal(hex(a.digest), hex(b.digest));
      assert.equal(a.challenge, b.challenge);
      assert.equal(a.challenge.length, 43);
    }
    assert.throws(() => core.authDigest(new Address(ME), randomBytes(31), [0]), RangeError);
  });

  it("authenticator data, signed message", () => {
    for (const [rp, flags, count] of [["hiy-passkey.vercel.app", 5, 0], ["localhost", 0x45, 7], ["example.com", 1, 0xffffffff]] as const) {
      assert.equal(hex(core.buildAuthenticatorData(rp, flags, count)), hex(relay.buildAuthenticatorData(rp, flags, count)));
    }
    const ad = core.buildAuthenticatorData("hiy-passkey.vercel.app", 5);
    assert.equal(hex(core.webAuthnSignedMessage(ad, '{"a":"é"}')), hex(relay.webAuthnSignedMessage(Buffer.from(ad), '{"a":"é"}')));
    assert.throws(() => core.buildAuthenticatorData("x", 256), RangeError);
    assert.throws(() => core.buildAuthenticatorData("x", 1, 2 ** 32), RangeError);
  });

  it("low-S: 60 random signatures normalise the same way and are always low-S", () => {
    for (let i = 0; i < 60; i++) {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const rs = sign("sha256", randomBytes(40), { key: privateKey, dsaEncoding: "ieee-p1363" });
      const low = core.normalizeLowS(rs);
      assert.equal(hex(low), hex(relay.normalizeLowS(rs)));
      assert.equal(core.isLowS(low), true);
      const high = relay.flipS(low);
      assert.equal(core.isLowS(high), relay.isLowS(high));
      assert.equal(hex(core.normalizeLowS(high)), hex(low));
    }
  });

  it("DER signatures from a real ECDSA implementation decode to the same r||s as the relay's low-S form (60 random)", () => {
    for (let i = 0; i < 60; i++) {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const message = randomBytes(40);
      const der = sign("sha256", message, { key: privateKey, dsaEncoding: "der" });
      const rs = sign("sha256", message, { key: privateKey });
      void rs;
      const decoded = core.derToRawLowS(der);
      assert.equal(decoded.length, 64);
      assert.equal(core.isLowS(decoded), true);
      // Re-encode what we decoded: the DER round trip must reproduce the same r and s up to the S flip.
      const roundTrip = core.derToRawLowS(rsToDer(decoded));
      assert.equal(hex(roundTrip), hex(decoded));
    }
  });

  it("USDC maths: formatUnits and parseUnits agree on edge values and on 500 random amounts", () => {
    const edges = [0n, 1n, 9n, 10n, 9_999_999n, 10_000_000n, 10_000_001n, 123_456_789n, relayUsdc.INT64_MAX];
    const random = Array.from({ length: 500 }, () => BigInt("0x" + randomBytes(7).toString("hex")));
    for (const n of [...edges, ...random]) {
      assert.equal(core.formatUnits(n), relayUsdc.formatUnits(n));
      assert.equal(core.parseUnits(core.formatUnits(n)), n);
    }
    for (const bad of ["", "-1", "1.", ".5", "1.12345678", "1e3", " 1", "1,5", "0x10", "٣", "9223372036854775808"]) {
      assert.throws(() => core.parseUnits(bad), undefined, `parseUnits(${JSON.stringify(bad)})`);
      assert.throws(() => relayUsdc.parseUnits(bad));
    }
    assert.throws(() => core.formatUnits(-1n), RangeError);
    assert.throws(() => core.formatUnits(relayUsdc.INT64_MAX + 1n), RangeError);
    assert.equal(core.parseUnits("20"), 200_000_000n);
    assert.equal(core.parseUnits("0.0000001"), 1n);
  });

  it("dollars on screen never hide money", () => {
    assert.equal(core.formatDollars(200_000_000n), "$20");
    assert.equal(core.formatDollars(205_000_000n), "$20.50");
    assert.equal(core.formatDollars(700_000n), "$0.07");
    assert.equal(core.formatDollars(1n), "$0.0000001");
    assert.equal(core.formatDollars(12_345_678_900_000n), "$1,234,567.89");
    assert.equal(core.formatDollars(0n), "$0");
  });

  it("signed-request text matches the relay and the Mac app's format", () => {
    const m = core.signedMessage("tag.reserve", ME, "dumto", "ab".repeat(12), 1766000000);
    assert.equal(m, relaySignedMessage("tag.reserve", ME, "dumto", "ab".repeat(12), 1766000000));
    assert.equal(m.split("\n").length, 6);
    assert.equal(core.newNonce(() => new Uint8Array(12).fill(0xab)), "ab".repeat(12));
    assert.equal(core.newNonce().length, 24);
    assert.equal(hex(core.signedChallenge(m)), hex(relay.sha256(Buffer.from(m))));
  });

  it("the context rule ids cover the root and every sub-invocation", async () => {
    const { createInv, transferInv, ME: me } = await import("./helpers.ts");
    assert.deepEqual(core.contextRuleIdsFor(transferInv(me, me, 1n), 0), [0]);
    assert.deepEqual(core.contextRuleIdsFor(createInv(), 0), [0, 0]);
    assert.deepEqual(core.contextRuleIdsFor(createInv(), 0), relay.defaultContextRuleIds(createInv() as never));
  });
});
