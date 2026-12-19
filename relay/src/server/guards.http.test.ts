import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import * as schemas from "./schemas.js";
import { Harness } from "./testSupport/harness.js";
import { FakeChain } from "./testSupport/fakeChain.js";
import { Policy } from "./policy.js";
import { Store } from "./store.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const skipWarnings = (x: Harness): number => x.warnings().filter((l) => /App Attest SKIPPED/.test(String(l.msg))).length;

describe("App Attest gate", () => {
  it("with HIY_DEV_SKIP_ATTEST=true every /v1 request is served and the bypass is warned about once a minute", async () => {
    h = new Harness({ env: { HIY_DEV_SKIP_ATTEST: "true" } });
    const passkey = h.newPasskey();
    await h.post("/v1/accounts/predict", passkey);
    await h.post("/v1/accounts/predict", { nonsense: true });
    await h.get("/v1/hiys/prep_missing");
    await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "d1" });
    assert.equal(skipWarnings(h), 1, "four requests, one warning");
  });

  it("/health answers without attestation, without the flag, and says nothing about the wallets", async () => {
    h = new Harness({ env: { HIY_DEV_SKIP_ATTEST: "false" } });
    const r = await h.get("/health");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { status: "ok" });
  });

  it("without the flag every /v1 route answers 401 attestation_required and nothing reaches the chain", async () => {
    h = new Harness({ env: { HIY_DEV_SKIP_ATTEST: "false" } });
    const responses = [
      await h.post("/v1/accounts/predict", h.newPasskey()),
      await h.post("/v1/accounts/deploy", { ...h.newPasskey(), idempotencyKey: "d1" }),
      await h.post("/v1/hiys/prepare", {}),
      await h.post("/v1/hiys/submit", {}),
      await h.get("/v1/hiys/prep_1"),
    ];
    for (const r of responses) {
      assert.equal(r.status, 401);
      assert.equal(r.body.error.code, "attestation_required");
    }
    assert.deepEqual(h.chain.calls, []);
    assert.equal(skipWarnings(h), 0);
  });

  it("the flag defaults to false when it is not set", () => {
    assert.equal(loadConfig({ NODE_ENV: "test", HIY_DB_PATH: ":memory:" }).devSkipAttest, false);
    assert.equal(loadConfig({ NODE_ENV: "development" }).devSkipAttest, false);
  });

  it("cannot be skipped in production: the config refuses, and so does buildApp if it is handed such a config directly", async () => {
    h = new Harness();
    assert.throws(() => new Harness({ env: { NODE_ENV: "production", HIY_DEV_SKIP_ATTEST: "true" } }), ConfigError);

    const config = { ...loadConfig({ NODE_ENV: "test", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:" }), nodeEnv: "production" as const };
    const chain = new FakeChain();
    const store = new Store(":memory:");
    try {
      const policy = new Policy({ usdcSac: chain.usdcSac, factory: chain.factory, isKnownAccount: () => false });
      assert.throws(() => buildApp({ config, store, chain, policy }), /not allowed when NODE_ENV=production/);
    } finally {
      store.close();
    }
  });

  it("in production without the flag every /v1 request is rejected", async () => {
    h = new Harness({ env: { NODE_ENV: "production", HIY_DEV_SKIP_ATTEST: "false" } });
    assert.equal((await h.post("/v1/accounts/predict", h.newPasskey())).status, 401);
    assert.equal((await h.get("/v1/hiys/prep_1")).status, 401);
    assert.equal(skipWarnings(h), 0);
  });

  it("does not gate routes outside /v1", async () => {
    h = new Harness({ env: { HIY_DEV_SKIP_ATTEST: "false" } });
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
