/**
 * Linq webhooks (D-124, K4). The signature is `X-Linq-Signature: sha256=<hex>`, an HMAC-SHA256 of the RAW body with the webhook secret
 * (not the API key). Linq sends each event once, so nothing here is relied on alone: the reconcile job polls the status endpoints too.
 * This file is pure: the route gives it the raw bytes and the order's current state, and it says what to do.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { AmountError, plainDecimal, unitsFrom } from "./amounts.js";
import { transition, type Direction, type RampState, type Transition } from "./states.js";

/** `sha256=` and the hex of the HMAC of the raw body. */
export function signLinqBody(rawBody: Uint8Array, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

/** True only for a header that is exactly the signature of these bytes under this secret. Constant time. */
export function verifyLinqSignature(rawBody: Uint8Array, header: string | undefined, secret: string): boolean {
  if (secret === "" || header === undefined || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const expected = Buffer.from(signLinqBody(rawBody, secret));
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The events the reference lists (offramp: processing, completed, failed; onramp: completed, failed). */
export const LINQ_EVENTS = ["order.processing", "order.completed", "order.failed"] as const;
export type LinqEvent = (typeof LINQ_EVENTS)[number];

export interface LinqWebhook {
  readonly event: LinqEvent;
  readonly orderId: string;
  /** Linq's status text, as sent. */
  readonly rawStatus: string;
  /** What arrived or was paid out, when the event says. */
  readonly amountUnits: bigint | null;
  readonly amountNgn: string | null;
  readonly customerRef: string | null;
  /** Best effort and may be empty; not trusted for anything. */
  readonly txHash: string;
}

/** Reads the payload of an event. Returns null for anything that is not a well-formed Linq event (the caller answers 400). */
export function parseLinqWebhook(rawBody: Uint8Array): LinqWebhook | null {
  let payload: unknown;
  try { payload = JSON.parse(Buffer.from(rawBody).toString("utf8")); } catch { return null; }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const o = payload as Record<string, unknown>;
  const event = o["event"];
  if (typeof event !== "string" || !(LINQ_EVENTS as readonly string[]).includes(event)) return null;
  if (typeof o["orderId"] !== "string" || o["orderId"] === "" || typeof o["status"] !== "string" || o["status"] === "") return null;
  try {
    return {
      event: event as LinqEvent, orderId: o["orderId"], rawStatus: o["status"],
      amountUnits: o["amountStableCoin"] === undefined ? null : unitsFrom(o["amountStableCoin"], "amount"),
      amountNgn: o["amountNGN"] === undefined ? null : plainDecimal(o["amountNGN"], "naira amount"),
      customerRef: typeof o["customerRef"] === "string" ? o["customerRef"] : null,
      txHash: typeof o["txHash"] === "string" ? o["txHash"] : "",
    };
  } catch (e) {
    if (e instanceof AmountError || e instanceof RangeError || e instanceof SyntaxError) return null;
    throw e;
  }
}

export type WebhookOutcome =
  | { kind: "rejected"; status: 401 | 400; reason: "bad_signature" | "bad_payload" }
  | { kind: "ignored"; status: 200; reason: "unknown_order" }
  | { kind: "applied"; status: 200; webhook: LinqWebhook; direction: Direction; transition: Transition };

/**
 * Decides what a delivery means. A bad signature or body is refused (401, 400) and changes nothing. An order that is not ours is
 * acknowledged (200, so Linq does not treat it as failed) and ignored. Otherwise the state moves forward or stays; a repeat is "same".
 */
export function handleLinqWebhook(input: {
  rawBody: Uint8Array;
  signature: string | undefined;
  secret: string;
  findOrder: (orderId: string) => { direction: Direction; state: RampState } | undefined;
}): WebhookOutcome {
  if (!verifyLinqSignature(input.rawBody, input.signature, input.secret)) return { kind: "rejected", status: 401, reason: "bad_signature" };
  const webhook = parseLinqWebhook(input.rawBody);
  if (webhook === null) return { kind: "rejected", status: 400, reason: "bad_payload" };
  const order = input.findOrder(webhook.orderId);
  if (order === undefined) return { kind: "ignored", status: 200, reason: "unknown_order" };
  return { kind: "applied", status: 200, webhook, direction: order.direction, transition: transition(order.direction, order.state, webhook.rawStatus) };
}
