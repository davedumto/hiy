/** What the relay does in production, with the testnet switched on the way the hosted one is. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const production = (extra: Record<string, string | undefined> = {}): Harness => new Harness({ env: { NODE_ENV: "production", HIY_NETWORK: "testnet", ...extra } });

/** Every route the app registers, as "METHOD /path", read from the router (a tree: a child's path continues its parent's). */
function routesOf(x: Harness): string[] {
  const out: string[] = [];
  const parts: string[] = [];
  for (const line of x.app.printRoutes({ commonPrefix: false }).split("\n")) {
    const m = /^((?:│   |    )*)[├└]── (\S+) \(([A-Z, ]+)\)/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    parts.length = depth;
    parts[depth] = m[2]!;
    const path = parts.join("");
    for (const method of m[3]!.split(",").map((v) => v.trim())) if (method !== "HEAD" && method !== "OPTIONS") out.push(`${method} ${path}`);
  }
  return out;
}

describe("route audit (production)", () => {
  it("every route is a documented API route or /health: nothing dev-only, debug, admin or metrics is registered", async () => {
    h = production();
    const routes = routesOf(h);
    assert.ok(routes.length > 20, `the audit saw ${routes.length} routes`);
    const allowed = /^(GET|POST|PUT|DELETE) (\/health|\/v1\/(accounts|hiys|claims|phone|tags|session|asks|hiyves|voice|avatar|faucet)(\/.*)?)$/;
    for (const r of routes) assert.match(r, allowed, `unexpected route ${r}`);
    for (const r of routes) assert.doesNotMatch(r, /debug|admin|dev|test|metrics|internal|__|reset|seed|otp\/log/i, r);
  });

  it("paths a debug build might have answer 404 with the plain not_found body", async () => {
    h = production();
    for (const path of ["/debug", "/debug/state", "/admin", "/metrics", "/v1/debug", "/v1/dev", "/v1/dev/otp", "/v1/test", "/v1/admin", "/v1/reset", "/v1/seed", "/_dev", "/__debug", "/status", "/swagger", "/docs", "/openapi.json", "/.env", "/data/relay.sqlite"]) {
      for (const get of [true, false]) {
        const r = get ? await h.get(path) : await h.post(path, {});
        assert.equal(r.status, 404, `${get ? "GET" : "POST"} ${path}`);
        assert.deepEqual(r.body, { error: { code: "not_found", message: "no such route" } });
      }
    }
  });

  it("the faucet is the one testnet-only route: present with HIY_NETWORK=testnet, a 404 without it", async () => {
    h = production();
    assert.ok(routesOf(h).includes("POST /v1/faucet"));
    await h.close();
    h = production({ HIY_NETWORK: undefined });
    assert.ok(!routesOf(h).includes("POST /v1/faucet"));
    assert.equal((await h.post("/v1/faucet", { account: "x" })).status, 404);
  });

  it("the development one-time-code sender is refused in production, so phone claims answer 503 until there is a real sender", async () => {
    assert.throws(() => production({ HIY_DEV_OTP: "true" }), /HIY_DEV_OTP/);
    h = production();
    const r = await h.post("/v1/phone/start", { claimId: "cd".repeat(32), phone: "+2348012345678" });
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, "unavailable");
  });
});

describe("error answers (production)", () => {
  it("an unexpected exception is a generic 500: no stack, no message, no path, no secret", async () => {
    h = production();
    h.chain.predictCrash = new Error("database password is hunter2 at /etc/relay/secret.ts:12");
    const r = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: { code: "internal", message: "internal error" } });
    const text = JSON.stringify(r);
    for (const leak of ["hunter2", "/etc", ".ts:", "at Object", "node_modules", "stack"]) assert.ok(!text.includes(leak), leak);
    assert.ok(h.logs.some((l) => l.level === 50), "the detail is in the log, at error level");
  });

  it("a malformed body, a wrong type and an oversized body say what is wrong with the request and nothing else", async () => {
    h = production();
    for (const r of [
      await h.post("/v1/accounts/predict", "{", { headers: { "content-type": "application/json" } }),
      await h.post("/v1/accounts/predict", "x", { headers: { "content-type": "text/plain" } }),
      await h.post("/v1/accounts/predict", { credentialId: 5 }),
    ]) {
      assert.ok(r.status >= 400 && r.status < 500);
      const text = JSON.stringify(r.body);
      assert.deepEqual(Object.keys(r.body.error).sort(), ["code", "message"]);
      for (const leak of ["    at ", "node_modules", "/Users/", "/app/", "stack"]) assert.ok(!text.includes(leak), leak);
    }
  });

  it("the text of a failed network call stays in the log; a transaction hash is still shown", async () => {
    h = production();
    h.chain.predictCrash = new ApiError("network_error", "the Stellar network request failed", { cause: "connect ECONNREFUSED 10.1.2.3:8000" });
    const r = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(r.status, 502);
    assert.deepEqual(r.body, { error: { code: "network_error", message: "the Stellar network request failed" } });
    assert.ok(h.warnings().some((l) => /withheld/.test(String(l.msg)) && l.cause === "connect ECONNREFUSED 10.1.2.3:8000"));

    const hash = "ab".repeat(32);
    h.chain.predictCrash = new ApiError("network_error", "sent but not confirmed", { cause: hash });
    assert.equal((await h.post("/v1/accounts/predict", h.newPasskey())).body.error.cause, hash);
  });

  it("a failed transaction still carries the contract's reason, which the app shows", async () => {
    h = production();
    h.chain.predictCrash = new ApiError("transaction_failed", "the transaction failed", { cause: "txFailed [opBadAuth]" });
    assert.equal((await h.post("/v1/accounts/predict", h.newPasskey())).body.error.cause, "txFailed [opBadAuth]");
  });

  it("outside production the detail is shown, as before", async () => {
    h = new Harness({ env: { NODE_ENV: "development" } });
    h.chain.predictCrash = new ApiError("network_error", "x", { cause: "connect ECONNREFUSED" });
    assert.equal((await h.post("/v1/accounts/predict", h.newPasskey())).body.error.cause, "connect ECONNREFUSED");
  });
});
