import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  Address,
  Networks,
  buildAuthorizationEntryPreimage,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_CONTEXT_RULE_ID,
  FLAG_UP,
  FLAG_UV,
  P256_HALF_ORDER,
  P256_ORDER,
  authDigest,
  authPayloadScVal,
  base64UrlNoPad,
  buildAuthenticatorData,
  buildClientDataJson,
  externalSignerScVal,
  flipS,
  generateSoftwarePasskey,
  hostSignaturePayload,
  hostSignaturePreimage,
  isLowS,
  normalizeLowS,
  sha256,
  signLowS,
  symbolMap,
  verifyRs,
  webAuthnKeyData,
  webAuthnSigDataScVal,
  webAuthnSignedMessage,
  type HostPayloadInput,
} from "./smartAccount.js";

// Fixed, public, testnet-shaped addresses (valid strkeys; no funds, no secrets).
const ACCOUNT = new Address("CCUKBPUOGXKEFYXWUOWK2F32S3F4URTGWIQG2NKUT4ATI4V56SKXISYJ");
const OTHER_ACCOUNT = new Address("CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
const VERIFIER = "CB5JK6RG2GZQLTWKYYAUY2CKRYII6Z2RQHKTXHKHZQH5AX4AXKB5H3Y7";
const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

function key65(fill = 0x11): Buffer {
  return Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, fill)]);
}

function invocation(amount: bigint): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(USDC_SAC).toScAddress(),
        functionName: "transfer",
        args: [ACCOUNT.toScVal(), OTHER_ACCOUNT.toScVal(), nativeToScVal(amount, { type: "i128" })],
      }),
    ),
    subInvocations: [],
  });
}

function hostInput(overrides: Partial<HostPayloadInput> = {}): HostPayloadInput {
  return {
    networkPassphrase: Networks.TESTNET,
    credentials: "v2",
    nonce: 1234567890123n,
    signatureExpirationLedger: 6_400_000,
    address: ACCOUNT,
    invocation: invocation(25_000_000n),
    ...overrides,
  };
}

function asMap(v: xdr.ScVal): xdr.ScMapEntry[] {
  assert.equal(v.type, "scvMap");
  const entries = (v as xdr.ScValMap).map;
  assert.ok(entries, "map is present");
  return entries;
}
function asVec(v: xdr.ScVal): xdr.ScVal[] {
  assert.equal(v.type, "scvVec");
  const items = (v as xdr.ScValVec).vec;
  assert.ok(items, "vec is present");
  return items;
}
function bytesOf(v: xdr.ScVal): Buffer {
  assert.equal(v.type, "scvBytes");
  return Buffer.from((v as xdr.ScValBytes).bytes.value);
}
function symOf(v: xdr.ScVal): string {
  assert.equal(v.type, "scvSymbol");
  return String((v as xdr.ScValSymbol).sym);
}
function u32Of(v: xdr.ScVal): number {
  assert.equal(v.type, "scvU32");
  return (v as xdr.ScValU32).u32;
}

/** The map keys of an ScVal map, in order. */
function mapKeys(v: xdr.ScVal): string[] {
  return asMap(v).map((e) => symOf(e.key));
}

describe("webAuthnKeyData", () => {
  it("is the 65-byte key followed by the credential id", () => {
    const cred = Buffer.from("0102030405060708090a0b0c0d0e0f10", "hex");
    const kd = webAuthnKeyData(key65(), cred);
    assert.equal(kd.length, 65 + 16);
    assert.deepEqual(kd.subarray(0, 65), key65());
    assert.deepEqual(kd.subarray(65), cred);
  });
  it("rejects a key that is not 65 bytes, not uncompressed, or has no credential id", () => {
    assert.throws(() => webAuthnKeyData(Buffer.alloc(64, 4), Buffer.from([1])), RangeError);
    assert.throws(() => webAuthnKeyData(Buffer.concat([Buffer.from([0x02]), Buffer.alloc(64)]), Buffer.from([1])), RangeError);
    assert.throws(() => webAuthnKeyData(key65(), Buffer.alloc(0)), RangeError);
  });
  it("enforces the account's 256-byte key_data limit exactly", () => {
    assert.equal(webAuthnKeyData(key65(), Buffer.alloc(191, 1)).length, 256);
    assert.throws(() => webAuthnKeyData(key65(), Buffer.alloc(192, 1)), RangeError);
  });
});

