/**
 * Sample people and hiys for the design page (`/design`), the way the Mac's design screens show sample data. Nothing here
 * is a real account; the addresses are made-up strings of the right shape and are never sent anywhere.
 */
import type { HomeState, SheetState } from "./controller.ts";
import type { Ask, Bill, DirectHiy, Hiyve } from "../wallet/social.ts";

export const SAMPLE_NOW = Date.UTC(2026, 11, 20, 18, 20);
const id = (c: string): string => "C" + c.repeat(55);
export const ME = id("M");
export const TOBI = id("T");
export const KEMI = id("K");
export const AMA = id("A");
export const FLAT = id("F");
const hex = (c: string): string => c.repeat(16);

const hiy = (n: string, over: Partial<DirectHiy>): DirectHiy => ({
  preparedId: "sample-" + n, from: ME, to: TOBI, amount: 12_0000000n, reason: "", state: "success", txHash: "ab".repeat(32), createdAt: SAMPLE_NOW - 3_600_000, askId: null, voice: null, ...over,
});
const ask = (n: string, over: Partial<Ask>): Ask => ({
  id: hex(n), asker: ME, payer: TOBI, amount: 5_0000000n, reason: "Coffee", state: "paid", createdAt: Math.floor(SAMPLE_NOW / 1000) - 7200, updatedAt: Math.floor(SAMPLE_NOW / 1000) - 7000, paidTxHash: "cd".repeat(32), ...over,
});

export const SAMPLE_HIYS: DirectHiy[] = [
  hiy("1", { to: KEMI, from: ME, amount: 450_0000000n, reason: "Rent", createdAt: SAMPLE_NOW - 2 * 3_600_000 }),
  hiy("2", { from: TOBI, to: ME, amount: 12_5000000n, reason: "Thanks for the ride home", createdAt: SAMPLE_NOW - 26 * 3_600_000 }),
  hiy("3", { from: TOBI, to: ME, amount: 3_0000000n, createdAt: SAMPLE_NOW - 25 * 3_600_000, voice: { id: hex("v"), durationMs: 12_000 } }),
  hiy("4", { to: AMA, amount: 20_0000000n, reason: "Sunday", createdAt: SAMPLE_NOW - 6 * 86_400_000 }),
];
export const SAMPLE_ASKS: Ask[] = [
  ask("a", {}),
  ask("b", { id: hex("b"), amount: 12_5000000n, reason: "Taxi share", state: "paid" }),
  ask("c", { id: hex("c"), asker: TOBI, payer: ME, amount: 48_0000000n, reason: "Dinner", state: "open", paidTxHash: null, createdAt: Math.floor(SAMPLE_NOW / 1000) - 600, updatedAt: Math.floor(SAMPLE_NOW / 1000) - 600 }),
];

export const SAMPLE_HIYVES: Hiyve[] = [
  { id: hex("1"), name: "Flat 4B", creator: ME, createdAt: Math.floor(SAMPLE_NOW / 1000) - 3 * 86_400, members: [ME, TOBI, KEMI, AMA, FLAT].map((address) => ({ address, joinedAt: 1 })) },
];
export const SAMPLE_BILLS: Bill[] = [
  {
    id: hex("2"), hiyveId: hex("1"), creator: ME, title: "Internet", total: 60_0000000n, state: "open", createdAt: Math.floor(SAMPLE_NOW / 1000) - 86_400, settledAt: null,
    shares: [
      { address: ME, amount: 15_0000000n, state: "paid", paidTxHash: "ee".repeat(32) }, { address: TOBI, amount: 15_0000000n, state: "paid", paidTxHash: "ff".repeat(32) },
      { address: KEMI, amount: 15_0000000n, state: "unpaid", paidTxHash: null }, { address: AMA, amount: 15_0000000n, state: "unpaid", paidTxHash: null },
    ],
  },
];

