/** D-028: a prepared transfer closes after 3 rejected submits. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import * as schemas from "./schemas.js";
import { MAX_STRIKES } from "./store.js";
import { Harness, type Reply } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

type Prepared = Awaited<ReturnType<Harness["prepare"]>>;

/** One way of getting a submit rejected. Each takes the harness's current state and returns the reply. */
const REJECTIONS: Record<string, { code: string; status: number; submit: (p: Prepared, other: Prepared) => Promise<Reply> }> = {
  entry_mismatch: {
    code: "entry_mismatch",
    status: 422,
    // An entry signed for another prepared transfer: a different nonce.
    submit: (p, other) => h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(other.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 }),
  },
  expired_signature: {
    code: "expired_signature",
    status: 422,
    submit: (p) => h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(p.reply.body.authEntryXdr, h.chain.ledger), signatureExpirationLedger: h.chain.ledger }),
  },
  simulation_failed: {
    code: "simulation_failed",
    status: 422,
    submit: (p) => {
      h.chain.submitError = new ApiError("simulation_failed", "simulation failed", { cause: "Error(Contract, #3114) [ChallengeInvalid]" });
      return h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(p.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
    },
  },
  "invalid_request (undecodable entry)": {
    code: "invalid_request",
    status: 400,
    submit: (p) => h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: "AAAAAAAAAAAA", signatureExpirationLedger: 5 }),
  },
  "invalid_request (expiration mismatch)": {
    code: "invalid_request",
    status: 400,
    submit: (p) => h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(p.reply.body.authEntryXdr, h.chain.ledger + 100), signatureExpirationLedger: h.chain.ledger + 101 }),
  },
};

const validSubmit = (p: Prepared): Promise<Reply> =>
  h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(p.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });

const statusOf = async (p: Prepared): Promise<Reply> => h.get(`/v1/transfers/${p.preparedId}`);

