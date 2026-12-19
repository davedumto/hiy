import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Attester } from "./escrow.js";
import * as schemas from "./schemas.js";
import { accountAddress, contractAddress } from "./testSupport/fakeChain.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const AMOUNT = "25000000";
const PHONE = "+2348012345678";
const newClaimId = (): string => randomBytes(32).toString("hex");

/** A harness with an attester, as on a relay that has RELAY_ATTESTER_SECRET. */
function harnessWithAttester(): { h: Harness; attester: Attester } {
  const attester = new Attester(Keypair.random());
  const harness = new Harness({ attester });
  harness.chain.attesterPublicKeyHex = attester.publicKeyHex;
  return { h: harness, attester };
}

interface Made { claimId: string; sender: string; prepare: Awaited<ReturnType<Harness["post"]>>; submit?: Awaited<ReturnType<Harness["post"]>>; signed?: string }

/** Prepare and submit a `create` claim from `sender` (a deployed account). */
async function createClaim(over: { sender?: string; recipient?: string; phone?: string; amount?: string; claimId?: string; reason?: string; key?: string } = {}): Promise<Made> {
  const sender = over.sender ?? (await h.deployAccount());
  const claimId = over.claimId ?? newClaimId();
  const body = {
    kind: "create", account: sender, claimId, amount: over.amount ?? AMOUNT, reason: over.reason ?? "Dinner",
    idempotencyKey: over.key ?? h.uniqueKey("create"),
    ...(over.phone ? { phone: over.phone } : { recipient: over.recipient ?? accountAddress("alice") }),
  };
  const prepare = await h.post("/v1/claims/prepare", body);
  if (prepare.status !== 200) return { claimId, sender, prepare };
  const expiration = h.chain.ledger + 100;
  const signed = h.sign(prepare.body.authEntryXdr, expiration);
  const submit = await h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: expiration });
  return { claimId, sender, prepare, submit, signed };
}

