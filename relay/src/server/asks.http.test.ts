import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { MAX_LIVE_SESSIONS, MAX_OPEN_ASKS, SESSION_SECONDS } from "./asks.js";
import { Harness } from "./testSupport/harness.js";
import { TestWallet } from "./testSupport/wallet.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const auth = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

async function openSession(w: TestWallet, o = {}): Promise<string> {
  const r = await h.post("/v1/session", w.fields(h, "session.open", "session", o));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token as string;
}

async function deployed(): Promise<TestWallet> {
  const w = await TestWallet.create(h);
  await h.deployAccount({ credentialId: w.credentialId.toString("hex"), publicKey: w.passkey.publicKey65.toString("hex") });
  return w;
}

async function ask(token: string, to: string, over: Record<string, unknown> = {}) {
  return h.post("/v1/asks", { to, amount: "25000000", idempotencyKey: h.uniqueKey("ask"), ...over }, auth(token));
}

/** A (deployed payer, asker) pair with a session each. */
async function pair() {
  const payer = await deployed();
  const asker = await TestWallet.create(h);
  return { payer, asker, payerToken: await openSession(payer), askerToken: await openSession(asker) };
}

describe("POST /v1/session", () => {
  it("turns one signature into a token that lasts 24 hours", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const r = await h.post("/v1/session", w.fields(h, "session.open", "session"));
    assert.equal(r.status, 200);
    assert.match(r.body.token, /^[0-9a-f]{64}$/);
    assert.equal(r.body.expiresAt, Math.floor(h.clock.now / 1000) + SESSION_SECONDS);
  });

  it("stores only a hash of the token", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const token = await openSession(w);
    const rows = (h.store as unknown as { db: { prepare(s: string): { all(): Array<Record<string, unknown>> } } }).db.prepare("SELECT * FROM sessions").all();
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(token));
  });

  it("refuses a signature made for another action", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const r = await h.post("/v1/session", w.fields(h, "session.open", "session", { signAs: { action: "tag.reserve" } }));
    assert.ok(r.status === 401 || r.status === 403, `status ${r.status}`);
  });

  it("refuses a replayed signature", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const f = w.fields(h, "session.open", "session");
    assert.equal((await h.post("/v1/session", f)).status, 200);
    assert.notEqual((await h.post("/v1/session", f)).status, 200);
  });

  it("refuses a signature from a thief's key", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const thief = await TestWallet.create(h);
    const r = await h.post("/v1/session", w.fields(h, "session.open", "session", { signWith: thief.passkey.privateKey }));
    assert.notEqual(r.status, 200);
  });

  it("signs the oldest sessions out when a wallet has too many", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const first = await openSession(w);
    for (let i = 0; i < MAX_LIVE_SESSIONS; i++) await openSession(w);
    assert.equal((await h.get("/v1/asks", auth(first))).status, 401);
  });

  it("DELETE signs the session out", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const token = await openSession(w);
    assert.equal((await h.get("/v1/asks", auth(token))).status, 200);
    assert.equal((await h.call("DELETE" as never, "/v1/session", undefined, auth(token))).status, 200);
    const again = await h.get("/v1/asks", auth(token));
    assert.equal(again.status, 401);
    assert.equal(again.body.error.code, "session_required");
  });
});

describe("session checks on /v1/asks", () => {
  it("refuses no token, a malformed token and an unknown token", async () => {
    h = new Harness();
    for (const extra of [{}, auth("nope"), auth("0".repeat(64))]) {
      const r = await h.get("/v1/asks", extra);
      assert.equal(r.status, 401);
      assert.equal(r.body.error.code, "session_required");
    }
  });

  it("refuses an expired session", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const token = await openSession(w);
    h.clock.now += (SESSION_SECONDS + 1) * 1000;
    assert.equal((await h.get("/v1/asks", auth(token))).status, 401);
  });

  it("refuses a revoked session on every ask route", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const made = await ask(askerToken, payer.address);
    await h.call("DELETE" as never, "/v1/session", undefined, auth(askerToken));
    assert.equal((await ask(askerToken, payer.address)).status, 401);
    assert.equal((await h.get("/v1/asks", auth(askerToken))).status, 401);
    assert.equal((await h.post(`/v1/asks/${made.body.id}/cancel`, {}, auth(askerToken))).status, 401);
    assert.equal((await h.post(`/v1/asks/${made.body.id}/decline`, {}, auth(askerToken))).status, 401);
    assert.ok(asker.address);
  });
});