describe("symbolMap", () => {
  it("sorts keys regardless of input order", () => {
    const v = symbolMap([
      ["signature", xdr.ScVal.scvU32(1)],
      ["authenticator_data", xdr.ScVal.scvU32(2)],
      ["client_data", xdr.ScVal.scvU32(3)],
    ]);
    assert.deepEqual(mapKeys(v), ["authenticator_data", "client_data", "signature"]);
  });
  it("rejects duplicate keys", () => {
    assert.throws(() => symbolMap([["a", xdr.ScVal.scvU32(1)], ["a", xdr.ScVal.scvU32(2)]]));
  });
});

describe("externalSignerScVal", () => {
  it("is Vec[Symbol(External), Address(verifier), Bytes(key_data)]", () => {
    const kd = webAuthnKeyData(key65(), Buffer.from([9, 9, 9]));
    const v = xdr.ScVal.fromXDR(externalSignerScVal(VERIFIER, kd).toXDR());
    const items = asVec(v);
    assert.equal(items.length, 3);
    assert.equal(symOf(items[0]!), "External");
    assert.equal(Address.fromScVal(items[1]!).toString(), VERIFIER);
    assert.deepEqual(bytesOf(items[2]!), kd);
  });
});

describe("authDigest", () => {
  const payload = sha256(Buffer.from("payload"));

  it("digest is sha256 of the preimage XDR, and the challenge is its base64url encoding", () => {
    const d = authDigest(ACCOUNT, payload, [DEFAULT_CONTEXT_RULE_ID]);
    assert.deepEqual(d.digest, sha256(d.preimageXdr));
    assert.equal(d.challenge.length, 43);
    assert.match(d.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Buffer.from(d.challenge, "base64url"), d.digest);
    assert.equal(d.challenge, base64UrlNoPad(d.digest));
  });

  it("preimage is a map with keys account, context_rule_ids, signature_payload in that order", () => {
    const d = authDigest(ACCOUNT, payload, [0]);
    const v = xdr.ScVal.fromXDR(d.preimageXdr);
    assert.deepEqual(mapKeys(v), ["account", "context_rule_ids", "signature_payload"]);
    const entries = asMap(v);
    assert.equal(Address.fromScVal(entries[0]!.val).toString(), ACCOUNT.toString());
    assert.deepEqual(asVec(entries[1]!.val).map(u32Of), [0]);
    assert.deepEqual(bytesOf(entries[2]!.val), payload);
  });

  it("changes when the payload, the account, or the rule ids change", () => {
    const base = authDigest(ACCOUNT, payload, [0]).challenge;
    assert.notEqual(authDigest(ACCOUNT, sha256(Buffer.from("other")), [0]).challenge, base);
    assert.notEqual(authDigest(OTHER_ACCOUNT, payload, [0]).challenge, base);
    assert.notEqual(authDigest(ACCOUNT, payload, [1]).challenge, base);
    assert.notEqual(authDigest(ACCOUNT, payload, [0, 0]).challenge, base);
  });

  it("rejects a payload that is not 32 bytes and rule ids that are not u32", () => {
    assert.throws(() => authDigest(ACCOUNT, Buffer.alloc(31), [0]), RangeError);
    assert.throws(() => authDigest(ACCOUNT, Buffer.alloc(33), [0]), RangeError);
    assert.throws(() => authDigest(ACCOUNT, payload, [-1]), RangeError);
    assert.throws(() => authDigest(ACCOUNT, payload, [1.5]), RangeError);
    assert.throws(() => authDigest(ACCOUNT, payload, [2 ** 32]), RangeError);
  });
});

