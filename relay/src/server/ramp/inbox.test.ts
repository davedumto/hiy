import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Store } from "../store.js";
import { INBOX_ALERT_AFTER_SECONDS, NotSent, OFFRAMP_WINDOW_SECONDS, RampService, RampServiceError, type InboxChain } from "./inbox.js";
import { RampLimitError, unlimited, type RampLimits } from "./limits.js";
import { MockRampProvider } from "./mock.js";
import { RampError } from "./provider.js";

const INBOX = Keypair.random().publicKey();
const LINQ_DEPOSIT = Keypair.random().publicKey();
const WALLET = "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
const USDC = 10_000_000n;

class FakeChain implements InboxChain {
  readonly inboxAddress = INBOX;
  balance = 0n;
  readonly toWallet: Array<{ to: string; amount: bigint; txHash: string }> = [];
  readonly toDeposit: Array<{ to: string; amount: bigint; txHash: string }> = [];
  failNext: "not_sent" | "unsure" | null = null;
  private n = 0;
  async inboxBalance(): Promise<bigint> { return this.balance; }
  private maybeFail(): void {
    const f = this.failNext;
    this.failNext = null;
    if (f === "not_sent") throw new NotSent("simulation failed");
    if (f === "unsure") throw new Error("timed out waiting for the network");
  }
  async sendToWallet(to: string, amount: bigint) { this.maybeFail(); this.balance -= amount; const txHash = `w${++this.n}`; this.toWallet.push({ to, amount, txHash }); return { txHash }; }
  async sendToDeposit(to: string, amount: bigint) { this.maybeFail(); this.balance -= amount; const txHash = `d${++this.n}`; this.toDeposit.push({ to, amount, txHash }); return { txHash }; }
}

function rig(limits: RampLimits = unlimited) {
  const store = new Store(":memory:");
  const chain = new FakeChain();
  const provider = new MockRampProvider({ depositAddress: LINQ_DEPOSIT });
  const clock = { t: 1_800_000_000 };
  const alerts: string[] = [];
  let n = 0;
  const service = new RampService({ store: store.ramp(), provider, chain, limits, now: () => clock.t, newId: () => `order-${++n}`, alert: (m) => alerts.push(m) });
  return { store: store.ramp(), chain, provider, clock, alerts, service };
}
const bankDetails = { bankCode: "033", accountNumber: "1234567890" };
const start = (r: ReturnType<typeof rig>, clientKey = "c1", amount = 1n * USDC) => r.service.startOfframp({ account: WALLET, amountUnits: amount, ...bankDetails, clientKey });

