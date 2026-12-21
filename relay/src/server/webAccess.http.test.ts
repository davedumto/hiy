import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { loadConfig } from "./config.js";
import { corsHeaders, parseOrigins, DEFAULT_WEB_ORIGINS } from "./cors.js";
import { Harness } from "./testSupport/harness.js";

const WEB = "https://hiy-passkey.vercel.app";
let h: Harness;
afterEach(async () => { await h?.close(); });

const options = (origin: string | undefined, extra: Record<string, string> = {}) =>
  h.app.inject({ method: "OPTIONS", url: "/v1/hiys/prepare", headers: { ...(origin === undefined ? {} : { origin }), "access-control-request-method": "POST", ...extra } });

describe("CORS: the web app's origin, and only that", () => {
  it("the default is exactly the web app's origin", () => {
    assert.deepEqual(DEFAULT_WEB_ORIGINS, [WEB]);
    assert.deepEqual(loadConfig({ NODE_ENV: "test", HIY_NETWORK: "testnet", HIY_DB_PATH: ":memory:" }).webOrigins, [WEB]);
  });

  it("an answer to the web app carries its origin, Vary and the exposed Retry-After, and never allows credentials", async () => {
    h = new Harness();
    const r = await h.get("/v1/tags/nobody1", { headers: { origin: WEB } });
    assert.equal(r.status, 404);
    assert.equal(r.headers["access-control-allow-origin"], WEB);
    assert.equal(r.headers["vary"], "Origin");
    assert.equal(r.headers["access-control-expose-headers"], "Retry-After");
    assert.equal(r.headers["access-control-allow-credentials"], undefined);
  });

  it("a preflight asking for the session header is allowed, and still never allows credentials", async () => {
    h = new Harness();
    const r = await options(WEB, { "access-control-request-headers": "authorization,content-type" });
    assert.equal(r.statusCode, 204);
    assert.match(String(r.headers["access-control-allow-headers"]), /Authorization/);
    assert.equal(r.headers["access-control-allow-credentials"], undefined);
  });

  it("a preflight from the web app is answered with 204, the methods, the headers it needs and a cache time", async () => {
    h = new Harness();
    const r = await options(WEB, { "access-control-request-headers": "content-type" });
    assert.equal(r.statusCode, 204);
    assert.equal(r.headers["access-control-allow-origin"], WEB);
    assert.equal(r.headers["access-control-allow-methods"], "GET, POST, PUT, DELETE, OPTIONS");
    assert.equal(r.headers["access-control-allow-headers"], "Content-Type, Authorization");
    assert.equal(r.headers["access-control-max-age"], "600");
    assert.equal(r.body, "");
  });

  const strangers = [
    "https://evil.example", "http://hiy-passkey.vercel.app", "https://hiy-passkey.vercel.app.evil.com", "https://evil.hiy-passkey.vercel.app",
    "https://hiy-passkey.vercel.app/", "https://hiy-passkey.vercel.app:8443", "https://HIY-PASSKEY.vercel.app", "null", "*", "", "http://localhost:3000",
  ];
  for (const origin of strangers) {
    it(`gives ${JSON.stringify(origin)} no CORS headers, and refuses its preflight`, async () => {
      h = new Harness();
      const r = await h.get("/v1/tags/nobody1", { headers: { origin } });
      assert.equal(r.status, 404, "the route still answers; the browser is what refuses to show it");
      for (const name of Object.keys(r.headers)) assert.equal(name.startsWith("access-control-"), false, name);
      const pre = await options(origin);
      assert.equal(pre.statusCode, 403);
      for (const name of Object.keys(pre.headers)) assert.equal(name.startsWith("access-control-"), false, name);
    });
  }

  it("a request with no Origin (a script, the Mac app) gets no CORS headers", async () => {
    h = new Harness();
    const r = await h.get("/v1/tags/nobody1");
    for (const name of Object.keys(r.headers)) assert.equal(name.startsWith("access-control-"), false, name);
  });

  it("a refusal for too many requests still carries the headers, so the page can read Retry-After", async () => {
    h = new Harness({ env: { RATE_LIMIT_PER_IP: "2" } });
    await h.get("/v1/tags/nobody1", { headers: { origin: WEB } });
    await h.get("/v1/tags/nobody1", { headers: { origin: WEB } });
    const r = await h.get("/v1/tags/nobody1", { headers: { origin: WEB } });
    assert.equal(r.status, 429);
    assert.equal(r.headers["access-control-allow-origin"], WEB);
    assert.ok(r.headers["retry-after"]);
  });

  it("a validation error carries the headers too", async () => {
    h = new Harness();
    const r = await h.post("/v1/accounts/predict", { nonsense: true }, { headers: { origin: WEB } });
    assert.equal(r.status, 400);
    assert.equal(r.headers["access-control-allow-origin"], WEB);
  });

  it("does not touch routes outside /v1 (the health check)", async () => {
    h = new Harness();
    const r = await h.get("/health", { headers: { origin: WEB } });
    assert.equal(r.status, 200);
    assert.equal(r.headers["access-control-allow-origin"], undefined);
  });

  it("a development origin is allowed only when the operator lists it", async () => {
    h = new Harness({ env: { WEB_ORIGINS: `${WEB}, http://localhost:3000` } });
    assert.equal((await h.get("/v1/tags/nobody1", { headers: { origin: "http://localhost:3000" } })).headers["access-control-allow-origin"], "http://localhost:3000");
    assert.equal((await h.get("/v1/tags/nobody1", { headers: { origin: WEB } })).headers["access-control-allow-origin"], WEB);
    assert.equal((await h.get("/v1/tags/nobody1", { headers: { origin: "http://localhost:3001" } })).headers["access-control-allow-origin"], undefined);
  });

  it("an empty list means no browser is allowed", async () => {
    h = new Harness({ env: { WEB_ORIGINS: "" } });
    assert.equal((await h.get("/v1/tags/nobody1", { headers: { origin: WEB } })).headers["access-control-allow-origin"], undefined);
  });
});

