import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import type { RefundJob } from "./refundJob.js";
import { contractAddress } from "./testSupport/fakeChain.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const job = (): RefundJob => {
  assert.ok(h.app.refundJob, "the app has a refund job when an escrow is configured");
  return h.app.refundJob;
};
const advance = (seconds: number): void => {
  h.clock.now += seconds * 1000;
  h.chain.chainTime += seconds;
};

async function openClaim(sender?: string): Promise<string> {
  const account = sender ?? (await h.deployAccount());
  const claimId = randomBytes(32).toString("hex");
  const prepare = await h.post("/v1/claims/prepare", { kind: "create", account, claimId, amount: "10000000", recipient: contractAddress("bob"), reason: "Rent", idempotencyKey: h.uniqueKey("create") });
  const expiration = h.chain.ledger + 100;
  const submit = await h.post("/v1/claims/submit", { preparedId: prepare.body.preparedId, signedAuthEntryXdr: h.sign(prepare.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
  assert.equal(submit.body.status, "success");
  return claimId;
}
const refunds = (): number => h.chain.count("executeCall:refund");
const stored = (id: string) => h.store.getClaim(id)!;

describe("refund job", () => {
  it("does nothing while the 24 hours are not up", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_399);
    const s = await job().runOnce();
    assert.deepEqual(s, { considered: 0, refunded: 0, pending: 0, alreadySettled: 0, notDue: 0, failed: 0 });
    assert.equal(refunds(), 0);
    assert.equal(stored(id).state, "open");
  });

  it("refunds an expired open claim with no user signature, and the sender's balance side of the claim is refunded", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    const s = await job().runOnce();
    assert.equal(s.refunded, 1);
    assert.equal(h.chain.claims.get(id)?.state, "refunded");
    assert.equal(stored(id).state, "refunded");
    assert.ok(stored(id).refundTxHash);
    assert.deepEqual(h.store.listSponsored(10).filter((r) => r.kind === "refund").map((r) => r.claimId), [id]);
  });

  it("refunds a claim on a retired escrow by its stored contract id, without reading the new contract", async () => {
    h = new Harness();
    const id = randomBytes(32).toString("hex");
    h.store.insertClaim({
      claimId: id, sender: contractAddress("alice"), recipient: null, phone: "+2348012345678", amount: 5_000_000n, reason: "Old", createdAt: 1_000,
      expiresAt: Math.floor(h.clock.now / 1000) + 1_000, state: "open", createTxHash: "a".repeat(64), settleTxHash: null, refundTxHash: null,
      escrowId: contractAddress("retired-escrow"),
    });
    assert.equal((await job().runOnce()).considered, 0, "not due yet");
    advance(1_001);
    h.chain.claims.set(id, { state: "open", createdAt: 1_000, expiresAt: 1_001 } as never);
    const before = h.chain.count("readClaim");
    const s = await job().runOnce();
    assert.equal(s.refunded, 1);
    assert.equal(h.chain.count("readClaim"), before, "the retired contract is not read");
    assert.equal(h.chain.count("executeCall:refund"), 1);
    assert.equal(h.chain.refundTargets.at(-1), contractAddress("retired-escrow"));
    assert.equal(stored(id).state, "refunded");
  });

  it("is idempotent: running again sends nothing more", async () => {
    h = new Harness();
    await openClaim();
    advance(86_400);
    await job().runOnce();
    const second = await job().runOnce();
    assert.equal(second.considered, 0);
    assert.equal(refunds(), 1);
    assert.equal(h.store.listSponsored(10).filter((r) => r.kind === "refund").length, 1);
  });

  it("concurrent runs share one pass and send one refund per claim", async () => {
    h = new Harness();
    const ids = [await openClaim(), await openClaim()];
    advance(86_400);
    h.chain.delayMs = 10;
    const [a, b] = await Promise.all([job().runOnce(), job().runOnce()]);
    assert.deepEqual(a, b);
    assert.equal(refunds(), ids.length);
  });

  it("a job run racing a manual refund request refunds once", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    h.chain.delayMs = 10;
    const [, manual] = await Promise.all([job().runOnce(), h.post("/v1/claims/refund", { claimId: id, idempotencyKey: "refund-1" })]);
    assert.equal(refunds(), 1);
    assert.ok([200, 409].includes(manual.status));
  });

  it("a relayer outage leaves the claim open, and the next run refunds it", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    h.chain.executeError = new ApiError("unavailable", "relayer down");
    const down = await job().runOnce();
    assert.equal(down.failed, 1);
    assert.equal(down.refunded, 0);
    assert.equal(stored(id).state, "open");
    const up = await job().runOnce();
    assert.equal(up.refunded, 1);
    assert.equal(h.chain.claims.get(id)?.state, "refunded");
  });

  it("an outage while the chain cannot be read also only delays the refund", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    const real = h.chain.readClaim.bind(h.chain);
    h.chain.readClaim = async () => { throw new ApiError("unavailable", "rpc down"); };
    assert.equal((await job().runOnce()).failed, 1);
    h.chain.readClaim = real;
    assert.equal((await job().runOnce()).refunded, 1);
    assert.equal(stored(id).state, "refunded");
  });

  it("a failure on one claim does not stop the others", async () => {
    h = new Harness();
    const first = await openClaim();
    const second = await openClaim();
    advance(86_400);
    h.chain.executeError = new ApiError("unavailable", "relayer down");
    const s = await job().runOnce();
    assert.equal(s.failed, 1);
    assert.equal(s.refunded, 1);
    const states = [stored(first).state, stored(second).state].sort();
    assert.deepEqual(states, ["open", "refunded"]);
  });

  it("a claim claimed on chain behind the relay's back is marked settled, not refunded", async () => {
    h = new Harness();
    const id = await openClaim();
    h.chain.claims.get(id)!.state = "accepted";
    advance(86_400);
    const s = await job().runOnce();
    assert.equal(s.alreadySettled, 1);
    assert.equal(refunds(), 0);
    assert.equal(stored(id).state, "accepted");
  });

  it("a refund still pending is waited for, not sent again", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    h.chain.sendOutcome = { status: "pending" };
    assert.equal((await job().runOnce()).pending, 1);
    assert.equal((await job().runOnce()).pending, 1);
    assert.equal(refunds(), 1);
    assert.equal(stored(id).state, "open");
    // It lands.
    const hash = stored(id).refundTxHash!;
    h.chain.transactions.set(hash, { status: "success" });
    h.chain.claims.get(id)!.state = "refunded";
    const done = await job().runOnce();
    assert.equal(refunds(), 1);
    assert.equal(done.refunded + done.alreadySettled, 1);
    assert.equal(stored(id).state, "refunded");
  });

  it("a refund that failed on chain is sent again on the next run", async () => {
    h = new Harness();
    const id = await openClaim();
    advance(86_400);
    h.chain.sendOutcome = { status: "failed", cause: "txBadSeq" };
    assert.equal((await job().runOnce()).failed, 1);
    assert.equal(stored(id).state, "open");
    h.chain.sendOutcome = { status: "success" };
    assert.equal((await job().runOnce()).refunded, 1);
    assert.equal(refunds(), 2);
    assert.equal(stored(id).state, "refunded");
  });

  it("refunds many claims in one pass, only the due ones", async () => {
    h = new Harness();
    const sender = await h.deployAccount();
    const old = [await openClaim(sender), await openClaim(sender), await openClaim(sender)];
    advance(80_000);
    const fresh = await openClaim(sender);
    advance(6_400);
    const s = await job().runOnce();
    assert.equal(s.refunded, old.length);
    assert.equal(stored(fresh).state, "open");
  });

  it("start() runs on an interval and stop() ends it", async () => {
    h = new Harness();
    await openClaim();
    advance(86_400);
    job().start(5);
    await new Promise((resolve) => setTimeout(resolve, 60));
    job().stop();
    assert.equal(h.chain.claims.size, 1);
    assert.equal([...h.chain.claims.values()][0]!.state, "refunded");
    const before = h.chain.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(h.chain.calls.length, before, "stopped: no more chain calls");
  });

  it("is absent when no escrow is deployed", async () => {
    h = new Harness({ noEscrow: true });
    assert.equal(h.app.refundJob, undefined);
  });
});
