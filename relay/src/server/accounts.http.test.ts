import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import * as schemas from "./schemas.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

describe("POST /v1/accounts/predict", () => {
  it("returns the account address and sends nothing", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const r = await h.post("/v1/accounts/predict", passkey);
    assert.equal(r.status, 200);
    assert.deepEqual(schemas.predictResponse.parse(r.body), r.body);
    assert.equal(h.chain.count("deployAccount"), 0);
    assert.equal(h.chain.count("submitTransfer"), 0);
  });

  it("is deterministic per passkey and different between passkeys", async () => {
    h = new Harness();
    const a = h.newPasskey();
    const first = await h.post("/v1/accounts/predict", a);
    const second = await h.post("/v1/accounts/predict", a);
    const other = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(first.body.address, second.body.address);
    assert.notEqual(first.body.address, other.body.address);
  });

  it("rejects a bad field with a 400 that names it", async () => {
    h = new Harness();
    const good = h.newPasskey();
    for (const [field, value] of [["credentialId", "ZZ"], ["credentialId", ""], ["publicKey", "04"], ["publicKey", good.publicKey.toUpperCase()], ["credentialId", 5]] as const) {
      const r = await h.post("/v1/accounts/predict", { ...good, [field]: value });
      assert.equal(r.status, 400, `${field}=${String(value)}`);
      assert.equal(r.body.error.code, "invalid_request");
      assert.match(r.body.error.message, new RegExp(field));
    }
  });

  it("rejects unknown fields, missing fields, a missing body and a non-object body", async () => {
    h = new Harness();
    const good = h.newPasskey();
    assert.equal((await h.post("/v1/accounts/predict", { ...good, extra: true })).status, 400);
    assert.equal((await h.post("/v1/accounts/predict", { credentialId: good.credentialId })).status, 400);
    assert.equal((await h.post("/v1/accounts/predict", {})).status, 400);
    assert.equal((await h.post("/v1/accounts/predict", [good])).status, 400);
    assert.equal((await h.post("/v1/accounts/predict", "null", { headers: { "content-type": "application/json" } })).status, 400);
  });

  it("rejects malformed JSON, a wrong content type and an oversized body, all as invalid_request", async () => {
    h = new Harness();
    const malformed = await h.post("/v1/accounts/predict", "{not json", { headers: { "content-type": "application/json" } });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error.code, "invalid_request");
    const text = await h.post("/v1/accounts/predict", "hello", { headers: { "content-type": "text/plain" } });
    assert.equal(text.status, 400);
    assert.equal(text.body.error.code, "invalid_request");
    const huge = await h.post("/v1/accounts/predict", JSON.stringify({ credentialId: "a2".repeat(70_000) }), { headers: { "content-type": "application/json" } });
    assert.equal(huge.status, 400);
    assert.equal(huge.body.error.code, "invalid_request");
  });

  it("answers a failure of the chain as network_error without leaking the exception", async () => {
    h = new Harness();
    h.chain.predictCrash = new ApiError("network_error", "the Stellar network request failed", { cause: "connect ECONNREFUSED" });
    const r = await h.post("/v1/accounts/predict", h.newPasskey());
    assert.equal(r.status, 502);
    assert.equal(r.body.error.code, "network_error");
    assert.equal(r.body.error.cause, "connect ECONNREFUSED");
  });
});