describe("WEB_ORIGINS is checked when the relay starts", () => {
  it("accepts https origins, localhost with or without a port, and ignores duplicates and spaces", () => {
    assert.deepEqual(parseOrigins(" https://a.example , https://a.example,http://localhost,http://127.0.0.1:5173 "), ["https://a.example", "http://localhost", "http://127.0.0.1:5173"]);
  });
  for (const bad of ["*", "https://*.example.com", "http://example.com", "https://a.example/path", "https://a.example/", "a.example", "https://", "ftp://a.example", "https://a.example, *"]) {
    it(`refuses ${JSON.stringify(bad)}`, () => {
      assert.throws(() => parseOrigins(bad), /not an origin/);
      assert.throws(() => loadConfig({ NODE_ENV: "test", HIY_NETWORK: "testnet", HIY_DB_PATH: ":memory:", WEB_ORIGINS: bad }), /not an origin/);
    });
  }
  it("headers: none for a missing or unlisted origin, the preflight set only on a preflight", () => {
    assert.deepEqual(corsHeaders(undefined, [WEB], false), {});
    assert.deepEqual(corsHeaders("https://x.example", [WEB], true), {});
    assert.equal(corsHeaders(WEB, [WEB], false)["Access-Control-Allow-Methods"], undefined);
    assert.equal(corsHeaders(WEB, [WEB], true)["Access-Control-Allow-Methods"], "GET, POST, PUT, DELETE, OPTIONS");
  });
});