describe("hostSignaturePayload", () => {
  /** Build the auth entry the SDK's own helper needs, so we can compare against it. */
  function entry(version: "v1" | "v2", input: HostPayloadInput): xdr.SorobanAuthorizationEntry {
    const creds = new xdr.SorobanAddressCredentials({
      address: input.address.toScAddress(),
      nonce: input.nonce,
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVec([]),
    });
    return new xdr.SorobanAuthorizationEntry({
      credentials:
        version === "v2"
          ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds)
          : xdr.SorobanCredentials.sorobanCredentialsAddress(creds),
      rootInvocation: input.invocation,
    });
  }

  for (const version of ["v1", "v2"] as const) {
    it(`matches the SDK's own preimage builder for ${version} credentials`, () => {
      const input = hostInput({ credentials: version });
      const sdkPreimage = buildAuthorizationEntryPreimage(
        entry(version, input),
        input.signatureExpirationLedger,
        input.networkPassphrase,
      );
      assert.deepEqual(Buffer.from(hostSignaturePreimage(input).toXDR()), Buffer.from(sdkPreimage.toXDR()));
      assert.deepEqual(hostSignaturePayload(input), sha256(sdkPreimage.toXDR()));
    });
  }

  it("v2 binds the address into the payload; v1 does not", () => {
    assert.notDeepEqual(
      hostSignaturePayload(hostInput({ credentials: "v2", address: ACCOUNT })),
      hostSignaturePayload(hostInput({ credentials: "v2", address: OTHER_ACCOUNT })),
    );
    assert.deepEqual(
      hostSignaturePayload(hostInput({ credentials: "v1", address: ACCOUNT })),
      hostSignaturePayload(hostInput({ credentials: "v1", address: OTHER_ACCOUNT })),
    );
    assert.notDeepEqual(
      hostSignaturePayload(hostInput({ credentials: "v1" })),
      hostSignaturePayload(hostInput({ credentials: "v2" })),
    );
  });

  it("changes with the amount, nonce, expiration ledger and network", () => {
    const base = hostSignaturePayload(hostInput());
    assert.notDeepEqual(hostSignaturePayload(hostInput({ invocation: invocation(25_000_001n) })), base);
    assert.notDeepEqual(hostSignaturePayload(hostInput({ nonce: 1234567890124n })), base);
    assert.notDeepEqual(hostSignaturePayload(hostInput({ signatureExpirationLedger: 6_400_001 })), base);
    assert.notDeepEqual(hostSignaturePayload(hostInput({ networkPassphrase: Networks.PUBLIC })), base);
  });

  it("is 32 bytes", () => {
    assert.equal(hostSignaturePayload(hostInput()).length, 32);
  });
});

describe("WebAuthn assertion pieces", () => {
  it("clientDataJSON has the exact shape and parses back", () => {
    const json = buildClientDataJson("abc", "https://rp.hiy.invalid");
    assert.equal(json, '{"type":"webauthn.get","challenge":"abc","origin":"https://rp.hiy.invalid"}');
    const parsed = JSON.parse(json) as { type: string; challenge: string };
    assert.equal(parsed.type, "webauthn.get");
    assert.equal(parsed.challenge, "abc");
  });

  it("authenticatorData is rpIdHash || flags || big-endian counter, 37 bytes", () => {
    const ad = buildAuthenticatorData("rp.hiy.invalid", FLAG_UP | FLAG_UV, 0x01020304);
    assert.equal(ad.length, 37);
    assert.deepEqual(ad.subarray(0, 32), sha256(Buffer.from("rp.hiy.invalid")));
    assert.equal(ad[32], 0x05);
    assert.deepEqual(ad.subarray(33), Buffer.from([1, 2, 3, 4]));
  });

  it("authenticatorData rejects out-of-range flags and counters", () => {
    assert.throws(() => buildAuthenticatorData("rp", 256, 0), RangeError);
    assert.throws(() => buildAuthenticatorData("rp", -1, 0), RangeError);
    assert.throws(() => buildAuthenticatorData("rp", 5, -1), RangeError);
    assert.throws(() => buildAuthenticatorData("rp", 5, 2 ** 32), RangeError);
  });

  it("the signed message is authenticatorData || sha256(clientDataJSON)", () => {
    const ad = buildAuthenticatorData("rp", 5);
    const msg = webAuthnSignedMessage(ad, "{}");
    assert.equal(msg.length, 37 + 32);
    assert.deepEqual(msg.subarray(0, 37), ad);
    assert.deepEqual(msg.subarray(37), sha256(Buffer.from("{}")));
  });
});

describe("low-S handling", () => {
  const rBytes = Buffer.alloc(32, 0x22);
  const make = (s: bigint) => Buffer.concat([rBytes, Buffer.from(s.toString(16).padStart(64, "0"), "hex")]);

  it("keeps s <= n/2 unchanged, including exactly n/2", () => {
    assert.deepEqual(normalizeLowS(make(1n)), make(1n));
    assert.deepEqual(normalizeLowS(make(P256_HALF_ORDER)), make(P256_HALF_ORDER));
  });
  it("replaces s > n/2 with n - s, starting at n/2 + 1", () => {
    assert.deepEqual(normalizeLowS(make(P256_HALF_ORDER + 1n)), make(P256_ORDER - (P256_HALF_ORDER + 1n)));
    assert.deepEqual(normalizeLowS(make(P256_ORDER - 1n)), make(1n));
  });
  it("never changes r and is idempotent", () => {
    const once = normalizeLowS(make(P256_ORDER - 5n));
    assert.deepEqual(once.subarray(0, 32), rBytes);
    assert.deepEqual(normalizeLowS(once), once);
  });
  it("flipS maps a low-S signature to its high-S twin and back", () => {
    const low = make(12345n);
    const high = flipS(low);
    assert.equal(isLowS(low), true);
    assert.equal(isLowS(high), false);
    assert.deepEqual(flipS(high), low);
  });
  it("rejects wrong length and out-of-range r or s", () => {
    assert.throws(() => normalizeLowS(Buffer.alloc(63, 1)), RangeError);
    assert.throws(() => normalizeLowS(make(0n)), RangeError);
    assert.throws(() => normalizeLowS(make(P256_ORDER)), RangeError);
    assert.throws(() => normalizeLowS(Buffer.concat([Buffer.alloc(32, 0), make(1n).subarray(32)])), RangeError);
  });
});