describe("create and list", () => {
  it("creates an open ask that both sides can list", async () => {
    h = new Harness();
    const { payer, asker, payerToken, askerToken } = await pair();
    const r = await ask(askerToken, payer.address, { reason: "pizza" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.asker, asker.address);
    assert.equal(r.body.payer, payer.address);
    assert.equal(r.body.amount, "25000000");
    assert.equal(r.body.reason, "pizza");
    assert.equal(r.body.state, "open");
    assert.match(r.body.id, /^[0-9a-f]{32}$/);
    for (const t of [askerToken, payerToken]) {
      const l = await h.get("/v1/asks", auth(t));
      assert.deepEqual(l.body.asks.map((a: { id: string }) => a.id), [r.body.id]);
    }
  });

  it("is idempotent for the same key and refuses the same key with a different ask", async () => {
    h = new Harness();
    const { payer, askerToken } = await pair();
    const a = await ask(askerToken, payer.address, { idempotencyKey: "k1" });
    const b = await ask(askerToken, payer.address, { idempotencyKey: "k1" });
    assert.equal(b.status, 200);
    assert.equal(b.body.id, a.body.id);
    assert.equal((await ask(askerToken, payer.address, { idempotencyKey: "k1", amount: "1" })).status, 409);
  });

  it("refuses asking yourself, zero, a negative and a bad address", async () => {
    h = new Harness();
    const { asker, payer, askerToken } = await pair();
    assert.equal((await ask(askerToken, asker.address)).status, 400);
    assert.equal((await ask(askerToken, payer.address, { amount: "0" })).status, 400);
    assert.equal((await ask(askerToken, payer.address, { amount: "-5" })).status, 400);
    assert.equal((await ask(askerToken, "GABC")).status, 400);
  });

  it("limits the open asks of one wallet", async () => {
    h = new Harness();
    const { payer, askerToken } = await pair();
    for (let i = 0; i < MAX_OPEN_ASKS; i++) {
      h.clock.now += 5_000; // stay under the per-account request rate, which is a different limit
      assert.equal((await ask(askerToken, payer.address)).status, 200);
    }
    h.clock.now += 5_000;
    const r = await ask(askerToken, payer.address);
    assert.equal(r.status, 429);
    assert.match(r.body.error.message, /open asks/);
  });

  it("lists only asks changed since the cursor", async () => {
    h = new Harness();
    const { payer, askerToken } = await pair();
    const first = await ask(askerToken, payer.address);
    h.clock.now += 60_000;
    const cutoff = Math.floor(h.clock.now / 1000);
    h.clock.now += 60_000;
    const second = await ask(askerToken, payer.address);
    const l = await h.get(`/v1/asks?since=${cutoff}`, auth(askerToken));
    assert.deepEqual(l.body.asks.map((a: { id: string }) => a.id), [second.body.id]);
    assert.notEqual(first.body.id, second.body.id);
  });

  it("does not show an ask to a third wallet", async () => {
    h = new Harness();
    const { payer, askerToken } = await pair();
    await ask(askerToken, payer.address);
    const other = await TestWallet.create(h);
    assert.deepEqual((await h.get("/v1/asks", auth(await openSession(other)))).body.asks, []);
  });
});

describe("cancel and decline", () => {
  it("lets the asker cancel and the payer decline, and nobody else", async () => {
    h = new Harness();
    const { payer, payerToken, askerToken } = await pair();
    const stranger = await openSession(await TestWallet.create(h));
    const a = await ask(askerToken, payer.address);
    const b = await ask(askerToken, payer.address);
    assert.equal((await h.post(`/v1/asks/${a.body.id}/decline`, {}, auth(askerToken))).status, 404, "asker cannot decline");
    assert.equal((await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(payerToken))).status, 404, "payer cannot cancel");
    assert.equal((await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(stranger))).status, 404);
    assert.equal((await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(askerToken))).body.state, "cancelled");
    assert.equal((await h.post(`/v1/asks/${b.body.id}/decline`, {}, auth(payerToken))).body.state, "declined");
  });

  it("is repeatable, but a closed ask cannot be closed the other way", async () => {
    h = new Harness();
    const { payer, payerToken, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(askerToken));
    assert.equal((await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(askerToken))).status, 200);
    assert.equal((await h.post(`/v1/asks/${a.body.id}/decline`, {}, auth(payerToken))).status, 409);
  });

  it("says not found for an unknown or malformed id", async () => {
    h = new Harness();
    const { askerToken } = await pair();
    assert.equal((await h.post(`/v1/asks/${"0".repeat(32)}/cancel`, {}, auth(askerToken))).status, 404);
    assert.equal((await h.post("/v1/asks/zzz/cancel", {}, auth(askerToken))).status, 400);
  });

  it("refuses to pay a cancelled or declined ask", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(askerToken));
    const p = await h.prepare({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.equal(p.reply.status, 409);
  });
});