describe("GET /v1/accounts/by-credential/:credentialId", () => {
  it("answers with the public descriptor of the wallet, and exactly that", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const address = await h.deployAccount(passkey);
    const r = await h.get(`/v1/accounts/by-credential/${passkey.credentialId}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { address, credentialId: passkey.credentialId, publicKey: passkey.publicKey });
    assert.deepEqual(Object.keys(r.body).sort(), ["address", "credentialId", "publicKey"]);
  });

  it("finds the right wallet among several, and changes nothing", async () => {
    h = new Harness();
    const a = h.newPasskey();
    const b = h.newPasskey();
    const addressA = await h.deployAccount(a);
    const addressB = await h.deployAccount(b);
    const before = JSON.stringify([h.store.getAccount(addressA), h.store.getAccount(addressB)]);
    assert.equal((await h.get(`/v1/accounts/by-credential/${b.credentialId}`)).body.address, addressB);
    assert.equal((await h.get(`/v1/accounts/by-credential/${a.credentialId}`)).body.address, addressA);
    assert.equal(JSON.stringify([h.store.getAccount(addressA), h.store.getAccount(addressB)]), before);
  });

  it("does not return the deploy transaction, the creation time or anything about balances, tags or hiys", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    await h.deployAccount(passkey);
    const text = JSON.stringify((await h.get(`/v1/accounts/by-credential/${passkey.credentialId}`)).body);
    for (const word of ["deployTx", "createdAt", "tag", "balance", "hiys", "txHash"]) assert.equal(text.includes(word), false, word);
  });

  it("a long but legal credential id (64 bytes, the WebAuthn maximum) is looked up, not rejected for its length", async () => {
    h = new Harness();
    const r = await h.get(`/v1/accounts/by-credential/${"ab".repeat(64)}`);
    assert.equal(r.status, 404);
  });

  it("an unknown credential is a plain 404", async () => {
    h = new Harness();
    const r = await h.get(`/v1/accounts/by-credential/${"ab".repeat(16)}`);
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, "not_found");
  });

  it("a credential that was only predicted, never deployed, is not found", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    await h.post("/v1/accounts/predict", passkey);
    assert.equal((await h.get(`/v1/accounts/by-credential/${passkey.credentialId}`)).status, 404);
  });

  const malformed: Array<[string, string]> = [
    ["upper case hex", "AB".repeat(16)], ["odd length", "abc"], ["not hex", "zz".repeat(16)], ["too long (192 bytes)", "ab".repeat(192)],
    ["a path trick", "..%2f..%2fv1%2ftags"], ["a quote", "ab'--"], ["a space", "ab%20cd"],
  ];
  for (const [name, id] of malformed) {
    it(`refuses ${name} without looking anything up`, async () => {
      h = new Harness();
      const r = await h.get(`/v1/accounts/by-credential/${id}`);
      assert.equal(r.status, 400);
      assert.equal(r.body.error.code, "invalid_request");
    });
  }

  it("an absurdly long id is refused by the path limit (414) before any lookup", async () => {
    h = new Harness();
    assert.equal((await h.get(`/v1/accounts/by-credential/${"ab".repeat(1000)}`)).status, 414);
  });

  it("is limited per client: the next lookup after the limit is a 429 with Retry-After, another client is unaffected", async () => {
    h = new Harness({ env: { CREDENTIAL_LOOKUP_PER_IP: "3" } });
    const guess = (ip: string) => h.get(`/v1/accounts/by-credential/${"cd".repeat(16)}`, { remoteAddress: ip, headers: { origin: WEB } });
    for (let i = 0; i < 3; i++) assert.equal((await guess("10.0.0.1")).status, 404);
    const blocked = await guess("10.0.0.1");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers["retry-after"]) >= 1);
    assert.equal(blocked.headers["access-control-allow-origin"], WEB);
    assert.equal((await guess("10.0.0.2")).status, 404);
  });

  it("counts found and not-found lookups alike, so it cannot be used to tell them apart by timing out", async () => {
    h = new Harness({ env: { CREDENTIAL_LOOKUP_PER_IP: "2" } });
    const passkey = h.newPasskey();
    await h.deployAccount(passkey);
    assert.equal((await h.get(`/v1/accounts/by-credential/${passkey.credentialId}`)).status, 200);
    assert.equal((await h.get(`/v1/accounts/by-credential/${"ee".repeat(16)}`)).status, 404);
    assert.equal((await h.get(`/v1/accounts/by-credential/${passkey.credentialId}`)).status, 429);
  });

  it("the window passes and lookups work again", async () => {
    h = new Harness({ env: { CREDENTIAL_LOOKUP_PER_IP: "1" } });
    const id = "ab".repeat(16);
    await h.get(`/v1/accounts/by-credential/${id}`);
    assert.equal((await h.get(`/v1/accounts/by-credential/${id}`)).status, 429);
    h.clock.now += 61_000;
    assert.equal((await h.get(`/v1/accounts/by-credential/${id}`)).status, 404);
  });

  it("the store picks the oldest wallet if one credential was ever recorded twice", () => {
    h = new Harness();
    const base = { credentialId: "aa".repeat(16), publicKey: "04" + "11".repeat(64), deployTxHash: null };
    h.store.putAccount({ ...base, address: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", createdAt: 200 });
    h.store.putAccount({ ...base, address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", createdAt: 100 });
    assert.equal(h.store.getAccountByCredential(base.credentialId)?.address, "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    assert.equal(h.store.getAccountByCredential("00"), undefined);
  });
});