describe("software passkey", () => {
  it("has a 65-byte uncompressed public key", () => {
    const k = generateSoftwarePasskey();
    assert.equal(k.publicKey65.length, 65);
    assert.equal(k.publicKey65[0], 0x04);
  });

  it("signLowS always yields low-S signatures that verify (50 random signatures)", () => {
    const k = generateSoftwarePasskey();
    for (let i = 0; i < 50; i++) {
      const msg = sha256(Buffer.from(`message ${i}`));
      const rs = signLowS(k.privateKey, msg);
      assert.equal(rs.length, 64);
      assert.equal(isLowS(rs), true);
      assert.equal(verifyRs(k.publicKey, msg, rs), true);
    }
  });

  it("a flipped (high-S) signature still verifies mathematically, which is why the host must reject it", () => {
    const k = generateSoftwarePasskey();
    const msg = Buffer.from("m");
    const high = flipS(signLowS(k.privateKey, msg));
    assert.equal(isLowS(high), false);
    assert.equal(verifyRs(k.publicKey, msg, high), true);
  });

  it("does not verify under a different key or a different message", () => {
    const a = generateSoftwarePasskey();
    const b = generateSoftwarePasskey();
    const rs = signLowS(a.privateKey, Buffer.from("m"));
    assert.equal(verifyRs(b.publicKey, Buffer.from("m"), rs), false);
    assert.equal(verifyRs(a.publicKey, Buffer.from("n"), rs), false);
  });
});

describe("WebAuthnSigData and AuthPayload", () => {
  const sig = Buffer.alloc(64, 7);
  const ad = buildAuthenticatorData("rp", 5);
  const cd = buildClientDataJson("c", "https://o");

  it("WebAuthnSigData keys are sorted: authenticator_data, client_data, signature", () => {
    const v = webAuthnSigDataScVal({ signature: sig, authenticatorData: ad, clientDataJson: cd });
    assert.deepEqual(mapKeys(v), ["authenticator_data", "client_data", "signature"]);
    const e = asMap(v);
    assert.deepEqual(bytesOf(e[0]!.val), ad);
    assert.equal(bytesOf(e[1]!.val).toString(), cd);
    assert.deepEqual(bytesOf(e[2]!.val), sig);
  });

  it("WebAuthnSigData rejects a signature that is not 64 bytes", () => {
    assert.throws(() => webAuthnSigDataScVal({ signature: Buffer.alloc(63), authenticatorData: ad, clientDataJson: cd }), RangeError);
  });

  it("AuthPayload keys are sorted (context_rule_ids, signers) and the signer value is the sig data XDR", () => {
    const signer = externalSignerScVal(VERIFIER, webAuthnKeyData(key65(), Buffer.from([1, 2])));
    const sigData = webAuthnSigDataScVal({ signature: sig, authenticatorData: ad, clientDataJson: cd });
    const payload = xdr.ScVal.fromXDR(authPayloadScVal([{ signer, sigData }], [0]).toXDR());
    assert.deepEqual(mapKeys(payload), ["context_rule_ids", "signers"]);
    const entries = asMap(payload);
    assert.deepEqual(asVec(entries[0]!.val).map(u32Of), [0]);
    const signerEntry = asMap(entries[1]!.val)[0]!;
    assert.deepEqual(Buffer.from(signerEntry.key.toXDR()), Buffer.from(signer.toXDR()));
    assert.deepEqual(bytesOf(signerEntry.val), Buffer.from(sigData.toXDR()));
  });

  it("AuthPayload supports exactly one signer", () => {
    const signer = externalSignerScVal(VERIFIER, webAuthnKeyData(key65(), Buffer.from([1])));
    const sigData = webAuthnSigDataScVal({ signature: sig, authenticatorData: ad, clientDataJson: cd });
    assert.throws(() => authPayloadScVal([], [0]));
    assert.throws(() => authPayloadScVal([{ signer, sigData }, { signer, sigData }], [0, 0]));
  });
});
