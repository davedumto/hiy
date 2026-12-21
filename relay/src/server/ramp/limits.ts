/**
 * The mainnet limits while the app is internal (D-123, N6): a cap on each order and on what a wallet starts in a day. A day is the
 * last 24 hours, not a calendar day, so there is no midnight at which the cap resets. No caps (testnet) means `unlimited`.
 */
export class RampLimitError extends Error {
  constructor(readonly limit: "per_order" | "per_day", message: string) {
    super(message);
    this.name = "RampLimitError";
  }
}

export interface RampLimits {
  readonly perOrderMax: bigint | null;
  readonly perDayMax: bigint | null;
}

export const unlimited: RampLimits = { perOrderMax: null, perDayMax: null };

/** Throws `RampLimitError` when `amount`, with what the wallet has already started today, goes over a cap. */
export function checkLimits(limits: RampLimits, amount: bigint, startedToday: bigint): void {
  if (amount <= 0n) throw new RampLimitError("per_order", "the amount must be more than zero");
  if (limits.perOrderMax !== null && amount > limits.perOrderMax) throw new RampLimitError("per_order", "that is over the limit for one order");
  if (limits.perDayMax !== null && startedToday + amount > limits.perDayMax) throw new RampLimitError("per_day", "that is over the limit for one day");
}