/** Prepare and submit a claim or decline signed by `account`. */
async function settleKnown(kind: "accept" | "decline", account: string, claimId: string): Promise<Awaited<ReturnType<Harness["post"]>>> {
  const prepare = await h.post("/v1/claims/prepare", { kind, account, claimId, idempotencyKey: h.uniqueKey(kind) });
  if (prepare.status !== 200) return prepare;
  const expiration = h.chain.ledger + 100;
  return h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: h.sign(prepare.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
}

const advance = (seconds: number): void => {
  h.clock.now += seconds * 1000;
  h.chain.chainTime += seconds;
};

describe("POST /v1/claims/prepare + submit: create", () => {
  it("creates a claim for a known recipient: the entry has the escrow call and the one USDC sub-transfer, and the claim is open", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    assert.equal(made.prepare.status, 200);
    assert.deepEqual(schemas.prepareResponse.parse(made.prepare.body), made.prepare.body);
    assert.equal(made.submit?.status, 200);
    assert.equal(made.submit?.body.status, "success");

    const view = await h.get(`/v1/claims/${made.claimId}`);
    assert.equal(view.status, 200);
    assert.deepEqual(schemas.claimView.parse(view.body), view.body);
    assert.equal(view.body.state, "open");
    assert.equal(view.body.recipient, recipient);
    assert.equal(view.body.recipientIsPhone, false);
    assert.equal(view.body.amount, AMOUNT);
    assert.equal(view.body.reason, "Dinner");
    assert.equal(view.body.expiresAt - view.body.createdAt, 86_400);
  });

  it("creates a phone claim when the relay has an attester", async () => {
    ({ h } = harnessWithAttester());
    const made = await createClaim({ phone: PHONE });
    assert.equal(made.submit?.body.status, "success");
    const view = await h.get(`/v1/claims/${made.claimId}`);
    assert.equal(view.body.recipient, null);
    assert.equal(view.body.recipientIsPhone, true);
  });

  it("refuses a phone claim when there is no attester key: nobody could claim it", async () => {
    h = new Harness();
    const made = await createClaim({ phone: PHONE });
    assert.equal(made.prepare.status, 503);
    assert.equal(made.prepare.body.error.code, "unavailable");
    assert.equal(h.chain.count("recordCall"), 0);
  });

  it("answers 503 for every claim route when no escrow is deployed", async () => {
    h = new Harness({ noEscrow: true });
    const sender = await h.deployAccount();
    const r = await h.post("/v1/claims/prepare", { kind: "create", account: sender, claimId: newClaimId(), amount: AMOUNT, recipient: accountAddress("x"), reason: "r", idempotencyKey: "k-1" });
    assert.equal(r.status, 503);
    assert.equal((await h.get(`/v1/claims?account=${sender}`)).status, 503);
  });

  it("refuses a sender the factory did not deploy", async () => {
    h = new Harness();
    const made = await createClaim({ sender: contractAddress("stranger") });
    assert.ok([400, 403].includes(made.prepare.status), JSON.stringify(made.prepare.body));
    assert.equal(h.chain.count("recordCall"), 0);
  });

  it("rejects bad input: neither or both of recipient and phone, own account, no reason, bad amount, bad phone, bad claim id", async () => {
    ({ h } = harnessWithAttester());
    const sender = await h.deployAccount();
    const ok = { kind: "create", account: sender, claimId: newClaimId(), amount: AMOUNT, reason: "r", idempotencyKey: "k-ok", recipient: accountAddress("a") };
    const bad: Array<[string, Record<string, unknown>]> = [
      ["neither", { recipient: undefined }],
      ["both", { phone: PHONE }],
      ["own account", { recipient: sender }],
      ["empty reason", { reason: "" }],
      ["blank reason", { reason: "   " }],
      ["long reason", { reason: "x".repeat(141) }],
      ["control character in reason", { reason: "a\u0000b" }],
      ["zero amount", { amount: "0" }],
      ["negative amount", { amount: "-5" }],
      ["fractional amount", { amount: "1.5" }],
      ["bad phone", { recipient: undefined, phone: "08012345678" }],
      ["short claim id", { claimId: "abcd" }],
      ["uppercase claim id", { claimId: newClaimId().toUpperCase() }],
      ["unknown field", { extra: 1 }],
    ];
    for (const [name, change] of bad) {
      const r = await h.post("/v1/claims/prepare", { ...ok, ...change, idempotencyKey: h.uniqueKey("bad") });
      assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(h.chain.count("recordCall"), 0);
  });

  it("refuses to reuse a claim id: a second create with the same id is a conflict and moves no money", async () => {
    h = new Harness();
    const first = await createClaim();
    assert.equal(first.submit?.status, 200);
    const again = await createClaim({ claimId: first.claimId });
    assert.equal(again.prepare.status, 409);
    assert.equal(again.prepare.body.error.code, "conflict");
  });

  it("is idempotent: the same key and body give the same prepared entry from one simulation; a different body with that key is a conflict", async () => {
    h = new Harness();
    const sender = await h.deployAccount();
    const claimId = newClaimId();
    const body = { kind: "create", account: sender, claimId, amount: AMOUNT, reason: "Dinner", recipient: accountAddress("alice"), idempotencyKey: "same-key" };
    const a = await h.post("/v1/claims/prepare", body);
    const b = await h.post("/v1/claims/prepare", body);
    assert.deepEqual(b.body, a.body);
    assert.equal(h.chain.count("recordCall"), 1);
    const c = await h.post("/v1/claims/prepare", { ...body, reason: "Lunch" });
    assert.equal(c.status, 409);
    const d = await h.post("/v1/claims/prepare", { ...body, amount: "1" });
    assert.equal(d.status, 409);
  });

  it("submitting twice does not send twice", async () => {
    h = new Harness();
    const made = await createClaim();
    const expiration = h.chain.ledger + 100;
    const again = await h.post("/v1/claims/submit", { preparedId: made.prepare.body.preparedId, signedAuthEntryXdr: made.signed, signatureExpirationLedger: expiration });
    assert.equal(again.status, 200);
    assert.equal(again.body.txHash, made.submit?.body.txHash);
    assert.equal(h.chain.count("submitCall"), 1);
  });

  it("a failed create changes nothing: no claim is recorded, and the status says failed", async () => {
    h = new Harness();
    h.chain.sendOutcome = { status: "failed", cause: "boom" };
    const made = await createClaim();
    assert.notEqual(made.submit?.body?.status, "success");
    assert.equal((await h.get(`/v1/claims/${made.claimId}`)).status, 404);
    assert.equal(h.chain.claims.size, 0);
  });

  it("logs the create as sponsored, without any key", async () => {
    h = new Harness();
    const made = await createClaim();
    const rows = h.store.listSponsored(10);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, "create");
    assert.equal(rows[0]!.claimId, made.claimId);
    assert.equal(rows[0]!.txHash, made.submit?.body.txHash);
  });
});

