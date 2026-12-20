import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "./errors.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h?.close(); });

describe("GET /v1/accounts/:address/balance", () => {
  it("answers base units as text, the address and the time it was read, and nothing else", async () => {
    h = new Harness();
    const address = await h.deployAccount(h.newPasskey());
    h.chain.balances.set(address, 12_3456789n);
    const r = await h.get(`/v1/accounts/${address}/balance`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { address, balance: "123456789", readAt: h.clock.now });
  });

  it("a wallet with nothing is 0, not an error", async () => {
    h = new Harness();
    const address = await h.deployAccount(h.newPasskey());
    assert.equal((await h.get(`/v1/accounts/${address}/balance`)).body.balance, "0");
  });

  it("amounts past 2^53 stay exact", async () => {
    h = new Harness();
    const address = await h.deployAccount(h.newPasskey());
    h.chain.balances.set(address, 90_071_992_547_409_930_001n);
    assert.equal((await h.get(`/v1/accounts/${address}/balance`)).body.balance, "90071992547409930001");
  });

  it("is remembered for 5 seconds, then read again", async () => {
    h = new Harness();
    const address = await h.deployAccount(h.newPasskey());
    h.chain.balances.set(address, 1n);
    await h.get(`/v1/accounts/${address}/balance`);
    h.chain.balances.set(address, 2n);
    assert.equal((await h.get(`/v1/accounts/${address}/balance`)).body.balance, "1");
    h.clock.now += 5_001;
    const again = await h.get(`/v1/accounts/${address}/balance`);
    assert.equal(again.body.balance, "2");
    assert.equal(again.body.readAt, h.clock.now);
  });

  for (const bad of ["GABC", "nonsense", "C" + "A".repeat(55), "%20"]) {
    it(`refuses ${JSON.stringify(bad)} as an address`, async () => {
      h = new Harness();
      const r = await h.get(`/v1/accounts/${bad}/balance`);
      assert.equal(r.status, 400);
    });
  }

  it("a chain that cannot be read is a network_error (502/503 family), not a zero", async () => {
    h = new Harness();
    const address = await h.deployAccount(h.newPasskey());
    h.chain.balanceOf = async () => { throw new ApiError("network_error", "the network did not answer"); };
    const r = await h.get(`/v1/accounts/${address}/balance`);
    assert.equal(r.body.error.code, "network_error");
    assert.notEqual(r.status, 200);
  });

  it("the credential lookup route still wins over this one", async () => {
    h = new Harness();
    const r = await h.get(`/v1/accounts/by-credential/${"ab".repeat(16)}`);
    assert.equal(r.body.error.code, "not_found");
  });
});
