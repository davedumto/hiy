/**
 * The signed-in app's brain: one object that owns the lists, the open thread and the amount sheet, and does what the
 * Mac's flow objects do. No React, no `window`, no timers: the page calls `refresh()` on its own schedule and listens to
 * `subscribe` and `onEvent`, so Node tests can drive every path with a fake relay and a software passkey.
 */
import { loadBalance, type BalanceView, type TextStore } from "../wallet/balance.ts";
import { ActionError, type WalletActions } from "../wallet/actions.ts";
import type { BalanceState } from "../wallet/format.ts";
import type { RelayClient } from "../wallet/relayClient.ts";
import type { Ask, Bill, DirectHiy, Hiyve, SocialClient } from "../wallet/social.ts";
import { parse, press, problem, type AmountProblem, type Key } from "./amount.ts";
import { buildFaces, type Face } from "./threads.ts";

export type SheetMode = "hiy" | "ask";

export interface VoiceClip {
  /** An m4a (audio/mp4); the relay accepts nothing else. */
  bytes: Uint8Array;
  durationMs: number;
}

export interface SheetState {
  to: string;
  mode: SheetMode;
  /** Typed text, as on the keypad. */
  text: string;
  reason: string;
  voice: VoiceClip | null;
  /** Paying an ask: the amount is the ask's and cannot be changed. */
  askId: string | null;
  /** Paying a bill share: the hiy carries the bill, so the relay can tick the share off. */
  billId: string | null;
  lockedAmount: bigint | null;
  busy: "idle" | "voice" | "signing";
  /** A copy key for the sentence to show, or null. */
  error: string | null;
  /** Stays the same for every retry of this one hiy, so a retry can never send twice. */
  idempotencyKey: string;
}

export interface Success {
  mode: SheetMode;
  to: string;
  amount: bigint;
  txHash: string | null;
  /** Whether a voice note travelled with it. */
  voice: boolean;
}

export type Selected = { kind: "face"; address: string } | { kind: "hiyve"; id: string } | null;

export interface HomeState {
  me: { address: string; tag: string | null };
  balance: BalanceState;
  hiys: DirectHiy[];
  asks: Ask[];
  /** Tags by address; null means looked up and has none. Absent means not looked up yet. */
  tags: Record<string, string | null>;
  /** Faces opened by tag that have no hiy or ask yet. */
  extra: string[];
  hiyves: Hiyve[];
  bills: Record<string, Bill[]>;
  sessionOpen: boolean;
  online: boolean;
  loaded: boolean;
  selected: Selected;
  sheet: SheetState | null;
  success: Success | null;
  /** A copy key for a problem with the lists themselves (could not refresh). */
  listError: string | null;
  finder: { busy: boolean; error: string | null };
  /** Ask ids and hiys currently being acted on. */
  working: string[];
}

export type HomeEvent =
  | { kind: "received"; hiy: DirectHiy }
  | { kind: "askArrived"; ask: Ask }
  | { kind: "sent"; success: Success }
  | { kind: "shareArrived"; bill: Bill; address: string };

export interface HomeDeps {
  actions: WalletActions;
  relay: Pick<RelayClient, "balance" | "tagOf">;
  social: Pick<SocialClient, "tagAddress">;
  texts: TextStore;
  me: { address: string; tag: string | null };
  online(): boolean;
}

const initialSheet = (to: string, mode: SheetMode, actions: WalletActions): SheetState => ({
  to, mode, text: "", reason: "", voice: null, askId: null, billId: null, lockedAmount: null, busy: "idle", error: null, idempotencyKey: actions.newIdempotencyKey(),
});

/** The copy key for a failed send or ask. `null` means the person closed the prompt: say nothing. */
export function failureKey(e: unknown, what: "hiy" | "ask" = "hiy"): string | null {
  if (!(e instanceof ActionError)) return "error.generic";
  switch (e.kind) {
    case "cancelled": return null;
    case "guard": return "error.send.mismatch";
    case "unsupported": return "web.app.unsupported.title";
    case "offline": return what === "ask" ? "error.offline" : "error.offline.thread";
    case "signature": return "error.send.notYou";
    case "relay":
      if (e.code === "insufficient_balance" || e.code === "insufficient_funds") return "error.send.insufficient";
      if (e.code === "too_many_open_asks" || e.code === "limit_reached") return "error.ask.tooMany";
      if (e.code === "rate_limited") return "error.generic";
      return what === "ask" ? "error.ask.failed" : "error.send.failed";
  }
}

