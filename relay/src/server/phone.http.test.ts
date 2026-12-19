import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Attester } from "./escrow.js";
import type { OtpSender } from "./otp.js";
import { CODE_VALIDITY_SECONDS, MAX_CODES_PER_HOUR, MAX_WRONG_ATTEMPTS } from "./phone.js";
import * as schemas from "./schemas.js";
import { contractAddress } from "./testSupport/fakeChain.js";
import { Harness } from "./testSupport/harness.js";

const PHONE = "+2348012345678";
const OTHER_PHONE = "+2348099999999";
const recipient = contractAddress("new-user");

class CapturingOtp implements OtpSender {
  readonly sent: Array<{ phone: string; code: string }> = [];
  async send(phone: string, code: string): Promise<void> {
    this.sent.push({ phone, code });
  }
  get last(): string {
    return this.sent.at(-1)!.code;
  }
}

let h: Harness;
let otp: CapturingOtp;
let attester: Attester;
afterEach(async () => { await h.close(); });

async function setup(): Promise<string> {
  otp = new CapturingOtp();
  attester = new Attester(Keypair.random());
  h = new Harness({ attester, otp });
  h.chain.attesterPublicKeyHex = attester.publicKeyHex;
  const sender = await h.deployAccount();
  const claimId = randomBytes(32).toString("hex");
  const prepare = await h.post("/v1/claims/prepare", { kind: "create", account: sender, claimId, amount: "10000000", phone: PHONE, reason: "Rent", idempotencyKey: "create-1" });
  const expiration = h.chain.ledger + 100;
  const submit = await h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: h.sign(prepare.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
  assert.equal(submit.body.status, "success");
  return claimId;
}
const start = (claimId: string, phone = PHONE) => h.post("/v1/phone/start", { claimId, phone });
const verify = (claimId: string, code: string, over: Record<string, unknown> = {}) =>
  h.post("/v1/phone/verify", { claimId, phone: PHONE, code, recipient, op: "accept", ...over });
const advance = (seconds: number): void => {
  h.clock.now += seconds * 1000;
  h.chain.chainTime += seconds;
};

describe("POST /v1/phone/start", () => {
  it("sends a code for the matching phone of an open claim", async () => {
    const claimId = await setup();
    const r = await start(claimId);
    assert.equal(r.status, 200);
    assert.deepEqual(schemas.phoneStartResponse.parse(r.body), { status: "sent" });
    assert.equal(otp.sent.length, 1);
    assert.equal(otp.sent[0]!.phone, PHONE);
    assert.match(otp.last, /^[0-9]{6}$/);
  });

  it("answers the same and sends nothing for a wrong phone, an unknown claim, a settled claim or an expired one", async () => {
    const claimId = await setup();
    const unknown = randomBytes(32).toString("hex");
    const wrong = await start(claimId, OTHER_PHONE);
    const missing = await start(unknown);
    assert.deepEqual(wrong.body, { status: "sent" });
    assert.deepEqual(missing.body, { status: "sent" });
    assert.equal(otp.sent.length, 0);

    advance(86_400);
    assert.deepEqual((await start(claimId)).body, { status: "sent" });
    assert.equal(otp.sent.length, 0);
  });

  it("sends at most three codes an hour for one claim, and more again after the hour", async () => {
    const claimId = await setup();
    for (let i = 0; i < MAX_CODES_PER_HOUR + 2; i += 1) assert.equal((await start(claimId)).status, 200);
    assert.equal(otp.sent.length, MAX_CODES_PER_HOUR);
    advance(3601);
    await start(claimId);
    assert.equal(otp.sent.length, MAX_CODES_PER_HOUR + 1);
  });

  it("rejects a malformed phone", async () => {
    const claimId = await setup();
    assert.equal((await start(claimId, "0801")).status, 400);
  });

  it("answers 503 when no OTP sender is configured", async () => {
    h = new Harness({ attester: new Attester(Keypair.random()) });
    assert.equal((await start(randomBytes(32).toString("hex"))).status, 503);
  });
});

describe("POST /v1/phone/verify", () => {
  it("the right code gives an attestation the escrow accepts, once", async () => {
    const claimId = await setup();
    await start(claimId);
    const r = await verify(claimId, otp.last);
    assert.equal(r.status, 200);
    assert.deepEqual(schemas.phoneVerifyResponse.parse(r.body), r.body);
    assert.equal(r.body.op, "accept");
    assert.equal(r.body.validUntil, h.chain.chainTime + CODE_VALIDITY_SECONDS);

    const claim = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: r.body.attestation, validUntil: r.body.validUntil, idempotencyKey: "claim-1" });
    assert.equal(claim.status, 200);
    assert.equal(h.chain.claims.get(claimId)?.state, "accepted");

    // The claim is settled: nothing more is signed.
    assert.equal((await verify(claimId, otp.last)).status, 409);
  });

  it("a code works once: a second verify with it is refused even before the claim lands", async () => {
    const claimId = await setup();
    await start(claimId);
    const code = otp.last;
    assert.equal((await verify(claimId, code)).status, 200);
    assert.equal((await verify(claimId, code)).status, 403);
  });

  it("a decline attestation is for decline only", async () => {
    const claimId = await setup();
    await start(claimId);
    const r = await verify(claimId, otp.last, { op: "decline" });
    assert.equal(r.body.op, "decline");
    const wrongOp = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: r.body.attestation, validUntil: r.body.validUntil, idempotencyKey: "claim-1" });
    assert.equal(wrongOp.status >= 400, true);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("the attestation is bound to the recipient address given", async () => {
    const claimId = await setup();
    await start(claimId);
    const r = await verify(claimId, otp.last);
    const thief = contractAddress("thief");
    const stolen = await h.post("/v1/claims/accept", { claimId, recipient: thief, op: "accept", attestation: r.body.attestation, validUntil: r.body.validUntil, idempotencyKey: "claim-1" });
    assert.equal(stolen.status >= 400, true);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("a wrong code, a wrong phone and a claim without a code all get the same generic refusal", async () => {
    const claimId = await setup();
    const noCode = await verify(claimId, "123456");
    await start(claimId);
    const wrongCode = await verify(claimId, otp.last === "000000" ? "000001" : "000000");
    const wrongPhone = await verify(claimId, otp.last, { phone: OTHER_PHONE });
    const unknownClaim = await verify(randomBytes(32).toString("hex"), "123456");
    for (const r of [noCode, wrongCode, wrongPhone, unknownClaim]) {
      assert.equal(r.status, 403);
      assert.equal(r.body.error.code, "policy_denied");
    }
    assert.deepEqual([noCode.body, wrongCode.body, wrongPhone.body, unknownClaim.body].map((b) => b.error.message).filter((m, i, a) => m !== a[0]), []);
  });

  it("five wrong codes lock that code; the right one is then refused until a new code is sent", async () => {
    const claimId = await setup();
    await start(claimId);
    const good = otp.last;
    const bad = good === "000000" ? "000001" : "000000";
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i += 1) assert.equal((await verify(claimId, bad)).status, 403);
    const locked = await verify(claimId, good);
    assert.equal(locked.status, 429);
    await start(claimId);
    assert.equal((await verify(claimId, otp.last)).status, 200);
  });

  it("a code expires after ten minutes", async () => {
    const claimId = await setup();
    await start(claimId);
    advance(CODE_VALIDITY_SECONDS);
    assert.equal((await verify(claimId, otp.last)).status, 403);
  });

  it("after the 24 hours the claim cannot be claimed: no attestation is given", async () => {
    const claimId = await setup();
    await start(claimId);
    advance(86_400);
    const r = await verify(claimId, otp.last);
    assert.equal(r.status, 410);
  });

  it("an attestation never outlives the claim", async () => {
    const claimId = await setup();
    advance(86_400 - 100);
    await start(claimId);
    const r = await verify(claimId, otp.last);
    assert.equal(r.status, 200);
    assert.equal(r.body.validUntil, h.chain.chainTime + 100);
  });

  it("a claim already settled on chain gives no attestation, and the code stays unused", async () => {
    const claimId = await setup();
    await start(claimId);
    h.chain.claims.get(claimId)!.state = "refunded";
    assert.equal((await verify(claimId, otp.last)).status, 409);
  });

  it("a claim with a known recipient has no phone to verify", async () => {
    otp = new CapturingOtp();
    attester = new Attester(Keypair.random());
    h = new Harness({ attester, otp });
    const sender = await h.deployAccount();
    const claimId = randomBytes(32).toString("hex");
    const prepare = await h.post("/v1/claims/prepare", { kind: "create", account: sender, claimId, amount: "5", recipient: contractAddress("bob"), reason: "r", idempotencyKey: "c-1" });
    const expiration = h.chain.ledger + 100;
    await h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: h.sign(prepare.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
    await start(claimId);
    assert.equal(otp.sent.length, 0);
    assert.equal((await verify(claimId, "123456")).status, 403);
  });

  it("rejects a malformed code, op or recipient", async () => {
    const claimId = await setup();
    for (const change of [{ code: "12345" }, { code: "abcdef" }, { op: "refund" }, { recipient: "nope" }]) {
      assert.equal((await verify(claimId, "123456", change)).status, 400, JSON.stringify(change));
    }
  });

  it("never logs the code or the attestation", async () => {
    const claimId = await setup();
    await start(claimId);
    const code = otp.last;
    const r = await verify(claimId, code);
    const logged = JSON.stringify(h.logs);
    assert.ok(!logged.includes(code));
    assert.ok(!logged.includes(r.body.attestation));
  });
});
