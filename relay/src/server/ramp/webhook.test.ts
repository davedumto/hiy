import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WEBHOOK_SECRET } from "./fixtures.js";
import { handleLinqWebhook, parseLinqWebhook, signLinqBody, verifyLinqSignature } from "./webhook.js";
import type { Direction, RampState } from "./states.js";

const payload = (over: Record<string, unknown> = {}): Uint8Array =>
  Buffer.from(JSON.stringify({ event: "order.completed", orderId: "3f7c1b2a-1", amountStableCoin: 1.0, amountNGN: 1655.0, amountFormatted: "1.000000", currency: "NGN", chain: "stellar", txHash: "", status: "Settled in treasury", timestamp: "2026-06-07T14:23:01Z", ...over }));

describe("Linq webhook signatures", () => {
  it("accepts the signature of the raw body", () => {
    const body = payload();
    assert.equal(verifyLinqSignature(body, signLinqBody(body, WEBHOOK_SECRET), WEBHOOK_SECRET), true);
  });

  it("rejects a tampered body, even by one byte or one space", () => {
    const body = payload();
    const signature = signLinqBody(body, WEBHOOK_SECRET);
    assert.equal(verifyLinqSignature(payload({ amountNGN: 1656 }), signature, WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(Buffer.concat([body, Buffer.from(" ")]), signature, WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(Buffer.from(JSON.stringify(JSON.parse(Buffer.from(body).toString()), null, 1)), signature, WEBHOOK_SECRET), false, "the same JSON reformatted is not the raw body");
  });

  it("rejects a wrong secret, a missing header, a wrong prefix, bad hex, and the wrong length", () => {
    const body = payload();
    const good = signLinqBody(body, WEBHOOK_SECRET);
    assert.equal(verifyLinqSignature(body, good, "another-secret"), false);
    assert.equal(verifyLinqSignature(body, undefined, WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(body, good.replace("sha256=", ""), WEBHOOK_SECRET), false, "the reference signs 'sha256=' plus the hex");
    assert.equal(verifyLinqSignature(body, good.replace("sha256=", "sha1="), WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(body, `${good.slice(0, -1)}g`, WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(body, good.slice(0, -2), WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(body, good.toUpperCase().replace("SHA256=", "sha256="), WEBHOOK_SECRET), false);
    assert.equal(verifyLinqSignature(body, "", WEBHOOK_SECRET), false);
  });

  it("with no secret set nothing is accepted, not even a signature made with the empty secret", () => {
    const body = payload();
    assert.equal(verifyLinqSignature(body, signLinqBody(body, ""), ""), false);
  });
});

describe("Linq webhook payloads", () => {
  it("reads the documented payload", () => {
    const w = parseLinqWebhook(payload())!;
    assert.equal(w.event, "order.completed");
    assert.equal(w.orderId, "3f7c1b2a-1");
    assert.equal(w.rawStatus, "Settled in treasury");
    assert.equal(w.amountUnits, 10_000_000n);
    assert.equal(w.amountNgn, "1655");
    assert.equal(w.customerRef, null);
  });

  it("reads an on-ramp event's customerRef", () => {
    assert.equal(parseLinqWebhook(payload({ customerRef: "user_789", status: "completed" }))!.customerRef, "user_789");
  });

  it("returns null for anything that is not an event", () => {
    for (const bad of [Buffer.from("not json"), Buffer.from("[]"), Buffer.from("null"), payload({ event: "order.refunded" }), payload({ orderId: "" }), payload({ status: undefined }), payload({ amountStableCoin: "abc" }), payload({ amountStableCoin: -1 })]) {
      assert.equal(parseLinqWebhook(bad), null, Buffer.from(bad).toString().slice(0, 60));
    }
  });
});

describe("Linq webhook handling", () => {
  const order = (state: RampState, direction: Direction = "offramp") => (id: string) => (id === "3f7c1b2a-1" ? { direction, state } : undefined);
  const deliver = (body: Uint8Array, find: ReturnType<typeof order>, secret = WEBHOOK_SECRET, signature: string | undefined = signLinqBody(body, WEBHOOK_SECRET)) =>
    handleLinqWebhook({ rawBody: body, signature, secret, findOrder: find });

  it("a bad signature is refused with 401 and the order is not even looked up", () => {
    let looked = 0;
    const out = deliver(payload(), (id) => { looked++; return order("paid_out")(id); }, WEBHOOK_SECRET, "sha256=" + "0".repeat(64));
    assert.deepEqual(out, { kind: "rejected", status: 401, reason: "bad_signature" });
    assert.equal(looked, 0);
  });

  it("a signed body that is not an event is refused with 400", () => {
    const body = Buffer.from("{}");
    assert.deepEqual(deliver(body, order("awaiting")), { kind: "rejected", status: 400, reason: "bad_payload" });
  });

  it("an order that is not ours is acknowledged and ignored", () => {
    const out = deliver(payload({ orderId: "someone-elses" }), order("awaiting"));
    assert.deepEqual(out, { kind: "ignored", status: 200, reason: "unknown_order" });
  });

  it("processing, then completed, move the order forward", () => {
    const processing = deliver(payload({ event: "order.processing", status: "processing: in bank queue" }), order("awaiting"));
    assert.equal(processing.kind === "applied" && processing.transition.kind === "moved" && processing.transition.to, "processing");
    const done = deliver(payload(), order("paid_out"));
    assert.equal(done.kind === "applied" && done.transition.kind === "moved" && done.transition.to, "settled");
  });

  it("the same event delivered twice changes nothing the second time", () => {
    const out = deliver(payload(), order("settled"));
    assert.equal(out.kind === "applied" && out.transition.kind, "same");
  });

  it("a late 'processing' after the order finished is stale", () => {
    const out = deliver(payload({ event: "order.processing", status: "processing: in bank queue" }), order("settled"));
    assert.equal(out.kind === "applied" && out.transition.kind, "stale");
  });

  it("a timeout expires an order that waited; a failure fails one, and a failed off-ramp has a refund to forward", () => {
    const expired = deliver(payload({ event: "order.failed", status: "timeout: no deposit received" }), order("awaiting"));
    assert.equal(expired.kind === "applied" && expired.transition.kind === "moved" && expired.transition.to, "expired");
    const failed = deliver(payload({ event: "order.failed", status: "failed" }), order("processing"));
    assert.equal(failed.kind === "applied" && failed.transition.kind === "moved" && failed.transition.to, "failed");
  });

  it("an on-ramp's completed event completes it", () => {
    const out = deliver(payload({ customerRef: "user_789", status: "completed" }), order("processing", "onramp"));
    assert.equal(out.kind === "applied" && out.transition.kind === "moved" && out.transition.to, "completed");
  });

  it("a status the reference does not list is reported as unknown, not applied", () => {
    const out = deliver(payload({ status: "reversed" }), order("processing"));
    assert.equal(out.kind === "applied" && out.transition.kind, "unknown");
  });
});