describe("claim and decline by a known recipient (their own passkey)", () => {
  it("accept releases the money to the recipient: the claim is claimed", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    const claim = await settleKnown("accept", recipient, made.claimId);
    assert.equal(claim.status, 200);
    assert.equal(h.chain.claims.get(made.claimId)?.state, "accepted");
    assert.equal((await h.get(`/v1/claims/${made.claimId}`)).body.state, "accepted");
    assert.deepEqual(h.store.listSponsored(10).map((r) => r.kind).sort(), ["accept", "create"]);
  });

  it("decline returns the claim to the sender's side: it is declined and cannot be claimed afterwards", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    assert.equal((await settleKnown("decline", recipient, made.claimId)).status, 200);
    assert.equal((await h.get(`/v1/claims/${made.claimId}`)).body.state, "declined");
    const late = await settleKnown("accept", recipient, made.claimId);
    assert.equal(late.status, 409);
  });

  it("claiming twice is refused", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    await settleKnown("accept", recipient, made.claimId);
    assert.equal((await settleKnown("accept", recipient, made.claimId)).status, 409);
  });

  it("another Hiy account cannot claim a claim addressed to someone else", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const intruder = await h.deployAccount();
    const made = await createClaim({ recipient });
    const r = await settleKnown("accept", intruder, made.claimId);
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "policy_denied");
    assert.equal(h.chain.claims.get(made.claimId)?.state, "open");
  });

  it("a claim after the 24 hours is rejected, and so is a decline", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    advance(86_400);
    for (const kind of ["accept", "decline"] as const) {
      const r = await settleKnown(kind, recipient, made.claimId);
      assert.equal(r.status, 410, `${kind}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error.code, "expired");
    }
    assert.equal(h.chain.claims.get(made.claimId)?.state, "open");
  });

  it("the last second before expiry still works", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    advance(86_399);
    assert.equal((await settleKnown("accept", recipient, made.claimId)).status, 200);
  });

  it("an unknown claim is not found", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    assert.equal((await settleKnown("accept", recipient, newClaimId())).status, 404);
  });

  it("a signed entry whose contents differ from the request is refused (no blind signing at the relay either)", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    const other = await createClaim({ recipient: await h.deployAccount() });
    const prepare = await h.post("/v1/claims/prepare", { kind: "accept", account: recipient, claimId: made.claimId, idempotencyKey: h.uniqueKey("accept") });
    const otherPrepare = await h.post("/v1/claims/prepare", { kind: "decline", account: recipient, claimId: other.claimId, idempotencyKey: h.uniqueKey("decline") });
    // The recipient of `other` is someone else, so that prepare is denied; use a decline of the first claim instead.
    assert.equal(otherPrepare.status, 403);
    const decline = await h.post("/v1/claims/prepare", { kind: "decline", account: recipient, claimId: made.claimId, idempotencyKey: h.uniqueKey("decline") });
    const expiration = h.chain.ledger + 100;
    const swapped = await h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: h.sign(decline.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
    assert.equal(swapped.status, 422);
    assert.equal(swapped.body.error.code, "entry_mismatch");
    assert.equal(h.chain.count("submitCall"), 2 /* the two creates only */);
  });
});

describe("attested claim and decline (phone claims)", () => {
  async function phoneClaim(): Promise<{ claimId: string; attester: Attester }> {
    const made = harnessWithAttester();
    h = made.h;
    const claim = await createClaim({ phone: PHONE });
    assert.equal(claim.submit?.body.status, "success");
    return { claimId: claim.claimId, attester: made.attester };
  }
  const recipient = contractAddress("new-user");

  const attest = (attester: Attester, claimId: string, op: "accept" | "decline", validUntil: number, who = recipient) =>
    attester.sign({ op, escrow: h.chain.escrow, claimId, recipient: who, validUntil: BigInt(validUntil) });

  it("a valid attestation claims the claim before expiry", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const r = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "success");
    assert.equal(h.chain.claims.get(claimId)?.state, "accepted");
    assert.equal((await h.get(`/v1/claims/${claimId}`)).body.state, "accepted");
    assert.ok(h.store.listSponsored(10).some((s) => s.kind === "accept" && s.claimId === claimId));
  });

  it("a valid attestation declines the claim", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "decline", h.chain.chainTime + 600);
    const r = await h.post("/v1/claims/accept", { claimId, recipient, op: "decline", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "decline-1" });
    assert.equal(r.status, 200);
    assert.equal(h.chain.claims.get(claimId)?.state, "declined");
  });

  it("an attestation signed by another key is rejected by the escrow and the claim stays open", async () => {
    const { claimId } = await phoneClaim();
    const forged = new Attester(Keypair.random()).sign({ op: "accept", escrow: h.chain.escrow, claimId, recipient, validUntil: BigInt(h.chain.chainTime + 600) });
    const r = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: forged.attestation, validUntil: forged.validUntil, idempotencyKey: "claim-1" });
    assert.equal(r.status >= 400, true);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("an attestation for a different recipient, op or claim does not verify", async () => {
    const { claimId, attester } = await phoneClaim();
    const mine = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const cases = [
      { recipient: contractAddress("thief"), op: "accept" },
      { recipient, op: "decline" },
    ];
    for (const c of cases) {
      const r = await h.post("/v1/claims/accept", { claimId, ...c, attestation: mine.attestation, validUntil: mine.validUntil, idempotencyKey: h.uniqueKey("accept") });
      assert.equal(r.status >= 400, true, JSON.stringify(c));
    }
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("an attestation used after its validUntil is rejected", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    advance(601);
    const r = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" });
    assert.equal(r.status >= 400, true);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("after the 24 hours a claim is rejected even with a fresh attestation", async () => {
    const { claimId, attester } = await phoneClaim();
    advance(86_400);
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const r = await h.post("/v1/claims/accept", { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" });
    assert.equal(r.status, 410);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
  });

  it("a replay with the same key answers the stored result without sending again; the same key for another request conflicts", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const body = { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" };
    const first = await h.post("/v1/claims/accept", body);
    const second = await h.post("/v1/claims/accept", body);
    assert.deepEqual(second.body, first.body);
    assert.equal(h.chain.count("executeCall:accept"), 1);
    const other = await h.post("/v1/claims/accept", { ...body, recipient: contractAddress("z") });
    assert.equal(other.status, 409);
  });

  it("a different key after the claim is claimed is a conflict, not a second payout", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const body = { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil };
    await h.post("/v1/claims/accept", { ...body, idempotencyKey: "claim-1" });
    const again = await h.post("/v1/claims/accept", { ...body, idempotencyKey: "claim-2" });
    assert.equal(again.status, 409);
    assert.equal(h.chain.count("executeCall:accept"), 1);
  });

  it("a claim with a known recipient cannot be claimed with an attestation", async () => {
    ({ h } = harnessWithAttester());
    const known = await h.deployAccount();
    const made = await createClaim({ recipient: known });
    const a = new Attester(Keypair.random()).sign({ op: "accept", escrow: h.chain.escrow, claimId: made.claimId, recipient: known, validUntil: BigInt(h.chain.chainTime + 600) });
    const r = await h.post("/v1/claims/accept", { claimId: made.claimId, recipient: known, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" });
    assert.equal(r.status, 403);
  });

  it("a relayer outage leaves the claim open and the same request works later", async () => {
    const { claimId, attester } = await phoneClaim();
    const a = attest(attester, claimId, "accept", h.chain.chainTime + 600);
    const body = { claimId, recipient, op: "accept", attestation: a.attestation, validUntil: a.validUntil, idempotencyKey: "claim-1" };
    const { ApiError } = await import("./errors.js");
    h.chain.executeError = new ApiError("unavailable", "relayer down");
    assert.equal((await h.post("/v1/claims/accept", body)).status, 503);
    assert.equal(h.chain.claims.get(claimId)?.state, "open");
    assert.equal((await h.post("/v1/claims/accept", body)).status, 200);
  });

  it("rejects malformed bodies", async () => {
    const { claimId } = await phoneClaim();
    const ok = { claimId, recipient, op: "accept", attestation: "ab".repeat(32), validUntil: 1, idempotencyKey: "k-1" };
    for (const change of [{ attestation: "ab" }, { op: "reclaim" }, { claimId: "nope" }, { validUntil: -1 }, { recipient: "nope" }, { extra: 1 }]) {
      assert.equal((await h.post("/v1/claims/accept", { ...ok, ...change })).status, 400, JSON.stringify(change));
    }
  });
});

describe("GET /v1/claims", () => {
  it("lists the claims an account sent and received, newest first, and the shape matches the schema", async () => {
    h = new Harness();
    const alice = await h.deployAccount();
    const bob = await h.deployAccount();
    const first = await createClaim({ sender: alice, recipient: bob, reason: "one" });
    advance(5);
    const second = await createClaim({ sender: bob, recipient: alice, reason: "two" });
    const r = await h.get(`/v1/claims?account=${alice}`);
    assert.equal(r.status, 200);
    assert.deepEqual(schemas.claimsResponse.parse(r.body), r.body);
    assert.deepEqual(r.body.claims.map((d: { claimId: string }) => d.claimId), [second.claimId, first.claimId]);
  });

  it("follows the contract: a claim settled on chain behind the relay's back is listed as settled", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    h.chain.claims.get(made.claimId)!.state = "accepted";
    const r = await h.get(`/v1/claims?account=${recipient}`);
    assert.equal(r.body.claims[0].state, "accepted");
  });

  it("a failed contract read does not fail the listing", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    await createClaim({ recipient });
    h.chain.readClaim = async () => { throw new Error("rpc down"); };
    const r = await h.get(`/v1/claims?account=${recipient}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.claims.length, 1);
  });

  it("an unknown account has none; a malformed account is rejected", async () => {
    h = new Harness();
    assert.deepEqual((await h.get(`/v1/claims?account=${contractAddress("x")}`)).body, { claims: [] });
    assert.equal((await h.get("/v1/claims?account=nope")).status, 400);
    assert.equal((await h.get("/v1/claims")).status, 400);
  });

  it("GET /v1/claims/:claimId is 404 for an unknown id and 400 for a malformed one", async () => {
    h = new Harness();
    assert.equal((await h.get(`/v1/claims/${newClaimId()}`)).status, 404);
    assert.equal((await h.get("/v1/claims/xyz")).status, 400);
  });
});

