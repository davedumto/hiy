import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as schemas from "./schemas.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

describe("routes outside the API", () => {
  it("/health answers without a session and says nothing about the wallets", async () => {
    h = new Harness();
    const r = await h.get("/health");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { status: "ok" });
  });

  it("/health is 503 while the chain does not answer, and 200 again once it does", async () => {
    h = new Harness();
    const real = h.chain.latestLedger.bind(h.chain);
    h.chain.latestLedger = async () => { throw new Error("socket hang up"); };
    const down = await h.get("/health");
    assert.equal(down.status, 503);
    assert.deepEqual(down.body, { status: "starting" });
    h.chain.latestLedger = real;
    h.clock.now += 1_500;
    assert.equal((await h.get("/health")).status, 200);
  });

  it("/health is 503 when the chain hangs instead of failing, and does not hang with it", async () => {
    h = new Harness();
    h.chain.latestLedger = () => new Promise<number>(() => {});
    const started = Date.now();
    assert.equal((await h.get("/health")).status, 503);
    assert.ok(Date.now() - started < 5_000);
  });

  it("/health is 503 when the chain reports no ledger", async () => {
    h = new Harness();
    h.chain.latestLedger = async () => 0;
    assert.equal((await h.get("/health")).status, 503);
  });

  it("/health is 503 when the database does not answer", async () => {
    h = new Harness();
    h.store.ping = () => { throw new Error("database is locked"); };
    assert.equal((await h.get("/health")).status, 503);
  });

  it("/health asks the chain at most once in 5 seconds when it is well, and once a second when it is not", async () => {
    h = new Harness();
    for (let i = 0; i < 20; i++) await h.get("/health");
    assert.equal(h.chain.count("latestLedger"), 1);
    h.clock.now += 5_001;
    await h.get("/health");
    assert.equal(h.chain.count("latestLedger"), 2);

    h.chain.latestLedger = async () => { throw new Error("down"); };
    h.clock.now += 5_001;
    for (let i = 0; i < 5; i++) assert.equal((await h.get("/health")).status, 503);
  });

  it("/health is not limited per client (the host polls it)", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_IP: "2" } });
    for (let i = 0; i < 6; i++) assert.equal((await h.get("/health")).status, 200);
  });

  it("an unknown route is a plain 404", async () => {
    h = new Harness();
    const r = await h.get("/nothing-here");
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, "not_found");
  });
});

