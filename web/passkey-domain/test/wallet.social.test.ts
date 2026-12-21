import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RelayError, type FetchLike } from "../src/wallet/relayClient.ts";
import { createSocialClient } from "../src/wallet/social.ts";

const A = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR";
const B = "CDRSFLDLYM2GGJM7MQ5T5D6MG2QJ6QVQQPJSDAVJ524J3PPTAR2Y6VJL";
const TOKEN = "ab".repeat(32);
const ID = "0123456789abcdef";

type Init = Parameters<FetchLike>[1];
function client(answer: (url: string, init?: Init) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const seen: Array<{ url: string; init?: Init }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push({ url, init });
    const a = answer(url, init);
    const status = a.status ?? 200;
    return { ok: status < 300, status, headers: { get: (n: string) => a.headers?.[n.toLowerCase()] ?? null }, json: async () => { if (a.body === undefined) throw new Error("no body"); return a.body; } };
  };
  return { api: createSocialClient("https://relay.example/", fetchImpl), seen };
}

const ask = { id: ID, asker: A, payer: B, amount: "250000000", reason: "lunch", state: "open", createdAt: 5, updatedAt: 5, paidTxHash: null };

describe("the social relay client", () => {
  it("sends the session as a Bearer header and amounts as text, never a number", async () => {
    const { api, seen } = client(() => ({ body: ask }));
    const made = await api.createAsk(TOKEN, { to: B, amount: 250_000_000n, reason: "lunch", idempotencyKey: "k1" });
    assert.equal(made.amount, 250_000_000n);
    assert.equal(seen[0]!.url, "https://relay.example/v1/asks");
    assert.equal(seen[0]!.init!.headers!["Authorization"], `Bearer ${TOKEN}`);
    assert.deepEqual(JSON.parse(seen[0]!.init!.body!), { to: B, amount: "250000000", reason: "lunch", idempotencyKey: "k1" });
  });

  it("a hiy is prepared with its amount as text and the optional links it was given", async () => {
    const { api, seen } = client(() => ({ body: { preparedId: "p1", authEntryXdr: "AAAA", latestLedger: 10, networkPassphrase: "net" } }));
    await api.prepareHiy({ from: A, to: B, amount: 1n, idempotencyKey: "k", askId: ID, voiceId: ID });
    assert.deepEqual(JSON.parse(seen[0]!.init!.body!), { from: A, to: B, amount: "1", idempotencyKey: "k", askId: ID, voiceId: ID });
    assert.equal(seen[0]!.init!.headers!["Authorization"], undefined, "a hiy is signed by the passkey, not by a session");
  });

  it("lists hiys and asks, reading base units as bigint", async () => {
    const hiy = { preparedId: "p", idempotencyKey: "k", from: A, to: B, amount: "10000000", reason: "", state: "success", txHash: "ab".repeat(32), createdAt: 9, askId: null, voice: { id: ID, durationMs: 800 } };
    const c = client((url) => ({ body: url.includes("/v1/hiys") ? { hiys: [hiy] } : { asks: [ask] } }));
    const hiys = await c.api.hiys(A);
    assert.equal(hiys[0]!.amount, 10_000_000n);
    assert.deepEqual(hiys[0]!.voice, { id: ID, durationMs: 800 });
    assert.equal(c.seen[0]!.url, `https://relay.example/v1/hiys?account=${A}`);
    assert.equal((await c.api.asks(TOKEN, 3))[0]!.state, "open");
    assert.equal(c.seen[1]!.url, "https://relay.example/v1/asks?since=3");
  });

  it("a malformed answer is refused, not guessed at", async () => {
    await assert.rejects(() => client(() => ({ body: { ...ask, amount: 5 } })).api.createAsk(TOKEN, { to: B, amount: 1n, idempotencyKey: "k" }), (e: RelayError) => e.code === "bad_answer");
    await assert.rejects(() => client(() => ({ body: { ...ask, state: "weird" } })).api.cancelAsk(TOKEN, ID), (e: RelayError) => e.code === "bad_answer");
    await assert.rejects(() => client(() => ({ body: { hiys: "no" } })).api.hiys(A), (e: RelayError) => e.code === "bad_answer");
    await assert.rejects(() => client(() => ({ body: { token: "short", expiresAt: 1 } })).api.openSession({} as never), (e: RelayError) => e.code === "bad_answer");
  });

  it("a tag that does not exist is null; other failures are errors", async () => {
    assert.equal(await client(() => ({ status: 404, body: { error: { code: "not_found", message: "no" } } })).api.tagAddress("nobody"), null);
    assert.equal(await client(() => ({ body: { tag: "dumto", address: B } })).api.tagAddress("dumto"), B);
    await assert.rejects(() => client(() => ({ status: 500 })).api.tagAddress("x"), (e: RelayError) => e.status === 500);
  });

  it("the session is opened with the signed fields and closed with DELETE", async () => {
    const { api, seen } = client((url, init) => (init?.method === "DELETE" ? { body: {} } : { body: { token: TOKEN, expiresAt: 99 } }));
    assert.deepEqual(await api.openSession({ address: A } as never), { token: TOKEN, expiresAt: 99 });
    await api.closeSession(TOKEN);
    assert.equal(seen[1]!.init!.method, "DELETE");
    assert.equal(seen[1]!.init!.headers!["Authorization"], `Bearer ${TOKEN}`);
  });

  it("hiyves and bills use the right paths and read shares", async () => {
    const bill = { id: ID, hiyveId: ID, creator: A, title: "dinner", total: "300", state: "open", createdAt: 1, settledAt: null, shares: [{ address: B, amount: "100", state: "unpaid", paidTxHash: null }] };
    const c = client(() => ({ body: bill }));
    const made = await c.api.createBill(TOKEN, ID, { title: "dinner", total: 300n, idempotencyKey: "k", includeMe: true });
    assert.equal(made.shares[0]!.amount, 100n);
    assert.equal(c.seen[0]!.url, `https://relay.example/v1/hiyves/${ID}/bills`);
    assert.deepEqual(JSON.parse(c.seen[0]!.init!.body!), { title: "dinner", total: "300", idempotencyKey: "k", includeMe: true });
  });

  it("a voice note goes up as audio/mp4 with the session, and comes back as bytes", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const binary = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "POST") return new Response(JSON.stringify({ id: ID, durationMs: 900, size: 3 }), { status: 200 });
      return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createSocialClient("https://relay.example", async () => { throw new Error("json helper not used for audio"); }, binary);
    assert.deepEqual(await api.uploadVoice(TOKEN, B, new Uint8Array([1, 2, 3])), { id: ID, durationMs: 900, size: 3 });
    assert.equal(calls[0]!.url, `https://relay.example/v1/voice?to=${B}`);
    assert.deepEqual(calls[0]!.init!.headers, { "Content-Type": "audio/mp4", Authorization: `Bearer ${TOKEN}` });
    assert.deepEqual([...(await api.downloadVoice(TOKEN, ID))], [9, 8, 7]);
  });

  it("a picture is sent as an image/jpeg PUT with the session, and removed with a DELETE", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const binary = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ updatedAt: 1, size: 3 }), { status: 200 });
    }) as unknown as typeof fetch;
    const { api: _unused, seen } = client(() => ({ body: {} }));
    const fetchImpl: FetchLike = async (url, init) => { seen.push({ url, init }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) } as never; };
    const api = createSocialClient("https://relay.example", fetchImpl, binary);
    await api.uploadAvatar(TOKEN, new Uint8Array([0xff, 0xd8, 0xff]));
    assert.equal(calls[0]!.url, "https://relay.example/v1/avatar");
    assert.equal(calls[0]!.init.method, "PUT");
    assert.deepEqual(calls[0]!.init.headers, { "Content-Type": "image/jpeg", Authorization: `Bearer ${TOKEN}` });
    await api.deleteAvatar(TOKEN);
    assert.equal(seen.at(-1)!.url, "https://relay.example/v1/avatar");
    assert.equal(seen.at(-1)!.init!.method, "DELETE");
    assert.equal(seen.at(-1)!.init!.headers!["Authorization"], `Bearer ${TOKEN}`);
  });

  it("a refused picture keeps the relay's code, and a dropped connection is network_error", async () => {
    const tooBig = (async () => new Response(JSON.stringify({ error: { code: "too_large", message: "64 KB" } }), { status: 413 })) as unknown as typeof fetch;
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const f: FetchLike = async () => { throw new Error("unused"); };
    await assert.rejects(() => createSocialClient("https://r.example", f, tooBig).uploadAvatar(TOKEN, new Uint8Array(2)), (e: RelayError) => e.status === 413 && e.code === "too_large");
    await assert.rejects(() => createSocialClient("https://r.example", f, down).uploadAvatar(TOKEN, new Uint8Array(2)), (e: RelayError) => e.code === "network_error");
  });

  it("voice failures keep the relay's code (too large) and a dropped connection is network_error", async () => {
    const tooBig = (async () => new Response(JSON.stringify({ error: { code: "too_large", message: "1 MB" } }), { status: 413 })) as unknown as typeof fetch;
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const f: FetchLike = async () => { throw new Error("unused"); };
    await assert.rejects(() => createSocialClient("https://r.example", f, tooBig).uploadVoice(TOKEN, B, new Uint8Array(2)), (e: RelayError) => e.status === 413 && e.code === "too_large");
    await assert.rejects(() => createSocialClient("https://r.example", f, down).downloadVoice(TOKEN, ID), (e: RelayError) => e.code === "network_error");
  });
});