describe("three-strike rule (D-028)", () => {
  for (const [name, rejection] of Object.entries(REJECTIONS)) {
    it(`${name}: strikes 1 and 2 leave the transfer prepared, strike 3 closes it`, async () => {
      h = new Harness();
      const p = await h.prepare();
      const other = await h.prepare({ from: p.from });

      for (const strike of [1, 2]) {
        const r = await rejection.submit(p, other);
        assert.equal(r.status, rejection.status, `strike ${strike}`);
        assert.equal(r.body.error.code, rejection.code);
        assert.doesNotMatch(r.body.error.message, /closed/, `strike ${strike} must not claim the transfer is closed`);
        assert.deepEqual((await statusOf(p)).body, { preparedId: p.preparedId, status: "prepared", txHash: null }, `after strike ${strike}`);
        assert.equal(h.store.getTransfer(p.preparedId)?.strikes, strike);
      }

      const third = await rejection.submit(p, other);
      assert.equal(third.status, rejection.status, "the third rejection keeps its own code and status");
      assert.equal(third.body.error.code, rejection.code);
      assert.match(third.body.error.message, /closed, prepare a new one/);
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, MAX_STRIKES);

      const status = await statusOf(p);
      assert.equal(status.status, 200);
      assert.equal(status.body.status, "rejected");
      assert.equal(status.body.txHash, null);
      assert.equal(status.body.error.code, rejection.code, "the status says why it was closed");
      assert.doesNotThrow(() => schemas.statusResponse.parse(status.body));
      const record = h.store.getTransfer(p.preparedId)!;
      assert.equal(record.txHash, null, "nothing was sent");
      assert.equal(record.signedEntryXdr, null);
    });
  }

  it("a 4th submit, even with a valid signature, is 409 and moves no funds, and no chain call is made", async () => {
    h = new Harness();
    const p = await h.prepare();
    for (let i = 0; i < MAX_STRIKES; i++) {
      assert.equal((await REJECTIONS.expired_signature!.submit(p, p)).status, 422);
    }
    assert.equal((await statusOf(p)).body.status, "rejected");

    const callsBefore = [...h.chain.calls];
    const fourth = await validSubmit(p);
    assert.equal(fourth.status, 409);
    assert.equal(fourth.body.error.code, "conflict");
    assert.match(fourth.body.error.message, /closed after 3 rejected submits/);
    assert.deepEqual(h.chain.calls, callsBefore, "no chain call at all");
    assert.equal(h.chain.count("submitTransfer"), 0);

    const status = await statusOf(p);
    assert.equal(status.body.status, "rejected");
    assert.equal(status.body.txHash, null);
    assert.equal(h.store.getTransfer(p.preparedId)?.strikes, MAX_STRIKES, "a refused submit is not another strike");
  });

  it("every later submit is 409 whatever it carries: garbage, a mismatching entry, a stale expiration", async () => {
    h = new Harness();
    const p = await h.prepare();
    const other = await h.prepare({ from: p.from });
    for (let i = 0; i < MAX_STRIKES; i++) await REJECTIONS.entry_mismatch!.submit(p, other);

    const bodies = [
      { preparedId: p.preparedId, signedAuthEntryXdr: "AAAAAAAAAAAA", signatureExpirationLedger: 5 },
      { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(other.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 },
      { preparedId: p.preparedId, signedAuthEntryXdr: h.sign(p.reply.body.authEntryXdr, 1), signatureExpirationLedger: 1 },
    ];
    for (const body of bodies) {
      const r = await h.post("/v1/transfers/submit", body);
      assert.equal(r.status, 409);
      assert.equal(r.body.error.code, "conflict");
    }
    assert.equal(h.chain.count("submitTransfer"), 0);
  });

  it("strikes of different kinds add up", async () => {
    h = new Harness();
    const p = await h.prepare();
    const other = await h.prepare({ from: p.from });
    assert.equal((await REJECTIONS.entry_mismatch!.submit(p, other)).status, 422);
    assert.equal((await REJECTIONS["invalid_request (undecodable entry)"]!.submit(p, other)).status, 400);
    assert.equal((await statusOf(p)).body.status, "prepared");
    assert.equal((await REJECTIONS.expired_signature!.submit(p, other)).status, 422);
    assert.equal((await statusOf(p)).body.status, "rejected");
  });

  it("a rejected transfer stays rejected after the 15 minutes (not 410), and the answer does not change", async () => {
    h = new Harness();
    const p = await h.prepare();
    for (let i = 0; i < MAX_STRIKES; i++) await REJECTIONS.expired_signature!.submit(p, p);
    h.clock.now += 900_000 + 1;
    const status = await statusOf(p);
    assert.equal(status.status, 200);
    assert.equal(status.body.status, "rejected");
    assert.equal((await validSubmit(p)).status, 409, "closed beats expired: one answer");
  });

  it("closing one prepared transfer does not touch another one of the same account", async () => {
    h = new Harness();
    const p = await h.prepare();
    const sibling = await h.prepare({ from: p.from });
    for (let i = 0; i < MAX_STRIKES; i++) await REJECTIONS.expired_signature!.submit(p, p);
    assert.equal((await statusOf(p)).body.status, "rejected");
    assert.equal((await statusOf(sibling)).body.status, "prepared");
    assert.equal((await validSubmit(sibling)).status, 200);
  });

  it("a new prepare with a new key after a closed transfer works; the old key still returns the stored (closed) transfer", async () => {
    h = new Harness();
    const p = await h.prepare({ idempotencyKey: "prep-1" });
    for (let i = 0; i < MAX_STRIKES; i++) await REJECTIONS.expired_signature!.submit(p, p);

    const replay = await h.prepare({ from: p.from, to: p.to, amount: p.amount, idempotencyKey: "prep-1" });
    assert.equal(replay.preparedId, p.preparedId);
    assert.equal((await validSubmit(replay)).status, 409);

    const fresh = await h.prepare({ from: p.from, to: p.to, amount: p.amount, idempotencyKey: "prep-2" });
    assert.notEqual(fresh.preparedId, p.preparedId);
    assert.equal((await validSubmit(fresh)).status, 200);
  });

  describe("what does not count", () => {
    it("network_error, however often it happens, never closes a transfer", async () => {
      h = new Harness();
      const p = await h.prepare();
      h.chain.submitError = new ApiError("network_error", "the network is busy; try again shortly", { cause: "TRY_AGAIN_LATER" });
      for (let i = 0; i < MAX_STRIKES + 3; i++) assert.equal((await validSubmit(p)).status, 502);
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, 0);
      h.chain.submitError = undefined;
      assert.equal((await validSubmit(p)).status, 200);
    });

    it("a transaction that fails on chain is `failed`, not a strike", async () => {
      h = new Harness();
      h.chain.sendOutcome = { status: "failed", cause: "trapped" };
      const p = await h.prepare();
      assert.equal((await validSubmit(p)).status, 422);
      const status = await statusOf(p);
      assert.equal(status.body.status, "failed");
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, 0);
    });

    it("expired (410) and unknown ids (404) are not strikes", async () => {
      h = new Harness();
      const p = await h.prepare();
      h.clock.now += 900_000 + 1;
      for (let i = 0; i < MAX_STRIKES + 1; i++) assert.equal((await validSubmit(p)).status, 410);
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, 0);
      assert.equal((await h.post("/v1/transfers/submit", { preparedId: "prep_nope", signedAuthEntryXdr: "AAAAAgAAAAE=", signatureExpirationLedger: 1 })).status, 404);
    });

    it("rate_limited is not a strike", async () => {
      h = new Harness({ env: { RATE_LIMIT_PER_ACCOUNT: "3", RATE_LIMIT_PER_IP: "1000" } });
      const p = await h.prepare(); // 1
      assert.equal((await REJECTIONS.expired_signature!.submit(p, p)).status, 422); // 2: strike 1
      assert.equal((await REJECTIONS.expired_signature!.submit(p, p)).status, 422); // 3: strike 2
      const limited = await REJECTIONS.expired_signature!.submit(p, p); // over the limit
      assert.equal(limited.status, 429);
      assert.equal(limited.body.error.code, "rate_limited");
      const record = h.store.getTransfer(p.preparedId)!;
      assert.equal(record.strikes, 2, "the limited request added no strike");
      assert.equal(record.state, "prepared");
    });

    it("requests that fail validation before reaching the service (400) are not strikes", async () => {
      h = new Harness();
      const p = await h.prepare();
      for (let i = 0; i < MAX_STRIKES + 1; i++) {
        const r = await h.post("/v1/transfers/submit", { preparedId: p.preparedId, signedAuthEntryXdr: 7, signatureExpirationLedger: "x" });
        assert.equal(r.status, 400);
      }
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, 0);
      assert.equal((await validSubmit(p)).status, 200);
    });
  });

  describe("a sent transfer cannot be struck or closed", () => {
    it("two strikes, then a valid submit succeeds; later bad submits neither add strikes nor change the state", async () => {
      h = new Harness();
      const p = await h.prepare();
      await REJECTIONS.expired_signature!.submit(p, p);
      await REJECTIONS.expired_signature!.submit(p, p);
      const ok = await validSubmit(p);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.status, "success");

      for (let i = 0; i < MAX_STRIKES + 1; i++) {
        const garbage = await REJECTIONS["invalid_request (undecodable entry)"]!.submit(p, p);
        assert.equal(garbage.status, 400, "still a 400, never the closed-transfer 409");
        assert.doesNotMatch(garbage.body.error.message, /closed/);
      }
      const record = h.store.getTransfer(p.preparedId)!;
      assert.equal(record.state, "success");
      assert.equal(record.strikes, 2);
      assert.equal(h.chain.count("submitTransfer"), 1);
      assert.equal((await statusOf(p)).body.status, "success");
    });
  });

  describe("concurrency", () => {
    it("five parallel bad submits: three are rejected with their own error, two find it closed, one row says rejected", async () => {
      h = new Harness();
      const p = await h.prepare();
      h.chain.delayMs = 5;
      const replies = await Promise.all(Array.from({ length: 5 }, () => REJECTIONS.expired_signature!.submit(p, p)));
      const statuses = replies.map((r) => r.status).sort();
      assert.deepEqual(statuses, [409, 409, 422, 422, 422]);
      assert.equal(h.store.getTransfer(p.preparedId)?.state, "rejected");
      assert.equal(h.store.getTransfer(p.preparedId)?.strikes, MAX_STRIKES);
    });

    it("a valid submit racing two earlier bad ones still wins; the third bad one cannot reopen or close a sent transfer", async () => {
      h = new Harness();
      const p = await h.prepare();
      await REJECTIONS.expired_signature!.submit(p, p);
      await REJECTIONS.expired_signature!.submit(p, p);
      const [good, bad] = await Promise.all([validSubmit(p), REJECTIONS.expired_signature!.submit(p, p)]);
      // The mutex runs them in arrival order: the valid one first, so the bad one is a replay with a different entry.
      assert.equal(good.status, 200);
      assert.equal(bad.status, 409);
      assert.equal(h.store.getTransfer(p.preparedId)?.state, "success");
      assert.equal(h.chain.count("submitTransfer"), 1);
    });
  });
});