describe("rate limits", () => {
  it("per IP: the request over the limit is 429 with Retry-After, other IPs are unaffected, and the window resets", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_IP: "3", RATE_LIMIT_WINDOW_MS: "60000" } });
    const from = (ip: string) => ({ remoteAddress: ip });
    for (let i = 0; i < 3; i++) assert.equal((await h.get("/v1/hiys/prep_x", from("10.0.0.1"))).status, 404);
    const limited = await h.get("/v1/hiys/prep_x", from("10.0.0.1"));
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, "rate_limited");
    assert.match(limited.body.error.message, /client/);
    assert.equal(limited.headers["retry-after"], "60");
    assert.equal((await h.get("/v1/hiys/prep_x", from("10.0.0.2"))).status, 404, "another IP");

    h.clock.now += 60_000;
    assert.equal((await h.get("/v1/hiys/prep_x", from("10.0.0.1"))).status, 404, "a new window");
  });

  it("per account: the limit follows the account across IPs, and other accounts are unaffected", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_ACCOUNT: "3", RATE_LIMIT_PER_IP: "1000" } });
    const busy = await h.deployAccount(); // 1 request against this passkey's credential id, not `busy`
    const other = await h.deployAccount();
    const prepare = (from: string, ip: string) => h.post("/v1/hiys/prepare", { from, to: busy, amount: "1", idempotencyKey: h.uniqueKey() }, { remoteAddress: ip });
    assert.equal((await prepare(busy, "10.0.0.1")).status, 200);
    assert.equal((await prepare(busy, "10.0.0.2")).status, 200);
    assert.equal((await prepare(busy, "10.0.0.3")).status, 200);
    const limited = await prepare(busy, "10.0.0.4");
    assert.equal(limited.status, 429);
    assert.match(limited.body.error.message, /account/);
    assert.ok(Number(limited.headers["retry-after"]) >= 1);
    assert.equal((await prepare(other, "10.0.0.1")).status, 200, "a different account");
  });

  it("per account also covers submit and status for that account's transfers", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_ACCOUNT: "3", RATE_LIMIT_PER_IP: "1000" } });
    const prepared = await h.prepare(); // 1: prepare
    const signed = h.sign(prepared.reply.body.authEntryXdr);
    assert.equal((await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 100 })).status, 200); // 2
    assert.equal((await h.get(`/v1/hiys/${prepared.preparedId}`)).status, 200); // 3
    const limited = await h.get(`/v1/hiys/${prepared.preparedId}`);
    assert.equal(limited.status, 429);
  });

  it("an idempotent replay of prepare still counts", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_ACCOUNT: "2", RATE_LIMIT_PER_IP: "1000" } });
    const first = await h.prepare({ idempotencyKey: "same" });
    assert.equal(first.reply.status, 200);
    assert.equal((await h.prepare({ from: first.from, to: first.to, amount: first.amount, idempotencyKey: "same" })).reply.status, 200);
    assert.equal((await h.prepare({ from: first.from, to: first.to, amount: first.amount, idempotencyKey: "same" })).reply.status, 429);
  });

  it("deploy and predict count against the passkey's credential id", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_ACCOUNT: "2", RATE_LIMIT_PER_IP: "1000" } });
    const passkey = h.newPasskey();
    assert.equal((await h.post("/v1/accounts/predict", passkey)).status, 200);
    assert.equal((await h.post("/v1/accounts/predict", passkey)).status, 200);
    assert.equal((await h.post("/v1/accounts/predict", passkey)).status, 429);
    assert.equal((await h.post("/v1/accounts/predict", h.newPasskey())).status, 200);
  });
});

describe("errors", () => {
  it("every error body has the documented shape", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const replies = [
      await h.post("/v1/accounts/predict", { bad: 1 }),
      await h.get("/v1/hiys/prep_missing"),
      await h.get("/nope"),
      await h.post("/v1/hiys/prepare", { from: "x" }),
      await h.post("/v1/accounts/predict", "{", { headers: { "content-type": "application/json" } }),
      await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "k" }),
      await h.post("/v1/accounts/deploy", { ...h.newPasskey(), idempotencyKey: "k" }),
    ];
    assert.deepEqual(replies.map((r) => r.status), [400, 404, 404, 400, 400, 200, 409]);
    for (const r of replies.filter((x) => x.status >= 400)) assert.deepEqual(schemas.errorResponse.parse(r.body), r.body);
  });

  it("an unexpected exception is a generic 500 that leaks nothing, and it is logged", async () => {
    h = new Harness();
    h.chain.predictCrash = new Error("database password is hunter2 at /etc/relay/secret");
    const r = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: { code: "internal", message: "internal error" } });
    assert.ok(!JSON.stringify(r).includes("hunter2"));
    assert.ok(h.logs.some((l) => l.level === 50), "logged at error level");
  });

  it("a response that does not match its schema is a 500, never sent", async () => {
    h = new Harness();
    h.chain.predictReturns = "definitely not an address";
    const r = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(r.status, 500);
    assert.equal(r.body.error.code, "internal");
    assert.ok(!JSON.stringify(r.body).includes("definitely"));
  });

  it("no request body is written to the logs", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    h.chain.predictCrash = new Error("boom");
    await h.post("/v1/accounts/predict", passkey);
    assert.ok(!JSON.stringify(h.logs).includes(passkey.publicKey));
  });
});
