import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Store } from "../store.js";

const order = (id: string, over: Record<string, unknown> = {}) => ({ id, direction: "offramp" as const, provider: "mock", account: "C1", amountUnits: 12_345_678n, providerKey: `pk-${id}`, clientKey: `ck-${id}`, customerRef: id, ...over });

describe("the ramp store", () => {
  it("round-trips an order with an exact amount, and finds it by id, client key and partner order", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("o1", { amountUnits: 9_223_372_036_854_775_807n }), 100);
    r.update("o1", { providerOrderId: "p1", depositAddress: "GDEP", amountNgn: "1655.00", expiresAt: 700 }, 101);
    const got = r.get("o1")!;
    assert.equal(got.amountUnits, 9_223_372_036_854_775_807n);
    assert.equal(got.state, "awaiting");
    assert.equal(got.updatedAt, 101);
    assert.equal(r.byClientKey("C1", "ck-o1")!.id, "o1");
    assert.equal(r.byProviderOrder("mock", "p1")!.id, "o1");
    assert.equal(r.byClientKey("C2", "ck-o1"), undefined, "a client key belongs to one wallet");
  });

  it("refuses a second order with the same client key for a wallet, or the same partner key", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("o1"), 1);
    assert.throws(() => r.insert(order("o2", { clientKey: "ck-o1", providerKey: "other" }), 1));
    assert.throws(() => r.insert(order("o3", { providerKey: "pk-o1" }), 1));
  });

  it("only known columns can be updated", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("o1"), 1);
    assert.throws(() => r.update("o1", { account: "C9" } as never, 2), /unknown ramp order column/);
  });

  it("a claim goes to one caller only, from the state it names", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("o1"), 1);
    assert.equal(r.claim("o1", "forward_state", null, "sending", 2), true);
    assert.equal(r.claim("o1", "forward_state", null, "sending", 3), false);
    assert.equal(r.claim("o1", "forward_state", "received", "sending", 3), false);
    assert.equal(r.claim("o1", "forward_state", "sending", "sent", 4), true);
    assert.equal(r.get("o1")!.forwardState, "sent");
  });

  it("an order that never reached the partner can be removed; one that did, or has hops, cannot", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("a"), 1);
    r.insert(order("b"), 1);
    r.insert(order("c"), 1);
    r.update("b", { providerOrderId: "pb" }, 2);
    r.addHop("c", "something", 3);
    for (const id of ["a", "b", "c"]) r.deleteUnstarted(id);
    assert.equal(r.get("a"), undefined);
    assert.ok(r.get("b") !== undefined && r.get("c") !== undefined);
  });

  it("hops keep their order, hash and exact amount", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("o1"), 1);
    r.addHop("o1", "first", 2, { txHash: "abc", amountUnits: 5n });
    r.addHop("o1", "second", 3, { detail: "d" });
    assert.deepEqual(r.hops("o1").map((h) => [h.hop, h.txHash, h.amountUnits, h.detail]), [["first", "abc", 5n, null], ["second", null, null, "d"]]);
  });

  it("totals what a wallet started in a window, without expired orders", () => {
    const r = new Store(":memory:").ramp();
    r.insert(order("old"), 100);
    r.insert(order("new1", { amountUnits: 3n }), 1_000);
    r.insert(order("new2", { amountUnits: 4n }), 1_001);
    r.insert(order("gone", { amountUnits: 100n }), 1_002);
    r.update("gone", { state: "expired" }, 1_003);
    r.insert(order("other", { account: "C2", amountUnits: 50n }), 1_004);
    assert.equal(r.startedSince("C1", 500), 7n);
    assert.equal(r.startedSince("C1", 0), 12_345_685n);
  });

  it("remembers when the inbox first held money, and forgets it", () => {
    const r = new Store(":memory:").ramp();
    assert.equal(r.nonzeroSince(), null);
    r.setNonzeroSince(500);
    assert.equal(r.nonzeroSince(), 500);
    r.setNonzeroSince(null);
    assert.equal(r.nonzeroSince(), null);
  });
});