export function sampleState(over: Partial<HomeState> = {}): HomeState {
  return {
    me: { address: ME, tag: "kemi" }, balance: { kind: "fresh", balance: 112_0000000n, readAt: SAMPLE_NOW }, hiys: SAMPLE_HIYS, asks: SAMPLE_ASKS,
    tags: { [ME]: "kemi", [TOBI]: "tobi", [KEMI]: "kemi", [AMA]: "ama", [FLAT]: "flat4b" }, extra: [], hiyves: SAMPLE_HIYVES, bills: { [hex("1")]: SAMPLE_BILLS },
    newHiyve: null, billSheet: null, picker: null, notMember: false, panel: null, faucet: { kind: "idle" }, pictures: {}, picture: { kind: "idle" }, sessionOpen: true, online: true, loaded: true, selected: null, sheet: null, success: null, listError: null, finder: { busy: false, error: null }, working: [], ...over,
  };
}

export function sampleSheet(over: Partial<SheetState> = {}): SheetState {
  return { to: TOBI, mode: "hiy", text: "", reason: "", voice: null, askId: null, billId: null, lockedAmount: null, busy: "idle", error: null, idempotencyKey: "sample", ...over };
}

/** The screens the design page can show, named like the Mac's design screens. */
export const DESIGN_SCREENS = ["list", "thread", "thread-asks", "thread-voice", "sheet", "sheet-ask", "sheet-voice", "sheet-over", "success", "offline", "balance-stale", "unlock", "hiyve", "hiyve-new", "bill-sheet", "picker", "receive", "receive-got", "cash-out"] as const;
export type DesignScreen = (typeof DESIGN_SCREENS)[number];

export function designState(screen: DesignScreen): HomeState {
  const thread = { selected: { kind: "face", address: TOBI } as const };
  switch (screen) {
    case "list": return sampleState();
    case "thread": return sampleState({ ...thread, asks: SAMPLE_ASKS.filter((a) => a.id !== hex("c")) });
    case "thread-asks": return sampleState(thread);
    case "thread-voice": return sampleState({ ...thread, asks: [] });
    case "sheet": return sampleState({ ...thread, sheet: sampleSheet({ text: "12.5" }) });
    case "sheet-ask": return sampleState({ ...thread, sheet: sampleSheet({ mode: "ask", text: "48", reason: "Dinner" }) });
    case "sheet-voice": return sampleState({ ...thread, sheet: sampleSheet({ text: "5", voice: { bytes: new Uint8Array([1]), durationMs: 12_000 } }) });
    case "sheet-over": return sampleState({ ...thread, sheet: sampleSheet({ text: "500" }) });
    case "success": return sampleState({ ...thread, success: { mode: "hiy", to: TOBI, amount: 12_5000000n, txHash: "ab", voice: false } });
    case "offline": return sampleState({ online: false, balance: { kind: "stale", balance: 112_0000000n, readAt: SAMPLE_NOW - 3 * 3_600_000 } });
    case "balance-stale": return sampleState({ balance: { kind: "stale", balance: 112_0000000n, readAt: SAMPLE_NOW - 3 * 3_600_000 } });
    case "unlock": return sampleState({ sessionOpen: false });
    case "hiyve": return sampleState({ selected: { kind: "hiyve", id: hex("1") } });
    case "hiyve-new": return sampleState({ newHiyve: { name: "Sunday lunch", members: [{ address: TOBI, tag: "tobi" }, { address: AMA, tag: "ama" }], error: null, busy: false, idempotencyKey: "sample" } });
    case "bill-sheet": return sampleState({ selected: { kind: "hiyve", id: hex("1") }, billSheet: { hiyveId: hex("1"), title: "Internet", total: "60", owing: [TOBI, KEMI], includeMe: true, error: null, busy: false, idempotencyKey: "sample" } });
    case "receive": return sampleState({ panel: "receive" });
    case "receive-got": return sampleState({ panel: "receive", faucet: { kind: "received", amount: 100_0000000n } });
    case "cash-out": return sampleState({ panel: "cashOut" });
    case "picker": return sampleState({ selected: { kind: "hiyve", id: hex("1") }, picker: { hiyveId: hex("1"), mode: "hiy" } });
  }
}