describe("paying an ask with a hiy", () => {
  it("marks the ask paid once the hiy is on chain, with its transaction", async () => {
    h = new Harness();
    const { payer, asker, payerToken, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    const r = await h.prepareAndSubmit({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.equal(r.submit.status, 200, JSON.stringify(r.submit.body));
    for (const t of [payerToken, askerToken]) {
      const got = (await h.get("/v1/asks", auth(t))).body.asks[0];
      assert.equal(got.state, "paid");
      assert.match(got.paidTxHash, /^[0-9a-f]{64}$/);
    }
  });

  it("keeps the ask open while the hiy is only prepared", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    const p = await h.prepare({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.equal(p.reply.status, 200, JSON.stringify(p.reply.body));
    assert.equal((await h.get("/v1/asks", auth(askerToken))).body.asks[0].state, "open");
  });

  it("rejects the wrong amount", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    for (const amount of ["24999999", "25000001", "1"]) {
      const p = await h.prepare({ from: payer.address, to: asker.address, amount, askId: a.body.id });
      assert.ok(p.reply.status === 403 || p.reply.status === 409, `status ${p.reply.status}`);
    }
    assert.equal((await h.get("/v1/asks", auth(askerToken))).body.asks[0].state, "open");
  });

  it("rejects paying anyone but the asker", async () => {
    h = new Harness();
    const { payer, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    const elsewhere = (await TestWallet.create(h)).address;
    const p = await h.prepare({ from: payer.address, to: elsewhere, amount: "25000000", askId: a.body.id });
    assert.ok(p.reply.status === 403 || p.reply.status === 409, `status ${p.reply.status}`);
  });

  it("rejects a payer the ask was not made to", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const other = await deployed();
    const a = await ask(askerToken, payer.address);
    const p = await h.prepare({ from: other.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.ok(p.reply.status === 403 || p.reply.status === 404, `status ${p.reply.status}`);
    assert.equal((await h.get("/v1/asks", auth(askerToken))).body.asks[0].state, "open");
  });

  it("rejects an ask that does not exist", async () => {
    h = new Harness();
    const { payer, asker } = await pair();
    const p = await h.prepare({ from: payer.address, to: asker.address, askId: "f".repeat(32) });
    assert.equal(p.reply.status, 404);
  });

  it("does not let an ask be paid twice", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    const first = await h.prepareAndSubmit({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.equal(first.submit.status, 200);
    const second = await h.prepare({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.ok(second.reply.status === 409, `status ${second.reply.status}`);
    assert.equal((await h.get("/v1/asks", auth(askerToken))).body.asks[0].state, "paid");
  });

  it("refuses to cancel or decline a paid ask", async () => {
    h = new Harness();
    const { payer, asker, payerToken, askerToken } = await pair();
    const a = await ask(askerToken, payer.address);
    await h.prepareAndSubmit({ from: payer.address, to: asker.address, amount: "25000000", askId: a.body.id });
    assert.equal((await h.post(`/v1/asks/${a.body.id}/cancel`, {}, auth(askerToken))).status, 409);
    assert.equal((await h.post(`/v1/asks/${a.body.id}/decline`, {}, auth(payerToken))).status, 409);
  });

  it("leaves a plain hiy without an askId untouched", async () => {
    h = new Harness();
    const { payer, asker, askerToken } = await pair();
    await ask(askerToken, payer.address);
    const r = await h.prepareAndSubmit({ from: payer.address, to: asker.address, amount: "25000000" });
    assert.equal(r.submit.status, 200);
    assert.equal((await h.get("/v1/asks", auth(askerToken))).body.asks[0].state, "open");
  });
});
