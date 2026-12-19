import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { entryDifferences, entryFromBase64, entryToBase64, signatureExpirationOf } from "./entries.js";
import { withExpirationAndSignature } from "./smartAccount.js";
import { buildEntry } from "./server/testSupport/entries.js";
import { accountAddress, contractAddress } from "./server/testSupport/fakeChain.js";
import { fixture } from "./server/testSupport/fixtures.js";

const sac = contractAddress("sac");
const transfer = { from: contractAddress("from"), to: accountAddress("to"), amount: 25_000_000n };
const base = buildEntry({ transfer, contract: sac });

describe("entryDifferences", () => {
  it("is empty for the same entry and for one that only gained a signature and an expiration", () => {
    assert.deepEqual(entryDifferences(base, base), []);
    const signed = withExpirationAndSignature(base, 123_456, xdr.ScVal.scvBytes(Buffer.from("signature")));
    assert.deepEqual(entryDifferences(base, signed), []);
    assert.equal(signatureExpirationOf(signed), 123_456);
    assert.equal(signatureExpirationOf(base), 0);
  });

  it("names the nonce when only the nonce changed", () => {
    assert.deepEqual(entryDifferences(base, buildEntry({ transfer, contract: sac, nonce: 7n })), ["nonce"]);
  });

  it("names the address when the credentials belong to someone else", () => {
    assert.deepEqual(entryDifferences(base, buildEntry({ transfer, contract: sac, credentialsAddress: contractAddress("other") })), ["address"]);
  });

  it("names the invocation when the amount, recipient, function, contract or sub-invocations differ", () => {
    const variants = [
      buildEntry({ transfer: { ...transfer, amount: 26_000_000n }, contract: sac }),
      buildEntry({ transfer: { ...transfer, to: accountAddress("someone else") }, contract: sac }),
      buildEntry({ transfer, contract: sac, fn: "approve" }),
      buildEntry({ transfer, contract: contractAddress("another contract") }),
      buildEntry({ transfer, contract: sac, subInvocations: [buildEntry({ transfer, contract: sac }).rootInvocation] }),
    ];
    for (const [i, v] of variants.entries()) assert.deepEqual(entryDifferences(base, v), ["rootInvocation"], `variant ${i}`);
  });

  it("reports every part that differs", () => {
    const other = buildEntry({ transfer: { ...transfer, amount: 1n }, contract: sac, nonce: 9n, credentialsAddress: contractAddress("x") });
    assert.deepEqual(entryDifferences(base, other).sort(), ["address", "nonce", "rootInvocation"]);
  });

  it("names the credentials type when v1 is swapped for v2", () => {
    assert.deepEqual(entryDifferences(base, buildEntry({ transfer, contract: sac, version: "v1" })), ["credentialsType"]);
  });

  it("names the credentials type for source-account credentials", () => {
    const sourceAccount = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: base.rootInvocation });
    assert.deepEqual(entryDifferences(base, sourceAccount), ["credentialsType"]);
    assert.equal(signatureExpirationOf(sourceAccount), undefined);
  });
});

describe("entry encoding", () => {
  it("round-trips base64 and rejects garbage", () => {
    assert.equal(entryToBase64(entryFromBase64(entryToBase64(base))), entryToBase64(base));
    assert.throws(() => entryFromBase64("AAAA"));
    assert.throws(() => entryFromBase64(""));
  });
});

describe("with the golden vector samples", () => {
  const prepared = entryFromBase64(fixture("prepare").response.authEntryXdr as string);
  const submit = fixture("submit").request as { signedAuthEntryXdr: string; signatureExpirationLedger: number };
  const signed = entryFromBase64(submit.signedAuthEntryXdr);

  it("the signed sample equals the prepared sample except for signature and expiration", () => {
    assert.deepEqual(entryDifferences(prepared, signed), []);
    assert.equal(signatureExpirationOf(signed), submit.signatureExpirationLedger);
    assert.notEqual(signatureExpirationOf(prepared), submit.signatureExpirationLedger);
  });

  it("changing one byte of the amount in the signed sample is caught", () => {
    const text = Buffer.from(submit.signedAuthEntryXdr, "base64");
    const amount = Buffer.from(25_000_000n.toString(16).padStart(16, "0"), "hex"); // low 64 bits of the i128
    const at = text.indexOf(amount);
    assert.ok(at > 0, "the amount is present in the entry bytes");
    text[at + amount.length - 1]! ^= 0x01;
    assert.deepEqual(entryDifferences(prepared, xdr.SorobanAuthorizationEntry.fromXDR(text)), ["rootInvocation"]);
  });
});
