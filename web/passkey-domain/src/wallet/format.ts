import { formatDollars } from "../../../../shared/core/src/index.ts";
import type { BalanceView } from "./balance.ts";

/** As the Mac shows money: always two places ("$20.00", "$12.50", "$0.00"); a sub-cent remainder shows as many as it needs. */
export function dollars(base: bigint): string {
  const text = formatDollars(base);
  return text.includes(".") ? text : `${text}.00`;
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