describe("POST /v1/claims/refund", () => {
  it("refuses before the 24 hours, and does not send", async () => {
    h = new Harness();
    const made = await createClaim();
    const r = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-1" });
    assert.equal(r.status, 409);
    assert.equal(h.chain.count("executeCall:refund"), 0);
  });

  it("refunds after the 24 hours with no user signature, and the claim is refunded", async () => {
    h = new Harness();
    const made = await createClaim();
    advance(86_400);
    const r = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-1" });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "success");
    assert.equal(h.chain.claims.get(made.claimId)?.state, "refunded");
    const view = await h.get(`/v1/claims/${made.claimId}`);
    assert.equal(view.body.state, "refunded");
    assert.equal(view.body.settleTxHash, r.body.txHash);
    assert.ok(h.store.listSponsored(10).some((s) => s.kind === "refund"));
  });

  it("refunding twice is rejected: a second key conflicts, the same key replays, and only one refund is sent", async () => {
    h = new Harness();
    const made = await createClaim();
    advance(86_400);
    const first = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-1" });
    const replay = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-1" });
    assert.deepEqual(replay.body, first.body);
    const second = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-2" });
    assert.equal(second.status, 409);
    assert.equal(h.chain.count("executeCall:refund"), 1);
  });

  it("a claimed claim cannot be refunded", async () => {
    h = new Harness();
    const recipient = await h.deployAccount();
    const made = await createClaim({ recipient });
    await settleKnown("accept", recipient, made.claimId);
    advance(86_400);
    const r = await h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-1" });
    assert.equal(r.status, 409);
    assert.equal(h.chain.claims.get(made.claimId)?.state, "accepted");
  });

  it("an unknown claim is 404", async () => {
    h = new Harness();
    assert.equal((await h.post("/v1/claims/refund", { claimId: newClaimId(), idempotencyKey: "refund-1" })).status, 404);
  });

  it("two concurrent refunds send once", async () => {
    h = new Harness();
    const made = await createClaim();
    advance(86_400);
    h.chain.delayMs = 15;
    const results = await Promise.all([
      h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-a" }),
      h.post("/v1/claims/refund", { claimId: made.claimId, idempotencyKey: "refund-b" }),
    ]);
    assert.equal(h.chain.count("executeCall:refund"), 1);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });
});
