import { formatDollars } from "../../../../shared/core/src/index.ts";
import type { BalanceView } from "./balance.ts";

/** "$12.50"; a real zero is "$0.00", never blank. */
export function dollars(base: bigint): string {
  return base === 0n ? "$0.00" : formatDollars(base);
}

/** When a balance was read: the time today, the date and time on another day. `timeZone` is for tests. */
export function formatReadAt(readAt: number, now: number, locale?: string, timeZone?: string): string {
  const zone = timeZone === undefined ? {} : { timeZone };
  const sameDay = new Date(readAt).toLocaleDateString(locale, zone) === new Date(now).toLocaleDateString(locale, zone);
  return new Date(readAt).toLocaleString(locale, sameDay
    ? { hour: "numeric", minute: "2-digit", ...zone }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...zone });
}

export type BalanceState = BalanceView | { kind: "loading" };
