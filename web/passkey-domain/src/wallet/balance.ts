/**
 * The balance the app shows. Never `$0.00` for "could not ask": when the relay cannot be reached the last balance read is shown,
 * marked stale with the time it was read (D-110), and when there is none the balance is simply unavailable.
 */
import type { RelayClient } from "./relayClient.ts";

export interface TextStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryTextStore(): TextStore {
  const map = new Map<string, string>();
  return { get: (k) => map.get(k) ?? null, set: (k, v) => void map.set(k, v) };
}

/** `localStorage`, or nothing if the browser will not give it (private modes). */
export function browserTextStore(): TextStore {
  return {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage is full or blocked: the next read just has no stale value */ } },
  };
}

export type BalanceView =
  | { kind: "fresh"; balance: bigint; readAt: number }
  | { kind: "stale"; balance: bigint; readAt: number }
  | { kind: "unavailable" };

const keyFor = (address: string): string => `hiy.balance.${address}`;

/** What was stored, or null if there is nothing usable. Anything malformed counts as nothing. */
export function readCachedBalance(store: TextStore, address: string): { balance: bigint; readAt: number } | null {
  const raw = store.get(keyFor(address));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as { balance?: unknown; readAt?: unknown };
    if (typeof parsed.balance !== "string" || !/^[0-9]{1,30}$/.test(parsed.balance) || typeof parsed.readAt !== "number" || !Number.isFinite(parsed.readAt)) return null;
    return { balance: BigInt(parsed.balance), readAt: parsed.readAt };
  } catch {
    return null;
  }
}

export async function loadBalance(relay: RelayClient, store: TextStore, address: string): Promise<BalanceView> {
  try {
    const reading = await relay.balance(address);
    if (reading.address !== address) throw new Error("the relay answered for another wallet");
    store.set(keyFor(address), JSON.stringify({ balance: reading.balance.toString(), readAt: reading.readAt }));
    return { kind: "fresh", balance: reading.balance, readAt: reading.readAt };
  } catch {
    const cached = readCachedBalance(store, address);
    return cached === null ? { kind: "unavailable" } : { kind: "stale", ...cached };
  }
}
