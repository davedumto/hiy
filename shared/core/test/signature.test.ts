import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P256_HALF_ORDER, P256_ORDER, completeEntry, derToRawLowS, externalSignerScVal, fromHex, isLowS, normalizeLowS, signingRequest, toBase64Url, utf8, concat, toHex } from "../src/index.ts";
import { ME, FRIEND, entryFor, rsToDer, transferInv } from "./helpers.ts";

const be32 = (n: bigint): Uint8Array => fromHex(n.toString(16).padStart(64, "0"));
const R = 0x1234567890abcdefn << 128n | 0xfedcba0987654321n;

describe("DER signature to low-S r||s", () => {
  it("a low-S signature passes through unchanged", () => {
    const rs = concat(be32(R), be32(5n));
    assert.equal(toHex(derToRawLowS(rsToDer(rs))), toHex(rs));
  });
  it("a high-S signature becomes n - s", () => {
    const high = P256_HALF_ORDER + 1000n;
    const out = derToRawLowS(rsToDer(concat(be32(R), be32(high))));
    assert.equal(toHex(out), toHex(concat(be32(R), be32(P256_ORDER - high))));
    assert.equal(isLowS(out), true);
  });
  it("s exactly n/2 is already low", () => assert.equal(toHex(derToRawLowS(rsToDer(concat(be32(R), be32(P256_HALF_ORDER))))), toHex(concat(be32(R), be32(P256_HALF_ORDER)))));
  it("short integers (leading zero bytes dropped by DER) are padded back to 32 bytes", () => {
    const out = derToRawLowS(Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x07, 0x02, 0x01, 0x09]));
    assert.equal(out.length, 64);
    assert.equal(out[31], 7);
    assert.equal(out[63], 9);
  });
  it("an integer with the top bit set carries a zero pad byte, which is removed", () => {
    const r = concat(Uint8Array.of(0xff), new Uint8Array(31).fill(1));
    const out = derToRawLowS(rsToDer(concat(r, be32(3n))));
    assert.equal(toHex(out.subarray(0, 32)), toHex(r));
  });
  const bad: Array<[string, number[]]> = [
    ["not a sequence", [0x31, 0x06, 0x02, 0x01, 0x07, 0x02, 0x01, 0x09]],
    ["sequence length too long", [0x30, 0x07, 0x02, 0x01, 0x07, 0x02, 0x01, 0x09]],
    ["sequence length too short", [0x30, 0x05, 0x02, 0x01, 0x07, 0x02, 0x01, 0x09]],
    ["trailing bytes inside the sequence", [0x30, 0x07, 0x02, 0x01, 0x07, 0x02, 0x01, 0x09, 0x00]],
    ["first element is not an integer", [0x30, 0x06, 0x04, 0x01, 0x07, 0x02, 0x01, 0x09]],
    ["second element is not an integer", [0x30, 0x06, 0x02, 0x01, 0x07, 0x04, 0x01, 0x09]],
    ["negative r", [0x30, 0x06, 0x02, 0x01, 0x87, 0x02, 0x01, 0x09]],
    ["zero r", [0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x09]],
    ["zero s", [0x30, 0x06, 0x02, 0x01, 0x07, 0x02, 0x01, 0x00]],
    ["empty integer", [0x30, 0x04, 0x02, 0x00, 0x02, 0x00]],
    ["truncated", [0x30, 0x06, 0x02, 0x01, 0x07, 0x02, 0x05, 0x09]],
    ["empty input", []],
  ];
  for (const [name, bytes] of bad) it(`refuses: ${name}`, () => assert.throws(() => derToRawLowS(Uint8Array.from(bytes))));
  it("refuses r or s at or above the curve order", () => {
    assert.throws(() => derToRawLowS(rsToDer(concat(be32(P256_ORDER), be32(1n)))), RangeError);
    assert.throws(() => derToRawLowS(rsToDer(concat(be32(1n), be32(P256_ORDER)))), RangeError);
  });
  it("normalizeLowS refuses a signature that is not 64 bytes", () => assert.throws(() => normalizeLowS(new Uint8Array(63)), RangeError));
});

describe("completing an entry from a browser assertion", () => {
  const passphrase = "Test SDF Network ; September 2015";
  const entry = entryFor(ME, transferInv(ME, FRIEND, 20_000_000n));
  const signer = externalSignerScVal("CB5JK6RG2GZQLTWKYYAUY2CKRYII6Z2RQHKTXHKHZQH5AX4AXKB5H3Y7", new Uint8Array(70).fill(4));
  const request = signingRequest({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000 });
  const authenticatorData = new Uint8Array(37).fill(1);
  const der = rsToDer(concat(be32(R), be32(9n)));
  const clientData = (challenge: string, type = "webauthn.get"): Uint8Array => utf8(JSON.stringify({ type, challenge, origin: "https://hiy-passkey.vercel.app" }));

  it("the challenge is 43 characters of base64url and one rule id is listed for the one context", () => {
    assert.match(request.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(request.contextRuleIds, [0]);
  });
  it("accepts an assertion for this entry", () => {
    const signed = completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000, signer, assertion: { authenticatorData, clientDataJson: clientData(request.challenge), signatureDer: der } });
    assert.equal(signed.credentials.type, "sorobanCredentialsAddressV2");
  });
  it("refuses an assertion for another challenge", () => {
    assert.throws(() => completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000, signer, assertion: { authenticatorData, clientDataJson: clientData(toBase64Url(new Uint8Array(32))), signatureDer: der } }), /something else/);
  });
  it("refuses a different expiration ledger than the one the challenge was made for", () => {
    assert.throws(() => completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1001, signer, assertion: { authenticatorData, clientDataJson: clientData(request.challenge), signatureDer: der } }), /something else/);
  });
  it("refuses a create-type assertion (webauthn.create)", () => {
    assert.throws(() => completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000, signer, assertion: { authenticatorData, clientDataJson: clientData(request.challenge, "webauthn.create"), signatureDer: der } }), /something else/);
  });
  it("refuses client data that is not JSON", () => {
    assert.throws(() => completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000, signer, assertion: { authenticatorData, clientDataJson: utf8("nope"), signatureDer: der } }));
  });
  it("refuses a malformed signature", () => {
    assert.throws(() => completeEntry({ entry, networkPassphrase: passphrase, signatureExpirationLedger: 1000, signer, assertion: { authenticatorData, clientDataJson: clientData(request.challenge), signatureDer: Uint8Array.of(1, 2, 3) } }));
  });
});
