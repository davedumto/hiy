import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { concat } from "../../../shared/core/src/index.ts";
import { loadBalance, memoryTextStore, readCachedBalance } from "../src/wallet/balance.ts";
import { RelayError, createRelayClient, type FetchLike } from "../src/wallet/relayClient.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { FakeRelay, assertWith, point65 } from "./wallet/fakes.ts";

function respond(status: number, body: unknown, headers: Record<string, string> = {}): ReturnType<FetchLike> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => { if (body === undefined) throw new Error("no body"); return body; } });
}

function client(handler: (url: string, init?: Parameters<FetchLike>[1]) => ReturnType<FetchLike>) {
  const seen: Array<{ url: string; init?: Parameters<FetchLike>[1] }> = [];
  const api = createRelayClient("https://relay.example/", (url, init) => { seen.push({ url, init }); return handler(url, init); });
  return { api, seen };
}

const ADDRESS = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR";

describe("the relay client", () => {
  it("predict and deploy post JSON to the right paths and read the address", async () => {
    const { api, seen } = client(async (url) => respond(200, url.endsWith("predict") ? { address: ADDRESS } : { address: ADDRESS, txHash: "ab" }));
    assert.equal(await api.predict("aa", "04bb"), ADDRESS);
    assert.deepEqual(await api.deploy("aa", "04bb", "key-1"), { address: ADDRESS, txHash: "ab" });
    assert.equal(seen[0]!.url, "https://relay.example/v1/accounts/predict");
    assert.equal(seen[0]!.init!.method, "POST");
    assert.deepEqual(JSON.parse(seen[0]!.init!.body!), { credentialId: "aa", publicKey: "04bb" });
    assert.deepEqual(JSON.parse(seen[1]!.init!.body!), { credentialId: "aa", publicKey: "04bb", idempotencyKey: "key-1" });
    assert.equal(seen[1]!.init!.headers!["Content-Type"], "application/json");
  });

  it("a deploy with no hash yet (already on chain) is still a deploy", async () => {
    const { api } = client(async () => respond(200, { address: ADDRESS, txHash: null }));
    assert.deepEqual(await api.deploy("aa", "04bb", "k"), { address: ADDRESS, txHash: null });
  });

  it("a lookup that finds nothing is null; a lookup that fails is an error, not null", async () => {
    assert.equal(await client(async () => respond(404, { error: { code: "not_found", message: "no" } })).api.byCredential("aa"), null);
    await assert.rejects(() => client(async () => respond(429, { error: { code: "rate_limited", message: "slow" } }, { "retry-after": "12" })).api.byCredential("aa"), (e: RelayError) => e.code === "rate_limited" && e.retryAfterSeconds === 12);
    await assert.rejects(() => client(async () => respond(500, undefined)).api.byCredential("aa"), (e: RelayError) => e.status === 500 && e.code === "unknown");
  });

  it("a lookup answer missing a field is refused", async () => {
    await assert.rejects(() => client(async () => respond(200, { address: ADDRESS, credentialId: "aa" })).api.byCredential("aa"), (e: RelayError) => e.code === "bad_answer");
  });

  it("the credential id is put in the path safely", async () => {
    const { api, seen } = client(async () => respond(404, { error: { code: "not_found", message: "no" } }));
    await api.byCredential("../x?y=1");
    assert.equal(seen[0]!.url, "https://relay.example/v1/accounts/by-credential/..%2Fx%3Fy%3D1");
  });

  it("an unreachable relay is a network_error with status 0", async () => {
    const { api } = client(async () => { throw new TypeError("fetch failed"); });
    await assert.rejects(() => api.predict("aa", "04"), (e: RelayError) => e.status === 0 && e.code === "network_error");
  });

  it("tagOf reads the tag or null; reserveTag sends the signed fields with the tag", async () => {
    assert.equal(await client(async () => respond(200, { tag: "ama" })).api.tagOf(ADDRESS), "ama");
    assert.equal(await client(async () => respond(200, { tag: null })).api.tagOf(ADDRESS), null);
    const { api, seen } = client(async () => respond(200, { tag: "ama", address: ADDRESS }));
    await api.reserveTag("ama", { address: ADDRESS, nonce: "n" } as never);
    assert.deepEqual(JSON.parse(seen[0]!.init!.body!), { tag: "ama", address: ADDRESS, nonce: "n" });
    assert.equal(seen[0]!.url, "https://relay.example/v1/tags/reserve");
  });

  it("balance is exact base units as a bigint, even past 2^53, and a malformed one is refused", async () => {
    const big = "90071992547409930001";
    assert.equal((await client(async () => respond(200, { address: ADDRESS, balance: big, readAt: 5 })).api.balance(ADDRESS)).balance, 90071992547409930001n);
    for (const bad of [{ balance: "-1", readAt: 1 }, { balance: "1.5", readAt: 1 }, { balance: 12, readAt: 1 }, { balance: "1" }, { balance: "1", readAt: "now" }]) {
      await assert.rejects(() => client(async () => respond(200, { address: ADDRESS, ...bad })).api.balance(ADDRESS), RelayError);
    }
  });

  it("every call carries a timeout signal", async () => {
    const { api, seen } = client(async () => respond(200, { address: ADDRESS }));
    await api.predict("aa", "04");
    assert.ok(seen[0]!.init!.signal);
  });
});

