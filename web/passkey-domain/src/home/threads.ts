/**
 * Faces and threads (the Mac's ConversationRow and thread): everything between me and one other wallet, oldest first, and the
 * list of those people newest first. Pure: the same hiys and asks always give the same lists.
 * The relay keeps hiy times in milliseconds and ask times in seconds; everything here is milliseconds.
 */
import type { Ask, Bill, DirectHiy, Hiyve } from "../wallet/social.ts";

export type HiyItem = { kind: "hiy"; id: string; atMs: number; mine: boolean; hiy: DirectHiy };
export type AskItem = { kind: "ask"; id: string; atMs: number; mine: boolean; ask: Ask };
export type ThreadItem = HiyItem | AskItem;

export interface Face {
  /** The other wallet. */
  address: string;
  items: ThreadItem[];
  lastAtMs: number;
}

const ms = (seconds: number): number => seconds * 1000;

export function buildFaces(me: string, hiys: readonly DirectHiy[], asks: readonly Ask[]): Face[] {
  const byAddress = new Map<string, ThreadItem[]>();
  const add = (other: string, item: ThreadItem): void => {
    const list = byAddress.get(other);
    if (list === undefined) byAddress.set(other, [item]);
    else list.push(item);
  };
  const seen = new Set<string>();
  for (const hiy of hiys) {
    if (seen.has(hiy.preparedId)) continue;
    seen.add(hiy.preparedId);
    const mine = hiy.from === me;
    add(mine ? hiy.to : hiy.from, { kind: "hiy", id: hiy.preparedId, atMs: hiy.createdAt, mine, hiy });
  }
  const seenAsks = new Set<string>();
  for (const ask of asks) {
    if (seenAsks.has(ask.id)) continue;
    seenAsks.add(ask.id);
    const mine = ask.asker === me;
    add(mine ? ask.payer : ask.asker, { kind: "ask", id: ask.id, atMs: ms(ask.createdAt), mine, ask });
  }
  const faces: Face[] = [];
  for (const [address, items] of byAddress) {
    items.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
    faces.push({ address, items, lastAtMs: Math.max(...items.map((i) => (i.kind === "ask" ? ms(i.ask.updatedAt) : i.atMs))) });
  }
  return faces.sort((a, b) => b.lastAtMs - a.lastAtMs || a.address.localeCompare(b.address));
}

/** Open asks waiting for me to pay or decline. */
export function asksForMe(me: string, asks: readonly Ask[]): Ask[] {
  return asks.filter((a) => a.payer === me && a.state === "open");
}

/** A hiy the network has not confirmed yet is "sending". */
export function hiyStatus(item: HiyItem): "sending" | "sent" | "received" {
  if (item.hiy.state === "pending") return "sending";
  return item.mine ? "sent" : "received";
}

/** The copy key for an ask's chip, from whose side it is (D-077). */
export function askStatusKey(item: AskItem): string {
  switch (item.ask.state) {
    case "open": return "ask.status.open";
    case "paid": return "ask.status.paid";
    case "declined": return item.mine ? "ask.status.declinedMine" : "ask.status.declinedTheirs";
    case "cancelled": return item.mine ? "ask.status.cancelledMine" : "ask.status.cancelledTheirs";
  }
}

// --- hiyves ---------------------------------------------------------------------------------------------------

export interface BillProgress {
  collected: bigint;
  total: bigint;
  /** Members whose share the relay has seen confirmed on chain. */
  paid: string[];
  /** Everyone who owes a share. */
  owing: string[];
  settled: boolean;
}

/**
 * Progress of one bill. Honey is only for a share with a confirmed on-chain payment (a `paidTxHash`), never for a claim alone,
 * with one exception: the person who made the bill paid all of it up front, so their own share is paid from the start and has no
 * hiy to confirm (the relay marks it paid when the bill is made).
 */
export function billProgress(bill: Bill): BillProgress {
  const confirmed = bill.shares.filter((s) => s.state === "paid" && (s.paidTxHash !== null || s.address === bill.creator));
  return {
    collected: confirmed.reduce((sum, s) => sum + s.amount, 0n),
    total: bill.shares.reduce((sum, s) => sum + s.amount, 0n),
    paid: confirmed.map((s) => s.address),
    owing: bill.shares.map((s) => s.address),
    settled: bill.state === "settled",
  };
}

/** A hiy that paid a share of a bill: which hiyve and what the bill was for. */
export interface BillPayment {
  hiyveName: string;
  title: string;
}

/**
 * The bill a hiy paid, found by its transaction: the relay marks a share paid with the transaction of the hiy that paid it, so the
 * same transaction on a hiy and on a share means "this hiy paid that share". Null for an ordinary hiy.
 */
export function billPaymentOf(txHash: string | null, hiyves: readonly Hiyve[], bills: Readonly<Record<string, readonly Bill[]>>): BillPayment | null {
  if (txHash === null || txHash === "") return null;
  for (const hiyve of hiyves) {
    const bill = (bills[hiyve.id] ?? []).find((b) => b.shares.some((s) => s.paidTxHash === txHash));
    if (bill !== undefined) return { hiyveName: hiyve.name, title: bill.title };
  }
  return null;
}

/** A member's unpaid share of a bill, or null when they owe nothing or have paid. */
export function myShare(bill: Bill, me: string): bigint | null {
  const share = bill.shares.find((s) => s.address === me);
  return share !== undefined && share.state === "unpaid" ? share.amount : null;
}

export function hiyveMembersExcept(hiyve: Hiyve, me: string): string[] {
  return hiyve.members.map((m) => m.address).filter((a) => a !== me);
}

/** The latest bill's progress, for the sidebar line ("Hiyve · $36 of $120"). */
export function hiyvePreview(bills: readonly Bill[]): { settled: bigint; total: bigint } {
  const latest = [...bills].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (latest === undefined) return { settled: 0n, total: 0n };
  const p = billProgress(latest);
  return { settled: p.collected, total: p.total };
}
