import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isFinal, mapStatus, needsPolling, needsRefundForward, refundForwarded, transition } from "./states.js";

describe("Linq's statuses map onto our states", () => {
  it("off-ramp: every status in the reference", () => {
    assert.equal(mapStatus("offramp", "initiated"), "awaiting");
    assert.equal(mapStatus("offramp", "processing: wallet worker on it.."), "processing");
    assert.equal(mapStatus("offramp", "processing: in bank queue"), "processing");
    assert.equal(mapStatus("offramp", "disbursed"), "paid_out");
    assert.equal(mapStatus("offramp", "Settled in treasury"), "settled");
    assert.equal(mapStatus("offramp", "timeout: no deposit received"), "expired");
    assert.equal(mapStatus("offramp", "failed"), "failed");
  });

  it("on-ramp: every status in the reference", () => {
    const expected: Record<string, string> = {
      "initiated": "awaiting", "awaiting payment": "awaiting", "fiat received": "processing", "processing: in crypto queue": "processing",
      "processing: sending crypto": "processing", "crypto confirmed": "processing", "completed": "completed", "failed": "failed", "expired": "expired",
      "processing: in fiat refund queue": "refunding", "processing: fiat refund in progress": "refunding", "fiat refunded": "refunded",
    };
    for (const [raw, state] of Object.entries(expected)) assert.equal(mapStatus("onramp", raw), state, raw);
  });

  it("ignores case and spaces, and never guesses a status it does not know", () => {
    assert.equal(mapStatus("offramp", "  DISBURSED "), "paid_out");
    for (const raw of ["", "success", "complete", "delivered", "paid", "disbursed!", "settled"]) assert.equal(mapStatus("offramp", raw), null, raw);
    assert.equal(mapStatus("onramp", "complete"), null, "the reference says to poll for the literal 'completed'");
    assert.equal(mapStatus("onramp", "Settled in treasury"), null, "an off-ramp status is not an on-ramp one");
  });
});

describe("order transitions", () => {
  it("moves forward through an off-ramp, to the end", () => {
    assert.deepEqual(transition("offramp", "awaiting", "processing: in bank queue"), { kind: "moved", from: "awaiting", to: "processing" });
    assert.deepEqual(transition("offramp", "processing", "disbursed"), { kind: "moved", from: "processing", to: "paid_out" });
    assert.deepEqual(transition("offramp", "paid_out", "Settled in treasury"), { kind: "moved", from: "paid_out", to: "settled" });
  });

  it("can jump ahead: a webhook may be the first thing seen", () => {
    assert.equal(transition("offramp", "awaiting", "disbursed").kind, "moved");
  });

  it("a repeat of the same status changes nothing", () => {
    assert.deepEqual(transition("offramp", "processing", "processing: wallet worker on it.."), { kind: "same", state: "processing" });
  });

  it("a late poll cannot undo a webhook", () => {
    assert.deepEqual(transition("offramp", "paid_out", "processing: in bank queue"), { kind: "stale", state: "paid_out", saw: "processing" });
    assert.deepEqual(transition("offramp", "settled", "initiated"), { kind: "stale", state: "settled", saw: "awaiting" });
  });

  it("a timeout moves an order that is waiting, and an expired order stays expired", () => {
    assert.deepEqual(transition("offramp", "awaiting", "timeout: no deposit received"), { kind: "moved", from: "awaiting", to: "expired" });
    assert.equal(transition("offramp", "expired", "disbursed").kind, "stale");
  });

  it("a failure moves any order that is not final", () => {
    assert.equal(transition("offramp", "processing", "failed").kind, "moved");
    assert.equal(transition("offramp", "awaiting", "failed").kind, "moved");
    assert.equal(transition("offramp", "settled", "failed").kind, "stale", "a finished order is not failed by a late text");
  });

  it("an unknown status leaves the order where it is and says so", () => {
    assert.deepEqual(transition("offramp", "processing", "reversed"), { kind: "unknown", state: "processing", raw: "reversed" });
  });

  it("a failed on-ramp goes on to its refund; a failed order does not go back to work", () => {
    assert.equal(transition("onramp", "failed", "processing: in fiat refund queue").kind, "moved");
    assert.equal(transition("onramp", "refunding", "fiat refunded").kind, "moved");
    assert.equal(transition("onramp", "failed", "processing: sending crypto").kind, "stale");
  });

  it("finality, polling, and the refund forward of a failed off-ramp", () => {
    for (const s of ["settled", "completed", "expired", "refunded"] as const) assert.equal(isFinal(s), true, s);
    for (const s of ["awaiting", "processing", "paid_out", "failed", "refunding"] as const) assert.equal(isFinal(s), false, s);
    assert.equal(needsRefundForward("offramp", "failed"), true);
    assert.equal(needsRefundForward("onramp", "failed"), false);
    assert.equal(needsPolling("offramp", "failed"), false, "Linq has nothing more to say; the inbox has a refund to forward");
    assert.equal(needsPolling("onramp", "failed"), true, "wait for the naira refund");
    assert.equal(needsPolling("offramp", "awaiting"), true);
    assert.equal(needsPolling("offramp", "settled"), false);
    assert.equal(refundForwarded("offramp", "failed"), "refunded");
    assert.throws(() => refundForwarded("offramp", "settled"));
    assert.throws(() => refundForwarded("onramp", "failed"));
  });
});