describe("POST /v1/accounts/deploy", () => {
  it("deploys once, records the account and answers with the address and hash", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const predicted = (await h.post("/v1/accounts/predict", passkey)).body.address;
    const r = await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-1" });
    assert.equal(r.status, 200);
    assert.deepEqual(schemas.deployResponse.parse(r.body), r.body);
    assert.equal(r.body.address, predicted);
    assert.match(r.body.txHash, /^[0-9a-f]{64}$/);
    assert.equal(h.chain.count("deployAccount"), 1);
    const stored = h.store.getAccount(predicted);
    assert.equal(stored?.credentialId, passkey.credentialId);
    assert.equal(stored?.deployTxHash, r.body.txHash);
  });

  it("replaying the same key and body returns the same answer with no second transaction", async () => {
    h = new Harness();
    const body = { ...h.newPasskey(), idempotencyKey: "deploy-1" };
    const first = await h.post("/v1/accounts/deploy", body);
    const again = await h.post("/v1/accounts/deploy", body);
    assert.deepEqual(again.body, first.body);
    assert.equal(h.chain.count("deployAccount"), 1);
  });

  it("the same key with a different passkey is a conflict and deploys nothing", async () => {
    h = new Harness();
    await h.post("/v1/accounts/deploy", { ...h.newPasskey(), idempotencyKey: "deploy-1" });
    const r = await h.post("/v1/accounts/deploy", { ...h.newPasskey(), idempotencyKey: "deploy-1" });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "conflict");
    assert.equal(h.chain.count("deployAccount"), 1);
  });

  it("a second key for the same passkey answers with the existing account and the original hash", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const first = await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-1" });
    const second = await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-2" });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);
    assert.equal(h.chain.count("deployAccount"), 1);
  });

  it("an account that is already on chain but unknown to the relay is registered with a null hash", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const address = (await h.post("/v1/accounts/predict", passkey)).body.address;
    h.chain.deployed.add(address);
    const r = await h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-1" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { address, txHash: null });
    assert.equal(h.chain.count("deployAccount"), 0);
    assert.ok(h.store.getAccount(address), "it can now be used as a transfer source");
  });

  it("two concurrent requests with the same key send one deploy and agree", async () => {
    h = new Harness();
    h.chain.delayMs = 15;
    const body = { ...h.newPasskey(), idempotencyKey: "deploy-1" };
    const [a, b] = await Promise.all([h.post("/v1/accounts/deploy", body), h.post("/v1/accounts/deploy", body)]);
    assert.equal(a.status, 200);
    assert.deepEqual(b.body, a.body);
    assert.equal(h.chain.count("deployAccount"), 1);
  });

  it("two concurrent requests with different keys for one passkey send one deploy", async () => {
    h = new Harness();
    h.chain.delayMs = 15;
    const passkey = h.newPasskey();
    const [a, b] = await Promise.all([
      h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-1" }),
      h.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: "deploy-2" }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(b.body, a.body);
    assert.equal(h.chain.count("deployAccount"), 1);
  });

  it("a failed deploy stores nothing, so the same key can be retried", async () => {
    h = new Harness();
    const body = { ...h.newPasskey(), idempotencyKey: "deploy-1" };
    h.chain.deployError = new ApiError("transaction_failed", "the deploy transaction failed on chain", { cause: "txFailed [invokeHostFunction: invokeHostFunctionTrapped]" });
    const failed = await h.post("/v1/accounts/deploy", body);
    assert.equal(failed.status, 422);
    assert.equal(failed.body.error.code, "transaction_failed");
    assert.match(failed.body.error.cause, /Trapped/);
    assert.equal(h.store.getDeployRequest("deploy-1"), undefined);

    h.chain.deployError = undefined;
    const retry = await h.post("/v1/accounts/deploy", body);
    assert.equal(retry.status, 200);
    assert.equal(h.chain.count("deployAccount"), 2);
  });

  it("accepts the largest key the account allows and rejects one byte more", async () => {
    h = new Harness();
    const passkey = h.newPasskey();
    const max = { credentialId: "a2".repeat(191), publicKey: passkey.publicKey, idempotencyKey: "deploy-max" }; // 65 + 191 = 256
    assert.equal((await h.post("/v1/accounts/deploy", max)).status, 200);
    const over = { ...max, credentialId: "a2".repeat(192), idempotencyKey: "deploy-over" };
    assert.equal((await h.post("/v1/accounts/deploy", over)).status, 400);
  });

  it("requires an idempotency key", async () => {
    h = new Harness();
    const r = await h.post("/v1/accounts/deploy", h.newPasskey());
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /idempotencyKey/);
  });
});