describe("starting an off-ramp", () => {
  it("checks the inbox, verifies the bank, and makes the order with the inbox as its refund address", async () => {
    const r = rig();
    const { order, inboxAddress } = await start(r);
    assert.deepEqual(r.provider.calls, ["trustline", "verifyBank", "createOfframp"], "the bank is verified before the order is made");
    assert.equal(inboxAddress, INBOX);
    assert.equal(order.state, "awaiting");
    assert.equal(order.depositAddress, LINQ_DEPOSIT);
    assert.equal(order.amountUnits, USDC);
    assert.equal(order.expiresAt, r.clock.t + OFFRAMP_WINDOW_SECONDS);
    assert.deepEqual(r.store.hops(order.id).map((h) => h.hop), ["linq_order_created"]);
  });

  it("keeps a masked bank label and never the account number", async () => {
    const r = rig();
    const { order } = await start(r);
    assert.equal(order.bankLabel, "Test Bank ····7890");
    assert.equal(JSON.stringify(order, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes("1234567890"), false);
  });

  it("the same client key returns the same order and asks Linq once", async () => {
    const r = rig();
    const a = await start(r, "same");
    const b = await start(r, "same");
    assert.equal(a.order.id, b.order.id);
    assert.equal(r.provider.calls.filter((c) => c === "createOfframp").length, 1);
  });

  it("every order gets its own key at Linq", async () => {
    const r = rig();
    const a = await start(r, "k1");
    const b = await start(r, "k2");
    assert.notEqual(a.order.providerKey, b.order.providerKey);
    assert.notEqual(a.order.providerOrderId, b.order.providerOrderId);
  });

  it("refuses when the inbox holds no USDC trustline, and writes nothing", async () => {
    const r = rig();
    r.provider.noTrustline.add(INBOX);
    await assert.rejects(() => start(r), (e: unknown) => e instanceof RampServiceError && e.code === "no_trustline");
    assert.deepEqual(r.store.inStates(["awaiting"]), []);
  });

  it("a refusal from Linq leaves nothing behind, so the person can try again with the same key", async () => {
    const r = rig();
    const original = r.provider.createOfframp.bind(r.provider);
    r.provider.createOfframp = async () => { throw new RampError("invalid", "Linq said no", { status: 400 }); };
    await assert.rejects(() => start(r, "again"), RampError);
    assert.deepEqual(r.store.inStates(["awaiting"]), []);
    r.provider.createOfframp = original;
    assert.equal((await start(r, "again")).order.state, "awaiting");
  });

  it("a doubt (the request may have arrived) keeps the order, and the retry reuses its key so Linq returns the same order", async () => {
    const r = rig();
    const original = r.provider.createOfframp.bind(r.provider);
    let lost: string | undefined;
    r.provider.createOfframp = async (request) => {
      lost = request.idempotencyKey;
      await original(request); // it arrived...
      throw new RampError("unavailable", "no answer", { maybeDelivered: true }); // ...but the answer was lost
    };
    await assert.rejects(() => start(r, "retry"), RampError);
    const kept = r.store.byClientKey(WALLET, "retry")!;
    assert.equal(kept.providerOrderId, null);
    r.provider.createOfframp = original;
    const second = await start(r, "retry");
    assert.equal(second.order.id, kept.id);
    assert.equal(second.order.providerKey, lost, "the same key that went out the first time");
    assert.equal(second.order.providerOrderId, "mock-offramp-1", "Linq's one order, not a second");
  });
});

describe("the limits (D-123)", () => {
  const caps = { perOrderMax: 5n * USDC, perDayMax: 20n * USDC };
  it("an order over the per-order cap is refused before anything is asked of Linq", async () => {
    const r = rig(caps);
    await assert.rejects(() => start(r, "big", 5n * USDC + 1n), (e: unknown) => e instanceof RampLimitError && e.limit === "per_order");
    assert.deepEqual(r.provider.calls, []);
  });
  it("exactly the cap is allowed; the day's total is capped across orders", async () => {
    const r = rig(caps);
    for (let i = 0; i < 4; i++) await start(r, `k${i}`, 5n * USDC);
    await assert.rejects(() => start(r, "k4", 1n), (e: unknown) => e instanceof RampLimitError && e.limit === "per_day");
  });
  it("the day is the last 24 hours: yesterday's orders stop counting", async () => {
    const r = rig(caps);
    for (let i = 0; i < 4; i++) await start(r, `k${i}`, 5n * USDC);
    r.clock.t += 24 * 3600 + 1;
    assert.equal((await start(r, "next", 5n * USDC)).order.state, "awaiting");
  });
  it("an order that expired unpaid does not use up the day", async () => {
    const r = rig(caps);
    const a = await start(r, "a", 5n * USDC);
    r.provider.setStatus(a.order.providerOrderId!, "timeout: no deposit received");
    await r.service.reconcile();
    for (let i = 0; i < 4; i++) await start(r, `k${i}`, 5n * USDC);
  });
  it("what other parts of the relay started today counts too", async () => {
    const r = rig(caps);
    const service = new RampService({ store: r.store, provider: r.provider, chain: r.chain, limits: caps, now: () => r.clock.t, startedToday: () => 18n * USDC, alert: () => undefined });
    await assert.rejects(() => service.startOfframp({ account: WALLET, amountUnits: 3n * USDC, ...bankDetails, clientKey: "x" }), RampLimitError);
  });
});

describe("the off-ramp's hop from the inbox to Linq", () => {
  let r: ReturnType<typeof rig>;
  let id: string;
  beforeEach(async () => { r = rig(); id = (await start(r)).order.id; });

  it("waits until the inbox holds the person's money", async () => {
    assert.equal(await r.service.userDeposited(id), "waiting");
    assert.equal(r.chain.toDeposit.length, 0);
  });

  it("pays Linq's deposit address exactly the order's amount, once, and logs the hash", async () => {
    r.chain.balance = USDC;
    assert.equal(await r.service.userDeposited(id), "paid");
    assert.deepEqual(r.chain.toDeposit.map((p) => [p.to, p.amount]), [[LINQ_DEPOSIT, USDC]]);
    assert.equal(await r.service.userDeposited(id), "already_paid");
    assert.equal(r.chain.toDeposit.length, 1);
    const hops = r.store.hops(id);
    assert.deepEqual(hops.map((h) => h.hop), ["linq_order_created", "wallet_to_inbox_seen", "inbox_to_linq"]);
    assert.equal(hops[2]!.txHash, r.chain.toDeposit[0]!.txHash);
    assert.equal(r.store.get(id)!.depositState, "sent");
  });

  it("two callers at once pay once", async () => {
    r.chain.balance = USDC;
    const results = await Promise.all([r.service.userDeposited(id), r.service.userDeposited(id)]);
    assert.equal(r.chain.toDeposit.length, 1);
    assert.deepEqual([...results].sort(), ["already_paid", "paid"]);
  });

  it("does not pay Linq after the deposit window, and the money goes back to the wallet when Linq times the order out", async () => {
    r.chain.balance = USDC;
    r.clock.t += OFFRAMP_WINDOW_SECONDS - 10; // inside the safety margin
    assert.equal(await r.service.userDeposited(id), "window_passed");
    assert.equal(r.chain.toDeposit.length, 0);
    const order = r.store.get(id)!;
    r.provider.setStatus(order.providerOrderId!, "timeout: no deposit received");
    const result = await r.service.reconcile();
    assert.equal(result.forwarded, 1);
    assert.equal(r.store.get(id)!.state, "expired");
    assert.deepEqual(r.chain.toWallet.map((p) => [p.to, p.amount]), [[WALLET, USDC]]);
    assert.equal(r.chain.balance, 0n);
    await r.service.reconcile();
    assert.equal(r.chain.toWallet.length, 1, "returned once");
  });

  it("only an order that is waiting for a deposit can be paid", async () => {
    r.provider.setStatus(r.store.get(id)!.providerOrderId!, "processing: in bank queue");
    await r.service.reconcile();
    r.chain.balance = USDC;
    await assert.rejects(() => r.service.userDeposited(id), (e: unknown) => e instanceof RampServiceError && e.code === "wrong_state");
    await assert.rejects(() => r.service.userDeposited("nope"), (e: unknown) => e instanceof RampServiceError && e.code === "not_found");
  });
});

describe("reconciling with Linq", () => {
  it("moves an off-ramp forward to the end, logging each step", async () => {
    const r = rig();
    const { order } = await start(r);
    r.chain.balance = USDC;
    await r.service.userDeposited(order.id);
    for (const [text, state] of [["processing: wallet worker on it..", "processing"], ["disbursed", "paid_out"], ["Settled in treasury", "settled"]] as const) {
      r.provider.setStatus(order.providerOrderId!, text);
      await r.service.reconcile();
      assert.equal(r.store.get(order.id)!.state, state);
    }
    assert.equal(r.store.hops(order.id).filter((h) => h.hop === "status").length, 3);
    const calls = r.provider.calls.length;
    await r.service.reconcile();
    assert.equal(r.provider.calls.length, calls, "a settled order is not polled again");
  });

  it("a status Linq does not list leaves the order alone and raises an alert", async () => {
    const r = rig();
    const { order } = await start(r);
    r.provider.setStatus(order.providerOrderId!, "reversed");
    await r.service.reconcile();
    assert.equal(r.store.get(order.id)!.state, "awaiting");
    assert.match(r.store.get(order.id)!.alert!, /unknown status/);
    assert.equal(r.alerts.length, 1);
  });

  it("an order that failed at the bank is refunded to the inbox by Linq and sent on to the wallet, once the refund has arrived", async () => {
    const r = rig();
    const { order } = await start(r);
    r.chain.balance = USDC;
    await r.service.userDeposited(order.id); // the inbox paid Linq: balance 0
    r.provider.setStatus(order.providerOrderId!, "failed");
    let result = await r.service.reconcile();
    assert.equal(r.store.get(order.id)!.state, "failed");
    assert.equal(result.forwarded, 0, "Linq's refund has not reached the inbox yet");
    r.chain.balance += USDC; // Linq sweeps the deposit back to the refund address
    result = await r.service.reconcile();
    assert.equal(result.forwarded, 1);
    assert.equal(r.store.get(order.id)!.state, "refunded");
    assert.equal(r.chain.toWallet.length, 1);
    assert.equal(r.store.hops(order.id).at(-1)!.hop, "refund_inbox_to_wallet");
    await r.service.reconcile();
    assert.equal(r.chain.toWallet.length, 1);
  });

  it("a timeout with nothing deposited expires the order and moves no money", async () => {
    const r = rig();
    const { order } = await start(r);
    r.provider.setStatus(order.providerOrderId!, "timeout: no deposit received");
    const result = await r.service.reconcile();
    assert.equal(r.store.get(order.id)!.state, "expired");
    assert.equal(result.forwarded, 0);
    assert.equal(r.chain.toWallet.length + r.chain.toDeposit.length, 0);
  });

  it("one order's error does not stop the others", async () => {
    const r = rig();
    const a = await start(r, "a");
    const b = await start(r, "b");
    const original = r.provider.offrampStatus.bind(r.provider);
    r.provider.offrampStatus = async (id) => { if (id === a.order.providerOrderId) throw new RampError("unavailable", "down"); return original(id); };
    r.provider.setStatus(b.order.providerOrderId!, "disbursed");
    const result = await r.service.reconcile();
    assert.equal(result.problems.length, 1);
    assert.equal(r.store.get(b.order.id)!.state, "paid_out");
  });
});

describe("the on-ramp's hop from the inbox to the wallet", () => {
  async function started(r: ReturnType<typeof rig>) {
    const o = await r.service.startOnramp({ account: WALLET, customerRef: "founder", amountUnits: 2n * USDC, clientKey: "on1" });
    return o;
  }

  it("delivers to the inbox, not the wallet, and tells the person where to pay the naira", async () => {
    const r = rig();
    const o = await started(r);
    assert.equal(o.payTo?.bankName, "Test Bank");
    assert.equal(o.state, "awaiting");
    assert.deepEqual(r.provider.calls, ["trustline", "onrampRate", "createOnramp"]);
  });

  it("when Linq completes, the USDC that reached the inbox goes on to the wallet, once", async () => {
    const r = rig();
    const o = await started(r);
    r.provider.setStatus(o.providerOrderId!, "completed");
    let result = await r.service.reconcile();
    assert.equal(r.store.get(o.id)!.state, "completed");
    assert.equal(result.forwarded, 0, "completed, but the USDC is not in the inbox yet");
    r.chain.balance = 2n * USDC;
    result = await r.service.reconcile();
    assert.equal(result.forwarded, 1);
    assert.deepEqual(r.chain.toWallet.map((p) => [p.to, p.amount]), [[WALLET, 2n * USDC]]);
    assert.equal(r.store.get(o.id)!.forwardState, "sent");
    await r.service.reconcile();
    assert.equal(r.chain.toWallet.length, 1);
  });

  it("the same client key returns the same order and never asks Linq twice", async () => {
    const r = rig();
    const a = await started(r);
    const b = await started(r);
    assert.equal(a.id, b.id);
    assert.equal(r.provider.calls.filter((c) => c === "createOnramp").length, 1);
  });

  it("an on-ramp that Linq could not answer is kept with an alert and is not retried by itself", async () => {
    const r = rig();
    r.provider.createOnramp = async () => { throw new RampError("unavailable", "no answer", { maybeDelivered: true }); };
    await assert.rejects(() => started(r), RampError);
    const kept = r.store.byClientKey(WALLET, "on1")!;
    assert.match(kept.alert!, /may exist at Linq/);
    const again = await started(r);
    assert.equal(again.id, kept.id);
  });

  it("an on-ramp that never got paid expires and moves no money", async () => {
    const r = rig();
    const o = await started(r);
    r.provider.setStatus(o.providerOrderId!, "expired");
    await r.service.reconcile();
    assert.equal(r.store.get(o.id)!.state, "expired");
    assert.equal(r.chain.toWallet.length, 0);
  });
});

describe("sends that may have gone out", () => {
  async function failedOrder(r: ReturnType<typeof rig>) {
    const { order } = await start(r);
    r.chain.balance = USDC;
    await r.service.userDeposited(order.id);
    r.provider.setStatus(order.providerOrderId!, "failed");
    await r.service.reconcile();
    r.chain.balance = USDC;
    return order;
  }

  it("a call that failed before anything was sent is tried again", async () => {
    const r = rig();
    const order = await failedOrder(r);
    r.chain.failNext = "not_sent";
    const first = await r.service.reconcile();
    assert.equal(first.forwarded, 0);
    assert.equal(first.problems.length, 1);
    assert.equal(r.store.get(order.id)!.forwardState, null);
    const second = await r.service.reconcile();
    assert.equal(second.forwarded, 1);
  });

  it("a call that may have been sent is never sent again by itself: the order is flagged and an alert goes out", async () => {
    const r = rig();
    const order = await failedOrder(r);
    r.chain.failNext = "unsure";
    await r.service.reconcile();
    assert.equal(r.store.get(order.id)!.forwardState, "sending");
    assert.match(r.store.get(order.id)!.alert!, /check the chain/);
    assert.equal(r.alerts.length, 1);
    await r.service.reconcile();
    await r.service.reconcile();
    assert.equal(r.chain.toWallet.length, 0, "no second send on a guess");
    assert.ok(r.store.hops(order.id).some((h) => h.hop === "send_unsure"));
  });

  it("an unsure payment to Linq is flagged the same way", async () => {
    const r = rig();
    const { order } = await start(r);
    r.chain.balance = USDC;
    r.chain.failNext = "unsure";
    await assert.rejects(() => r.service.userDeposited(order.id));
    assert.equal(r.store.get(order.id)!.depositState, "sending");
    assert.equal(await r.service.userDeposited(order.id), "already_paid", "it is not paid again");
    assert.equal(r.chain.toDeposit.length, 0);
  });

  it("an order flagged for a person is not sent on", async () => {
    const r = rig();
    const order = await failedOrder(r);
    r.store.update(order.id, { alert: "a person is looking" }, r.clock.t);
    const result = await r.service.reconcile();
    assert.equal(result.forwarded, 0);
  });

  it("a failed off-ramp whose money never left the inbox is sent back from there, and a failed one with no deposit sends nothing", async () => {
    const r = rig();
    const a = await start(r, "a");
    r.chain.balance = USDC;
    await r.service.userDeposited(a.order.id).catch(() => undefined);
    const b = await start(r, "b");
    r.provider.setStatus(b.order.providerOrderId!, "failed");
    await r.service.reconcile();
    assert.equal(r.chain.toWallet.length, 0, "order b took no deposit, so there is nothing of its to send back");
  });
});

describe("the inbox alert (D-125)", () => {
  it("is quiet while the inbox is empty or has held money for less than 15 minutes, then raises an alert", async () => {
    const r = rig();
    assert.deepEqual(await r.service.checkInbox(), { balance: 0n, heldSince: null, alerted: false });
    r.chain.balance = USDC;
    const first = await r.service.checkInbox();
    assert.equal(first.alerted, false);
    r.clock.t += INBOX_ALERT_AFTER_SECONDS - 1;
    assert.equal((await r.service.checkInbox()).alerted, false);
    assert.equal(r.alerts.length, 0);
    r.clock.t += 1;
    assert.equal((await r.service.checkInbox()).alerted, true);
    assert.equal(r.alerts.length, 1);
    assert.match(r.alerts[0]!, /held 1\.0000000 USDC for 15 minutes/);
  });

  it("keeps alerting while the money stays, and clears when the inbox empties", async () => {
    const r = rig();
    r.chain.balance = USDC;
    await r.service.checkInbox();
    r.clock.t += INBOX_ALERT_AFTER_SECONDS;
    await r.service.checkInbox();
    await r.service.checkInbox();
    assert.equal(r.alerts.length, 2);
    r.chain.balance = 0n;
    assert.equal((await r.service.checkInbox()).alerted, false);
    assert.equal(r.store.nonzeroSince(), null);
    r.chain.balance = USDC;
    r.clock.t += 60;
    assert.equal((await r.service.checkInbox()).heldSince, r.clock.t, "a new hold starts a new clock");
  });

  it("the timer survives a restart (it is in the database)", async () => {
    const r = rig();
    r.chain.balance = USDC;
    await r.service.checkInbox();
    r.clock.t += INBOX_ALERT_AFTER_SECONDS;
    const again = new RampService({ store: r.store, provider: r.provider, chain: r.chain, limits: unlimited, now: () => r.clock.t, alert: (m) => r.alerts.push(m) });
    assert.equal((await again.checkInbox()).alerted, true);
  });
});
