/**
 * The order state machine (D-124). Linq's status texts (docs: "Order statuses", "Onramp order status values") are mapped onto a few
 * states of ours. The text itself is kept on the order too. A text this file does not know maps to `null`: the order stays where it
 * is and the caller raises it, because guessing what an unknown status means could move money the wrong way.
 */
export type Direction = "offramp" | "onramp";

export const RAMP_STATES = [
  "awaiting", // order made: waiting for the deposit (off-ramp) or for the naira transfer (on-ramp)
  "processing", // Linq has it: the bank payout or the crypto payout is in progress
  "paid_out", // off-ramp: the naira reached the bank ("disbursed"); Linq still sweeps the deposit
  "settled", // off-ramp: finished ("Settled in treasury")
  "completed", // on-ramp: the USDC reached the inbox ("completed")
  "expired", // no deposit, or no naira, in time
  "failed", // Linq could not pay out. Off-ramp: the deposit is refunded to the inbox, and forwarded from there
  "refunding", // on-ramp: Linq is returning the naira
  "refunded", // the money is back: naira refunded (on-ramp), or the refund was forwarded from the inbox to the wallet (off-ramp)
] as const;
export type RampState = (typeof RAMP_STATES)[number];

/** How far along an order is. A state never moves to a lower rank, so a late poll cannot undo a webhook. */
const RANK: Record<RampState, number> = { awaiting: 0, processing: 1, paid_out: 2, settled: 3, completed: 3, expired: 3, failed: 3, refunding: 4, refunded: 5 };

/** Nothing more will happen to the order: it is finished, expired, or its money is back. A failed order is not final until it is refunded. */
export function isFinal(state: RampState): boolean {
  return state === "settled" || state === "completed" || state === "expired" || state === "refunded";
}

/** The reconcile job asks Linq about the orders that are not final, except a failed off-ramp: Linq has nothing more to say, the inbox has a refund to forward. */
export function needsPolling(direction: Direction, state: RampState): boolean {
  return !isFinal(state) && !needsRefundForward(direction, state);
}

/** A failed off-ramp: Linq sweeps the deposit to our refund address (the inbox), and the inbox must send it back to the wallet. */
export function needsRefundForward(direction: Direction, state: RampState): boolean {
  return direction === "offramp" && state === "failed";
}

const OFFRAMP: ReadonlyArray<[match: (s: string) => boolean, state: RampState]> = [
  [(s) => s === "initiated", "awaiting"],
  [(s) => s.startsWith("processing"), "processing"],
  [(s) => s === "disbursed", "paid_out"],
  [(s) => s === "settled in treasury", "settled"],
  [(s) => s.startsWith("timeout"), "expired"],
  [(s) => s === "failed", "failed"],
];

const ONRAMP: ReadonlyArray<[match: (s: string) => boolean, state: RampState]> = [
  [(s) => s === "initiated" || s === "awaiting payment", "awaiting"],
  [(s) => s === "processing: in fiat refund queue" || s === "processing: fiat refund in progress", "refunding"],
  [(s) => s === "fiat received" || s.startsWith("processing") || s === "crypto confirmed", "processing"],
  [(s) => s === "completed", "completed"],
  [(s) => s === "failed", "failed"],
  [(s) => s === "expired", "expired"],
  [(s) => s === "fiat refunded", "refunded"],
];

/** Our state for one of Linq's status texts, or `null` when the text is not one the reference lists. */
export function mapStatus(direction: Direction, raw: string): RampState | null {
  const text = raw.trim().toLowerCase();
  for (const [match, state] of direction === "offramp" ? OFFRAMP : ONRAMP) if (match(text)) return state;
  return null;
}

export type Transition =
  | { kind: "moved"; from: RampState; to: RampState }
  | { kind: "same"; state: RampState }
  | { kind: "stale"; state: RampState; saw: RampState }
  | { kind: "unknown"; state: RampState; raw: string };

/** Applies what Linq said to an order's state. Forward only; the final states stay put. */
export function transition(direction: Direction, current: RampState, raw: string): Transition {
  const seen = mapStatus(direction, raw);
  if (seen === null) return { kind: "unknown", state: current, raw };
  if (seen === current) return { kind: "same", state: current };
  // A failed order may only go on to its refund; an expired or finished one does not move.
  if (current === "failed") return seen === "refunding" || seen === "refunded" ? { kind: "moved", from: current, to: seen } : { kind: "stale", state: current, saw: seen };
  if (isFinal(current)) return { kind: "stale", state: current, saw: seen };
  if (seen === "failed" || seen === "expired") return { kind: "moved", from: current, to: seen };
  if (RANK[seen] <= RANK[current]) return { kind: "stale", state: current, saw: seen };
  return { kind: "moved", from: current, to: seen };
}

/** The inbox has sent a failed off-ramp's refund back to the wallet. */
export function refundForwarded(direction: Direction, current: RampState): RampState {
  if (!needsRefundForward(direction, current)) throw new Error(`nothing to forward for a ${direction} order that is ${current}`);
  return "refunded";
}