describe("the balance shown", () => {
  const T = ADDRESS;
  it("a fresh read is shown and remembered", async () => {
    const relay = new FakeRelay();
    relay.balances.set(T, 12_0000000n);
    const store = memoryTextStore();
    assert.deepEqual(await loadBalance(relay, store, T), { kind: "fresh", balance: 12_0000000n, readAt: relay.clock });
    assert.deepEqual(readCachedBalance(store, T), { balance: 12_0000000n, readAt: relay.clock });
  });

  it("when the relay cannot be reached the last balance is shown as stale with its time, never as zero", async () => {
    const relay = new FakeRelay();
    relay.balances.set(T, 5n);
    const store = memoryTextStore();
    await loadBalance(relay, store, T);
    relay.down.add("balance");
    assert.deepEqual(await loadBalance(relay, store, T), { kind: "stale", balance: 5n, readAt: relay.clock });
  });

  it("with nothing remembered it is unavailable, not zero", async () => {
    const relay = new FakeRelay();
    relay.down.add("balance");
    assert.deepEqual(await loadBalance(relay, memoryTextStore(), T), { kind: "unavailable" });
  });

  it("a real zero is a real zero", async () => {
    assert.deepEqual(await loadBalance(new FakeRelay(), memoryTextStore(), T), { kind: "fresh", balance: 0n, readAt: 1_700_000_000_000 });
  });

  it("one wallet's remembered balance is never shown for another", async () => {
    const relay = new FakeRelay();
    relay.balances.set(T, 9n);
    const store = memoryTextStore();
    await loadBalance(relay, store, T);
    relay.down.add("balance");
    assert.deepEqual(await loadBalance(relay, store, "CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY"), { kind: "unavailable" });
  });

  it("an answer for a different wallet is not trusted or remembered", async () => {
    const relay = new FakeRelay();
    relay.balance = async () => ({ address: "CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY", balance: 1n, readAt: 1 });
    const store = memoryTextStore();
    assert.deepEqual(await loadBalance(relay, store, T), { kind: "unavailable" });
    assert.equal(readCachedBalance(store, T), null);
  });

  it("damaged remembered values count as nothing", () => {
    for (const raw of ["not json", "{}", '{"balance":"-1","readAt":1}', '{"balance":"1","readAt":"x"}', '{"balance":1,"readAt":1}', "null"]) {
      const store = memoryTextStore();
      store.set(`hiy.balance.${T}`, raw);
      assert.equal(readCachedBalance(store, T), null, raw);
    }
  });
});

describe("checking an assertion", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pk = point65(publicKey);
  const id = new Uint8Array(32).fill(2);
  const challenge = new Uint8Array(32).map((_, i) => i);

  it("accepts a good one", async () => {
    assert.equal(await verifyAssertion(pk, challenge, assertWith(privateKey, id, challenge)), true);
  });

  it("refuses a different challenge, a different key, a wrong type, missing presence or verification flags, and a flipped signature bit", async () => {
    const good = assertWith(privateKey, id, challenge);
    assert.equal(await verifyAssertion(pk, new Uint8Array(32), good), false);
    assert.equal(await verifyAssertion(point65(generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey), challenge, good), false);
    assert.equal(await verifyAssertion(pk, challenge, assertWith(privateKey, id, challenge, { type: "webauthn.create" })), false);
    assert.equal(await verifyAssertion(pk, challenge, assertWith(privateKey, id, challenge, { flags: 0x01 })), false);
    assert.equal(await verifyAssertion(pk, challenge, assertWith(privateKey, id, challenge, { flags: 0x04 })), false);
    const flipped = good.signature.slice();
    flipped[10] = flipped[10]! ^ 1;
    assert.equal(await verifyAssertion(pk, challenge, { ...good, signature: flipped }), false);
    const authData = good.authenticatorData.slice();
    authData[36] = authData[36]! ^ 1; // a counter byte
    assert.equal(await verifyAssertion(pk, challenge, { ...good, authenticatorData: authData }), false);
  });

  it("refuses garbage without throwing", async () => {
    const good = assertWith(privateKey, id, challenge);
    assert.equal(await verifyAssertion(pk, challenge, { ...good, clientDataJson: new TextEncoder().encode("not json") }), false);
    assert.equal(await verifyAssertion(pk, challenge, { ...good, authenticatorData: new Uint8Array(3) }), false);
    assert.equal(await verifyAssertion(pk, challenge, { ...good, signature: new Uint8Array(10) }), false);
    assert.equal(await verifyAssertion(new Uint8Array(65), challenge, good), false);
    assert.equal(await verifyAssertion(concat(pk, pk), challenge, good), false);
  });
});
