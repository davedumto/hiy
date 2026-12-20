import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import { ConfigError, loadConfig } from "./config.js";
import { contractAddress } from "./testSupport/fakeChain.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const ask = (account: string, extra = {}) => h.post("/v1/faucet", { account }, extra);

describe("POST /v1/faucet", () => {
  it("sends 20 test USDC to a new wallet and answers with the amount and the transaction", async () => {
    h = new Harness();
    const to = contractAddress("new-wallet");
    const r = await ask(to);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amount, "200000000", "20 USDC in base units (7 decimals)");
    assert.match(r.body.txHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(h.chain.faucetSends, [{ to, amount: 200_000_000n }]);
    assert.equal(h.store.getFaucetGrant(to)?.txHash, r.body.txHash);
  });

  it("gives each wallet its test money once", async () => {
    h = new Harness();
    const to = contractAddress("once");
    assert.equal((await ask(to)).status, 200);
    const again = await ask(to);
    assert.equal(again.status, 409);
    assert.equal(h.chain.faucetSends.length, 1);
  });

  it("limits how many wallets one client can fund in a day", async () => {
    h = new Harness({ env: { FAUCET_PER_IP_PER_DAY: "2" } });
    assert.equal((await ask(contractAddress("a1"))).status, 200);
    assert.equal((await ask(contractAddress("a2"))).status, 200);
    const third = await ask(contractAddress("a3"));
    assert.equal(third.status, 429);
    assert.ok(third.headers["retry-after"]);
    assert.equal((await ask(contractAddress("a3"), { remoteAddress: "10.0.0.5" })).status, 200, "another client is not limited");
    h.clock.now += 25 * 3600 * 1000;
    assert.equal((await ask(contractAddress("a4"))).status, 200, "the next day it is allowed again");
  });

  it("stops at the daily cap for everyone", async () => {
    h = new Harness({ env: { FAUCET_DAILY_CAP: "2" } });
    assert.equal((await ask(contractAddress("c1"), { remoteAddress: "10.0.0.1" })).status, 200);
    assert.equal((await ask(contractAddress("c2"), { remoteAddress: "10.0.0.2" })).status, 200);
    const r = await ask(contractAddress("c3"), { remoteAddress: "10.0.0.3" });
    assert.equal(r.status, 503);
    assert.match(r.body.error.message, /tomorrow/);
  });

  it("does not exist unless the relay is told it runs on the testnet, whatever NODE_ENV says", async () => {
    for (const env of [{ FAUCET_ENABLED: "false" }, { HIY_NETWORK: undefined }, { NODE_ENV: "production", HIY_NETWORK: undefined }]) {
      h = new Harness({ env });
      const r = await ask(contractAddress("off"));
      assert.equal(r.status, 404, JSON.stringify(env));
      assert.equal(r.body.error.code, "not_found");
      assert.equal(h.chain.faucetSends.length, 0);
      await h.close();
    }
    h = new Harness();
  });

  it("is on with HIY_NETWORK=testnet in production too, and off without it", () => {
    assert.equal(loadConfig({ NODE_ENV: "production", HIY_NETWORK: "testnet" }).faucet.enabled, true);
    assert.equal(loadConfig({ NODE_ENV: "development", HIY_NETWORK: "testnet" }).faucet.enabled, true);
    assert.equal(loadConfig({ NODE_ENV: "development" }).faucet.enabled, false, "no development flag turns it on");
    assert.equal(loadConfig({ NODE_ENV: "production" }).faucet.enabled, false);
    assert.equal(loadConfig({ NODE_ENV: "production", HIY_NETWORK: "testnet", FAUCET_ENABLED: "false" }).faucet.enabled, false);
    assert.throws(() => loadConfig({ NODE_ENV: "production", FAUCET_ENABLED: "true" }), ConfigError);
    assert.throws(() => loadConfig({ HIY_NETWORK: "mainnet" }), ConfigError);
  });

  it("refuses an address that is not a contract wallet and a malformed body", async () => {
    h = new Harness();
    assert.equal((await ask("nope")).status, 400);
    assert.equal((await ask("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7")).status, 400, "a G account is not a wallet");
    assert.equal((await h.post("/v1/faucet", { account: contractAddress("x"), more: 1 })).status, 400);
    assert.equal((await h.post("/v1/faucet", {})).status, 400);
  });

  it("lets a wallet ask again when the send failed, because no money moved", async () => {
    h = new Harness();
    const to = contractAddress("retry");
    h.chain.faucetError = new ApiError("network_error", "down");
    assert.equal((await ask(to)).status, 502);
    assert.equal(h.store.getFaucetGrant(to), undefined, "the grant was given back");
    h.chain.faucetError = undefined;
    assert.equal((await ask(to)).status, 200);
  });

  it("does not let a wallet ask again when the transaction may still land", async () => {
    h = new Harness();
    const to = contractAddress("pending");
    h.chain.sendOutcome = { status: "pending" };
    assert.equal((await ask(to)).status, 502);
    assert.ok(h.store.getFaucetGrant(to)?.txHash, "the transaction is remembered");
    h.chain.sendOutcome = { status: "success" };
    assert.equal((await ask(to)).status, 409, "no second grant while the first may still arrive");
  });

  it("does not keep a grant for a transaction that failed on chain", async () => {
    h = new Harness();
    const to = contractAddress("failed");
    h.chain.sendOutcome = { status: "failed", cause: "boom" };
    assert.equal((await ask(to)).status, 422);
    assert.equal(h.store.getFaucetGrant(to), undefined);
  });

  it("pays once when two requests for the same wallet arrive together", async () => {
    h = new Harness();
    h.chain.delayMs = 20;
    const to = contractAddress("race");
    const both = await Promise.all([ask(to, { remoteAddress: "10.0.0.1" }), ask(to, { remoteAddress: "10.0.0.2" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(h.chain.faucetSends.length, 1);
  });
});
