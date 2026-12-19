import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { fileURLToPath } from "node:url";
import { ATTESTATION_VALIDITY_SECONDS, Attester, attestationDigest, attestationValidUntil, acceptCall, createClaimCall, declineCall, claimIdScVal, optionalAddressScVal, refundCall } from "./escrow.js";
import { contractAddress, accountAddress } from "./testSupport/fakeChain.js";

interface Vector {
  contract: string; claimId: string; recipient: string; validUntil: number; acceptDigest: string; declineDigest: string;
  attesterSeedHex: string; attesterPublicKeyHex: string; acceptSignature: string; declineSignature: string;
}
const vector = JSON.parse(readFileSync(fileURLToPath(new URL("../../../docs/vectors/escrow-attestation.json", import.meta.url)), "utf8")) as Vector;
const input = (op: "accept" | "decline") => ({ op, escrow: vector.contract, claimId: vector.claimId, recipient: vector.recipient, validUntil: vector.validUntil });

describe("attestation (byte-exact with contracts/escrow)", () => {
  it("reproduces the contract's claim and decline digests", () => {
    assert.equal(attestationDigest(input("accept")).toString("hex"), vector.acceptDigest);
    assert.equal(attestationDigest(input("decline")).toString("hex"), vector.declineDigest);
  });

  it("signs to the same bytes as the contract's test signer (ed25519 is deterministic)", () => {
    const attester = new Attester(Keypair.fromRawEd25519Seed(Buffer.from(vector.attesterSeedHex, "hex")));
    assert.equal(attester.publicKeyHex, vector.attesterPublicKeyHex);
    assert.equal(attester.sign(input("accept")).attestation, vector.acceptSignature);
    assert.equal(attester.sign(input("decline")).attestation, vector.declineSignature);
  });

  it("changes with every field it binds", () => {
    const base = attestationDigest(input("accept")).toString("hex");
    const variants = [
      { ...input("accept"), op: "decline" as const },
      { ...input("accept"), escrow: contractAddress("other-escrow") },
      { ...input("accept"), recipient: contractAddress("someone-else") },
      { ...input("accept"), claimId: "ff".repeat(32) },
      { ...input("accept"), validUntil: vector.validUntil + 1 },
    ];
    for (const v of variants) assert.notEqual(attestationDigest(v).toString("hex"), base);
  });

  it("refuses malformed inputs instead of signing them", () => {
    assert.throws(() => attestationDigest({ ...input("accept"), claimId: "00" }), /32 bytes/);
    assert.throws(() => attestationDigest({ ...input("accept"), recipient: "GABC" }), /56-character/);
  });

  it("is valid for 10 minutes and never past the claim's expiry", () => {
    assert.equal(attestationValidUntil(1_000, 1_000_000), 1_000 + ATTESTATION_VALIDITY_SECONDS);
    assert.equal(attestationValidUntil(1_000, 1_100), 1_100);
  });
});

describe("call builders", () => {
  const escrow = contractAddress("escrow");
  const sender = contractAddress("sender");
  const claimId = "ab".repeat(32);

  it("encode Option<Address> as void or the address itself", () => {
    assert.equal(optionalAddressScVal(null).type, "scvVoid");
    assert.equal(optionalAddressScVal(accountAddress("r")).type, "scvAddress");
  });

  it("create_claim has the contract's four arguments in order", () => {
    const call = createClaimCall({ escrow, sender, claimId, recipient: null, amount: 123_456_789n });
    assert.equal(call.fn, "create_claim");
    assert.deepEqual(call.args.map((a) => a.type), ["scvAddress", "scvBytes", "scvVoid", "scvI128"]);
  });

  it("claim and decline carry a void attestation and a zero deadline when the user signs", () => {
    for (const make of [acceptCall, declineCall]) {
      const call = make({ escrow, claimId, recipient: sender, attestation: null, validUntil: 0 });
      assert.deepEqual(call.args.map((a) => a.type), ["scvBytes", "scvAddress", "scvVoid", "scvU64"]);
    }
  });

  it("claim with an attestation carries 64 bytes", () => {
    const call = acceptCall({ escrow, claimId, recipient: sender, attestation: "11".repeat(64), validUntil: 5 });
    assert.equal(call.args[2]!.type, "scvBytes");
    assert.equal(call.args[2]!.toXDR().length, 4 + 4 + 64, "type tag, length word, 64 bytes");
  });

  it("reject ids and attestations of the wrong length", () => {
    assert.throws(() => claimIdScVal("abcd"), /32 bytes/);
    assert.throws(() => acceptCall({ escrow, claimId, recipient: sender, attestation: "11".repeat(10), validUntil: 1 }), /64 bytes/);
  });

  it("refund takes only the claim id", () => {
    const call = refundCall(escrow, claimId);
    assert.equal(call.fn, "refund");
    assert.equal(call.args.length, 1);
    assert.ok(StrKey.isValidContract(call.contract));
    assert.ok(xdr.ScVal.scvVoid());
  });
});