export class HomeController {
  private s: HomeState;
  private readonly listeners = new Set<(s: HomeState) => void>();
  private readonly eventListeners = new Set<(e: HomeEvent) => void>();
  private seenHiys: Set<string> | null = null;
  private seenAsks: Set<string> | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly d: HomeDeps) {
    this.s = {
      me: d.me, balance: { kind: "loading" }, hiys: [], asks: [], tags: { [d.me.address]: d.me.tag }, extra: [], hiyves: [], bills: {},
      sessionOpen: false, online: d.online(), loaded: false, selected: null, sheet: null, success: null, listError: null,
      finder: { busy: false, error: null }, working: [],
    };
  }

  get state(): HomeState {
    return this.s;
  }

  subscribe(fn: (s: HomeState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onEvent(fn: (e: HomeEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  private set(patch: Partial<HomeState>): void {
    this.s = { ...this.s, ...patch };
    for (const fn of this.listeners) fn(this.s);
  }

  private emit(e: HomeEvent): void {
    for (const fn of this.eventListeners) fn(e);
  }

  /** Faces, newest first: those with hiys or asks, and any opened by tag that have none yet. */
  faces(): Face[] {
    const faces = buildFaces(this.s.me.address, this.s.hiys, this.s.asks);
    const have = new Set(faces.map((f) => f.address));
    const fresh = this.s.extra.filter((a) => !have.has(a)).map((address): Face => ({ address, items: [], lastAtMs: Number.MAX_SAFE_INTEGER }));
    return [...fresh, ...faces];
  }

  face(address: string): Face {
    return this.faces().find((f) => f.address === address) ?? { address, items: [], lastAtMs: 0 };
  }

  /** The best name for an address: its tag, or null while unknown. */
  nameOf(address: string): string | null {
    return this.s.tags[address] ?? null;
  }

  // --- reading -----------------------------------------------------------------------------------------------------

  setOnline(online: boolean): void {
    if (online !== this.s.online) this.set({ online });
  }

  /** One round of reading: balance, hiys, and (once unlocked) asks. Two overlapping calls share one round. */
  refresh(): Promise<void> {
    this.refreshing ??= this.read().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async read(): Promise<void> {
    const me = this.s.me.address;
    const asksNow = this.d.actions.hasSession();
    const [balance, hiys, asks] = await Promise.allSettled([
      loadBalance(this.d.relay as RelayClient, this.d.texts, me),
      this.d.actions.hiys(),
      asksNow ? this.d.actions.asks() : Promise.resolve(null),
    ]);
    const patch: Partial<HomeState> = { loaded: true };
    if (balance.status === "fulfilled") patch.balance = balance.value as BalanceView;
    if (hiys.status === "fulfilled") {
      this.announceHiys(hiys.value);
      patch.hiys = hiys.value;
      patch.listError = null;
    } else {
      patch.listError = hiys.reason instanceof ActionError && hiys.reason.kind === "offline" ? "error.offline" : "error.syncing";
    }
    if (asks.status === "fulfilled" && asks.value !== null) {
      this.announceAsks(asks.value);
      patch.asks = asks.value;
    }
    patch.sessionOpen = this.d.actions.hasSession();
    this.set(patch);
    await this.resolveNames();
  }

  /** A hiy that was not in the first read and was sent to me is "received": the page plays the wave. */
  private announceHiys(hiys: readonly DirectHiy[]): void {
    const me = this.s.me.address;
    if (this.seenHiys === null) {
      this.seenHiys = new Set(hiys.map((h) => h.preparedId));
      return;
    }
    for (const hiy of hiys) {
      if (this.seenHiys.has(hiy.preparedId)) continue;
      this.seenHiys.add(hiy.preparedId);
      if (hiy.to === me && hiy.from !== me && hiy.state === "success") this.emit({ kind: "received", hiy });
    }
  }

  private announceAsks(asks: readonly Ask[]): void {
    const me = this.s.me.address;
    if (this.seenAsks === null) {
      this.seenAsks = new Set(asks.map((a) => a.id));
      return;
    }
    for (const ask of asks) {
      if (this.seenAsks.has(ask.id)) continue;
      this.seenAsks.add(ask.id);
      if (ask.payer === me && ask.state === "open") this.emit({ kind: "askArrived", ask });
    }
  }

  private async resolveNames(): Promise<void> {
    const wanted = new Set<string>();
    for (const h of this.s.hiys) { wanted.add(h.from); wanted.add(h.to); }
    for (const a of this.s.asks) { wanted.add(a.asker); wanted.add(a.payer); }
    for (const h of this.s.hiyves) for (const m of h.members) wanted.add(m.address);
    for (const a of this.s.extra) wanted.add(a);
    const unknown = [...wanted].filter((a) => !(a in this.s.tags));
    if (unknown.length === 0) return;
    const found = await Promise.all(unknown.map(async (a) => [a, await this.d.relay.tagOf(a).catch(() => undefined)] as const));
    const tags = { ...this.s.tags };
    for (const [address, tag] of found) if (tag !== undefined) tags[address] = tag;
    this.set({ tags });
  }

  /** The one passkey prompt that turns on asks, voice notes and hiyves for a day. Quiet if the person closes it. */
  async unlock(): Promise<void> {
    try {
      await this.d.actions.sessionToken();
    } catch (e) {
      if (e instanceof ActionError && e.kind === "cancelled") return;
      this.set({ listError: failureKey(e, "ask") });
      return;
    }
    await this.refresh();
  }

  // --- navigation ----------------------------------------------------------------------------------------------------

  select(selected: Selected): void {
    this.set({ selected, sheet: null, success: null });
  }

  /** Find a person by `@tag` and open their thread. */
  async find(input: string): Promise<boolean> {
    const tag = input.trim().replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(tag)) {
      this.set({ finder: { busy: false, error: "hiy.send.search.notFound" } });
      return false;
    }
    if (!this.d.online()) {
      this.set({ finder: { busy: false, error: "hiy.send.search.offline" } });
      return false;
    }
    this.set({ finder: { busy: true, error: null } });
    let address: string | null;
    try {
      address = await this.d.social.tagAddress(tag);
    } catch {
      this.set({ finder: { busy: false, error: "error.generic" } });
      return false;
    }
    if (address === null) {
      this.set({ finder: { busy: false, error: "hiy.send.search.notFound" } });
      return false;
    }
    const extra = this.s.extra.includes(address) ? this.s.extra : [address, ...this.s.extra];
    this.set({ extra, tags: { ...this.s.tags, [address]: tag }, finder: { busy: false, error: null }, selected: { kind: "face", address }, sheet: null });
    return true;
  }

  // --- the amount sheet ------------------------------------------------------------------------------------------------

  openSheet(to: string, mode: SheetMode, extra: Partial<SheetState> = {}): void {
    this.set({ sheet: { ...initialSheet(to, mode, this.d.actions), ...extra }, success: null });
  }

  closeSheet(): void {
    if (this.s.sheet?.busy !== "idle" && this.s.sheet !== null) return;
    this.set({ sheet: null });
  }

  private patchSheet(patch: Partial<SheetState>): void {
    if (this.s.sheet === null) return;
    this.set({ sheet: { ...this.s.sheet, ...patch } });
  }

  key(k: Key): void {
    const sheet = this.s.sheet;
    if (sheet === null || sheet.busy !== "idle" || sheet.lockedAmount !== null) return;
    this.patchSheet({ text: press(sheet.text, k), error: null });
  }

  setReason(reason: string): void {
    this.patchSheet({ reason: reason.slice(0, 280) });
  }

  setMode(mode: SheetMode): void {
    const sheet = this.s.sheet;
    if (sheet === null || sheet.askId !== null || sheet.billId !== null) return;
    this.patchSheet({ mode, voice: mode === "ask" ? null : sheet.voice, error: null });
  }

  setVoice(voice: VoiceClip | null): void {
    this.patchSheet({ voice, error: null });
  }

  /** The amount in base units, as typed or as locked by an ask or bill. */
  sheetAmount(): bigint {
    const sheet = this.s.sheet;
    if (sheet === null) return 0n;
    return sheet.lockedAmount ?? parse(sheet.text);
  }

  sheetProblem(): AmountProblem {
    const sheet = this.s.sheet;
    if (sheet === null) return null;
    const balance = this.s.balance.kind === "loading" || this.s.balance.kind === "unavailable" ? null : this.s.balance.balance;
    return problem({ amount: this.sheetAmount(), balance, mode: sheet.mode, self: sheet.to === this.s.me.address });
  }

  /** Send the hiy or the ask. Money only moves if the guard, the passkey and the local signature check all pass. */
  async submitSheet(): Promise<boolean> {
    const sheet = this.s.sheet;
    if (sheet === null || sheet.busy !== "idle") return false;
    if (this.sheetProblem() !== null) return false;
    if (!this.d.online()) {
      this.patchSheet({ error: sheet.mode === "ask" ? "error.offline" : "error.offline.thread" });
      return false;
    }
    const amount = this.sheetAmount();
    const reason = sheet.reason.trim() === "" ? undefined : sheet.reason.trim();
    const common = { to: sheet.to, amount, ...(reason === undefined ? {} : { reason }), idempotencyKey: sheet.idempotencyKey };
    try {
      if (sheet.mode === "ask") {
        this.patchSheet({ busy: "signing", error: null });
        const ask = await this.d.actions.askFor(common);
        this.set({ asks: [...this.s.asks.filter((a) => a.id !== ask.id), ask], sheet: null });
        this.finishSuccess({ mode: "ask", to: sheet.to, amount, txHash: null, voice: false });
        return true;
      }
      let voiceId: string | undefined;
      if (sheet.voice !== null) {
        this.patchSheet({ busy: "voice", error: null });
        try {
          voiceId = (await this.d.actions.uploadVoice(sheet.to, sheet.voice.bytes)).id;
        } catch (e) {
          // A voice note that cannot go is said so; the hiy is not sent without the note the person meant to attach.
          const key = e instanceof ActionError && e.kind === "cancelled" ? null : e instanceof ActionError && e.kind === "offline" ? "error.offline.thread" : "voice.error.send";
          this.patchSheet({ busy: "idle", error: key });
          return false;
        }
      }
      this.patchSheet({ busy: "signing", error: null });
      const sent = await this.d.actions.sendHiy({
        ...common,
        ...(sheet.askId === null ? {} : { askId: sheet.askId }),
        ...(sheet.billId === null ? {} : { billId: sheet.billId }),
        ...(voiceId === undefined ? {} : { voiceId }),
      });
      this.set({ sheet: null });
      this.finishSuccess({ mode: "hiy", to: sheet.to, amount, txHash: sent.txHash, voice: voiceId !== undefined });
      void this.refresh();
      return true;
    } catch (e) {
      this.patchSheet({ busy: "idle", error: failureKey(e, sheet.mode) });
      return false;
    }
  }

  private finishSuccess(success: Success): void {
    this.set({ success, selected: this.s.selected ?? { kind: "face", address: success.to } });
    this.emit({ kind: "sent", success });
  }

  dismissSuccess(): void {
    this.set({ success: null });
  }

  // --- asks -------------------------------------------------------------------------------------------------------------

  /** Pay an ask I was sent: the sheet opens with the ask's amount and note, locked. */
  payAsk(ask: Ask): void {
    this.openSheet(ask.asker, "hiy", { askId: ask.id, lockedAmount: ask.amount, reason: ask.reason });
  }

  private async work(id: string, run: () => Promise<Ask>): Promise<void> {
    if (this.s.working.includes(id)) return;
    this.set({ working: [...this.s.working, id], listError: null });
    try {
      const updated = await run();
      this.set({ asks: this.s.asks.map((a) => (a.id === updated.id ? updated : a)) });
    } catch (e) {
      this.set({ listError: failureKey(e, "ask") ?? this.s.listError });
    } finally {
      this.set({ working: this.s.working.filter((w) => w !== id) });
    }
  }

  declineAsk(ask: Ask): Promise<void> {
    return this.work(ask.id, () => this.d.actions.declineAsk(ask.id));
  }

  cancelAsk(ask: Ask): Promise<void> {
    return this.work(ask.id, () => this.d.actions.cancelAsk(ask.id));
  }
}
