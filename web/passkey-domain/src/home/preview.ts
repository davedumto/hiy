/** The one plain line under a face's name, and the short time beside it, in the Mac's words (ConversationRow). */
import { t } from "../lib/copy.ts";
import { dollars } from "../wallet/format.ts";
import type { BillPayment, Face, ThreadItem } from "./threads.ts";
import { clock } from "./voice.ts";

/** What an item says in one line, from my side. `name` is the other person. */
export function itemLine(item: ThreadItem, name: string, payment: BillPayment | null = null): string {
  if (item.kind === "ask") {
    return item.mine ? t("ask.preview.mine", { amount: dollars(item.ask.amount) }) : t("ask.preview.theirs", { name, amount: dollars(item.ask.amount) });
  }
  const amount = dollars(item.hiy.amount);
  if (item.hiy.voice !== null) return t("home.list.preview.voice", { duration: clock(item.hiy.voice.durationMs) });
  if (payment !== null) return `${paidForLine(item.mine, name, payment)} ${amount}`;
  return item.mine ? `${t("hiy.card.sentTitle", { name })} ${amount}` : `${t("hiy.card.receivedTitle", { name })} ${amount}`;
}

/** "You hiy'd money for nepa" (the hiyve and what the bill was for), or "mawuli hiy'd you for nepa" on the other side. */
export function paidForLine(mine: boolean, name: string, payment: BillPayment): string {
  return mine ? t("hiyve.card.paidFor", { name: payment.hiyveName, title: payment.title }) : t("hiyve.card.paidForYou", { name, title: payment.title });
}

export function previewText(face: Face, name: string, paymentOf: (txHash: string | null) => BillPayment | null = () => null): string {
  const last = face.items.at(-1);
  if (last === undefined) return t("home.list.preview.empty");
  return itemLine(last, name, last.kind === "hiy" ? paymentOf(last.hiy.txHash) : null);
}

/** The time beside a row: the clock today, "Yesterday", the weekday inside a week, else the date. `timeZone` is for tests. */
export function shortTime(atMs: number, now: number, locale?: string, timeZone?: string): string {
  if (atMs <= 0 || atMs >= Number.MAX_SAFE_INTEGER) return "";
  const zone = timeZone === undefined ? {} : { timeZone };
  const day = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", zone);
  const startOfDay = (ms: number): number => Date.parse(day(ms) + "T00:00:00Z");
  const days = Math.round((startOfDay(now) - startOfDay(atMs)) / 86_400_000);
  if (days <= 0) return new Date(atMs).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false, ...zone });
  if (days === 1) return t("common.yesterday");
  if (days < 7) return new Date(atMs).toLocaleDateString(locale, { weekday: "short", ...zone });
  return new Date(atMs).toLocaleDateString(locale, { month: "short", day: "numeric", ...zone });
}

/** A face's letter for its avatar, from the tag, or "?" while the tag is not known. */
export function initialOf(name: string | null): string {
  return name === null || name === "" ? "?" : name.slice(0, 1).toUpperCase();
}

/** A stable avatar tint for an address (same person, same colour, on every device). */
export function tintIndex(address: string, count: number): number {
  let h = 0;
  for (let i = 0; i < address.length; i++) h = (h * 31 + address.charCodeAt(i)) >>> 0;
  return h % count;
}
