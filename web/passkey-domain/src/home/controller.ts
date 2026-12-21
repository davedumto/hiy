/**
 * The signed-in app's brain: one object that owns the lists, the open thread and the amount sheet, and does what the
 * Mac's flow objects do. No React, no `window`, no timers: the page calls `refresh()` on its own schedule and listens to
 * `subscribe` and `onEvent`, so Node tests can drive every path with a fake relay and a software passkey.
 */
import { loadBalance, type BalanceView, type TextStore } from "../wallet/balance.ts";
import { ActionError, type WalletActions } from "../wallet/actions.ts";
import type { BalanceState } from "../wallet/format.ts";
import { encodePicture, PictureError, type PictureFailure } from "../wallet/picture.ts";
import type { RelayClient } from "../wallet/relayClient.ts";
import type { Ask, Bill, DirectHiy, Hiyve, SocialClient } from "../wallet/social.ts";
import { parse, press, problem, type AmountProblem, type Key } from "./amount.ts";
import { billProgress, buildFaces, hiyveMembersExcept, type Face } from "./threads.ts";
import { normalizeTag, parseUnits } from "../../../../shared/core/src/index.ts";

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

/** The "start a hiyve" screen. Members are other people, by tag; the person making it is always in. */
export interface NewHiyveState {
  name: string;
  members: Array<{ address: string; tag: string }>;
  /** A copy key for the problem with the last "add by tag" or the create, or null. */
  error: string | null;
  busy: boolean;
  idempotencyKey: string;
}

/** The "share a bill" screen: what it was for, what I paid, who shares it. */
export interface BillSheetState {
  hiyveId: string;
  title: string;
  /** What I paid, as typed ("48.00"). */
  total: string;
  /** Other members who share it. */
  owing: string[];
  includeMe: boolean;
  error: string | null;
  busy: boolean;
  idempotencyKey: string;
}

export const MAX_HIYVE_OTHERS = 11;

/** The money screens: where outside money comes in (Add money and Receive are one screen, as on the Mac) and Cash out. */
export type Panel = "receive" | "cashOut" | "picture";

/** Test money from the faucet, as the Mac shows it. */
export type FaucetState = { kind: "idle" } | { kind: "asking" } | { kind: "received"; amount: bigint } | { kind: "unavailable" };

/** Choosing or removing my own picture (D-121). `failed` carries the copy key of the one sentence to show. */
export type PictureState = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; key: string };

const PICTURE_FAILURE_KEY: Record<PictureFailure, string> = {
  notPicture: "settings.picture.notPicture",
  tooLarge: "settings.picture.tooLarge",
  unreadable: "settings.picture.unreadable",
  wontFit: "settings.picture.wontFit",
};

const dataUrlOf = (bytes: Uint8Array): string => {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `data:image/jpeg;base64,${btoa(binary)}`;
};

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
  newHiyve: NewHiyveState | null;
  billSheet: BillSheetState | null;
  /** "Who in {name}?": the member list shown when Hiy or Ask starts inside a hiyve. */
  picker: { hiyveId: string; mode: SheetMode } | null;
  /** An invite to a hiyve the person is not in. */
  notMember: boolean;
  panel: Panel | null;
  faucet: FaucetState;
  /** Pictures people chose to share, as data: URLs by address. Only the ones that exist. */
  pictures: Record<string, string>;
  /** My own picture: being saved, or why it could not be. */
  picture: PictureState;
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
  relay: Pick<RelayClient, "balance" | "tagOf" | "faucet">;
  social: Pick<SocialClient, "tagAddress">;
  texts: TextStore;
  me: { address: string; tag: string | null };
  online(): boolean;
  /** Milliseconds now; for when to look at a picture again. */
  now?: () => number;
  /** Makes the JPEG that is shared from a chosen file. The browser's by default; a test may give its own. */
  encodePicture?: (file: Blob) => Promise<Uint8Array>;
}

/** How long a picture (or the answer "none") is trusted before it is looked at again. */
export const PICTURE_REFRESH_MS = 10 * 60 * 1000;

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
      me: d.me, balance: { kind: "loading" }, hiys: [], asks: [], tags: { [d.me.address]: d.me.tag }, extra: [], hiyves: [], bills: {}, newHiyve: null, billSheet: null, picker: null, notMember: false, panel: null, faucet: { kind: "idle" }, pictures: {}, picture: { kind: "idle" },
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

  // --- the money screens -------------------------------------------------------------------------------------------

  openPanel(panel: Panel): void {
    this.set({ panel });
  }

  closePanel(): void {
    this.set({ panel: null, ...(this.s.picture.kind === "saving" ? {} : { picture: { kind: "idle" } as const }) });
  }

  /** Asks the relay for test money, once at a time. A refusal (already got it, faucet off or empty, offline) shows one sentence. */
  async getTestMoney(): Promise<void> {
    if (this.s.faucet.kind === "asking" || this.s.faucet.kind === "received") return;
    this.set({ faucet: { kind: "asking" } });
    try {
      const { amount } = await this.d.relay.faucet(this.s.me.address);
      this.set({ faucet: { kind: "received", amount } });
      await this.refresh();
    } catch {
      this.set({ faucet: { kind: "unavailable" } });
    }
  }

  // --- my picture (D-121) -------------------------------------------------------------------------------------------

  /** Shares a chosen picture: made small in the browser, sent, and shown at once. One change at a time. */
  async choosePicture(file: Blob): Promise<void> {
    if (this.s.picture.kind === "saving") return;
    this.set({ picture: { kind: "saving" } });
    try {
      const jpeg = await (this.d.encodePicture ?? encodePicture)(file);
      await this.d.actions.uploadAvatar(jpeg);
      this.pictureLooked.set(this.s.me.address, (this.d.now ?? Date.now)());
      this.set({ picture: { kind: "idle" }, pictures: { ...this.s.pictures, [this.s.me.address]: dataUrlOf(jpeg) } });
    } catch (e) {
      this.set({ picture: { kind: "failed", key: this.pictureFailureKey(e) } });
    }
  }

  /** Stops sharing: the relay deletes it, and the face goes back to the letter. A failed delete keeps the picture. */
  async removePicture(): Promise<void> {
    if (this.s.picture.kind === "saving") return;
    this.set({ picture: { kind: "saving" } });
    try {
      await this.d.actions.deleteAvatar();
      const { [this.s.me.address]: _gone, ...rest } = this.s.pictures;
      this.set({ picture: { kind: "idle" }, pictures: rest });
    } catch (e) {
      this.set({ picture: { kind: "failed", key: this.pictureFailureKey(e) } });
    }
  }

  private pictureFailureKey(e: unknown): string {
    if (e instanceof PictureError) return PICTURE_FAILURE_KEY[e.failure];
    return e instanceof ActionError && e.kind === "offline" ? "error.offline" : "settings.picture.failed";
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
    if (patch.sessionOpen) Object.assign(patch, await this.readHiyves());
    this.set(patch);
    if (patch.sessionOpen) await this.readPictures();
    await this.resolveNames();
  }

  private readonly pictureLooked = new Map<string, number>();

  /** The people on screen: faces and hiyve members, other than me. */
  private peopleOnScreen(): string[] {
    const set = new Set<string>([this.s.me.address, ...this.faces().map((f) => f.address), ...this.s.hiyves.flatMap((h) => h.members.map((m) => m.address))]);
    return [...set];
  }

  /** Looks for the picture of each person on screen, once every PICTURE_REFRESH_MS. A failure keeps what was there. */
  private async readPictures(): Promise<void> {
    const now = (this.d.now ?? Date.now)();
    const due = this.peopleOnScreen().filter((a) => now - (this.pictureLooked.get(a) ?? -Infinity) >= PICTURE_REFRESH_MS);
    if (due.length === 0) return;
    for (const a of due) this.pictureLooked.set(a, now);
    const pictures = { ...this.s.pictures };
    let changed = false;
    await Promise.all(due.map(async (address) => {
      try {
        const bytes = await this.d.actions.downloadAvatar(address);
        if (bytes === null) { if (address in pictures) { delete pictures[address]; changed = true; } return; }
        pictures[address] = dataUrlOf(bytes);
        changed = true;
      } catch {
        this.pictureLooked.delete(address); // try again on the next read
      }
    }));
    if (changed) this.set({ pictures });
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

  /** Hiyves and their bills. A failed read keeps what is shown; a share that turns paid is announced once. */
  private async readHiyves(): Promise<Partial<HomeState>> {
    try {
      const hiyves = await this.d.actions.hiyves();
      const bills: Record<string, Bill[]> = {};
      await Promise.all(hiyves.map(async (h) => { bills[h.id] = await this.d.actions.bills(h.id); }));
      this.announceShares(bills);
      return { hiyves, bills };
    } catch {
      return {};
    }
  }

  private announceShares(next: Record<string, Bill[]>): void {
    const before = this.s.bills;
    const me = this.s.me.address;
    for (const [hiyveId, list] of Object.entries(next)) {
      const old = before[hiyveId];
      if (old === undefined) continue; // the first read of a hiyve announces nothing
      for (const bill of list) {
        const was = old.find((b) => b.id === bill.id);
        if (was === undefined) continue;
        for (const share of bill.shares) {
          const wasPaid = was.shares.find((x) => x.address === share.address)?.state === "paid";
          if (share.state === "paid" && share.paidTxHash !== null && !wasPaid && share.address !== me) this.emit({ kind: "shareArrived", bill, address: share.address });
        }
      }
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

  // --- hiyves and bills -----------------------------------------------------------------------------------------------

  hiyve(id: string): Hiyve | null {
    return this.s.hiyves.find((h) => h.id === id) ?? null;
  }

  /** Opens a hiyve's thread. An invite to a hiyve the person is not in says so instead of showing nothing. */
  openHiyve(id: string): boolean {
    if (this.hiyve(id) === null) {
      this.set({ notMember: true });
      return false;
    }
    this.set({ selected: { kind: "hiyve", id }, sheet: null, picker: null, notMember: false });
    return true;
  }

  openNewHiyve(): void {
    this.set({ newHiyve: { name: "", members: [], error: null, busy: false, idempotencyKey: this.d.actions.newIdempotencyKey() } });
  }

  closeNewHiyve(): void {
    if (this.s.newHiyve?.busy !== true) this.set({ newHiyve: null });
  }

  private patchNew(patch: Partial<NewHiyveState>): void {
    if (this.s.newHiyve !== null) this.set({ newHiyve: { ...this.s.newHiyve, ...patch } });
  }

  setHiyveName(name: string): void {
    this.patchNew({ name: name.slice(0, 40) });
  }

  /** Add someone by @tag. Only people who are on Hiy can be in a hiyve. */
  async addMember(input: string): Promise<boolean> {
    const draft = this.s.newHiyve;
    if (draft === null || draft.busy) return false;
    const tag = normalizeTag(input.trim().replace(/^@/, ""));
    if (tag === null) return this.fail("hiy.send.search.notFound");
    if (draft.members.some((m) => m.tag === tag)) return this.fail(null);
    if (draft.members.length >= MAX_HIYVE_OTHERS) return this.fail("error.hiyve.tooMany");
    if (!this.d.online()) return this.fail("hiy.send.search.offline");
    let address: string | null;
    try {
      address = await this.d.social.tagAddress(tag);
    } catch {
      return this.fail("error.generic");
    }
    if (address === null) return this.fail("hiy.send.search.notFound");
    if (address === this.s.me.address) return this.fail("hiy.send.amount.self");
    const now = this.s.newHiyve;
    if (now === null) return false;
    this.set({ newHiyve: { ...now, members: [...now.members, { address, tag }], error: null }, tags: { ...this.s.tags, [address]: tag } });
    return true;
  }

  private fail(error: string | null): false {
    this.patchNew({ error });
    return false;
  }

  removeMember(address: string): void {
    const draft = this.s.newHiyve;
    if (draft !== null && !draft.busy) this.patchNew({ members: draft.members.filter((m) => m.address !== address) });
  }

  async submitNewHiyve(): Promise<boolean> {
    const draft = this.s.newHiyve;
    if (draft === null || draft.busy) return false;
    if (draft.members.length === 0) return this.fail("hiyve.start.empty");
    if (!this.d.online()) return this.fail("error.offline");
    this.patchNew({ busy: true, error: null });
    try {
      const name = draft.name.trim();
      const hiyve = await this.d.actions.createHiyve({ ...(name === "" ? {} : { name }), members: draft.members.map((m) => m.address), idempotencyKey: draft.idempotencyKey });
      this.set({ hiyves: [hiyve, ...this.s.hiyves.filter((h) => h.id !== hiyve.id)], bills: { ...this.s.bills, [hiyve.id]: this.s.bills[hiyve.id] ?? [] }, newHiyve: null, selected: { kind: "hiyve", id: hiyve.id } });
      return true;
    } catch (e) {
      this.patchNew({ busy: false, error: hiyveFailureKey(e) });
      return false;
    }
  }

  // bills

  openBill(hiyveId: string): void {
    const hiyve = this.hiyve(hiyveId);
    if (hiyve === null) return;
    this.set({ billSheet: { hiyveId, title: "", total: "", owing: hiyveMembersExcept(hiyve, this.s.me.address), includeMe: true, error: null, busy: false, idempotencyKey: this.d.actions.newIdempotencyKey() } });
  }

  closeBill(): void {
    if (this.s.billSheet?.busy !== true) this.set({ billSheet: null });
  }

  private patchBill(patch: Partial<BillSheetState>): void {
    if (this.s.billSheet !== null) this.set({ billSheet: { ...this.s.billSheet, ...patch } });
  }

  setBillTitle(title: string): void { this.patchBill({ title: title.slice(0, 40), error: null }); }
  setBillTotal(total: string): void { this.patchBill({ total: total.replace(/[^0-9.]/g, "").slice(0, 12), error: null }); }
  setIncludeMe(includeMe: boolean): void { this.patchBill({ includeMe, error: null }); }

  toggleOwing(address: string): void {
    const sheet = this.s.billSheet;
    if (sheet === null) return;
    this.patchBill({ owing: sheet.owing.includes(address) ? sheet.owing.filter((a) => a !== address) : [...sheet.owing, address], error: null });
  }

  /** The total I paid in base units, or null when what is typed is not a usable amount. */
  billTotal(): bigint | null {
    const text = this.s.billSheet?.total ?? "";
    if (!/^(\d+)(\.\d{1,2})?$/.test(text)) return null;
    const total = parseUnits(text);
    return total > 0n ? total : null;
  }

  async submitBill(): Promise<boolean> {
    const sheet = this.s.billSheet;
    if (sheet === null || sheet.busy) return false;
    const total = this.billTotal();
    if (sheet.title.trim() === "" || total === null) return this.failBill("error.hiyve.failed");
    const sharers = sheet.owing.length + (sheet.includeMe ? 1 : 0);
    if (sheet.owing.length === 0) return this.failBill("hiyve.start.empty");
    // Every share must be at least one cent, or it is "too little to share that many ways".
    if (total / BigInt(sharers) < 100_000n) return this.failBill("hiyve.bill.tooSmall");
    if (!this.d.online()) return this.failBill("error.offline");
    this.patchBill({ busy: true, error: null });
    try {
      const bill = await this.d.actions.createBill(sheet.hiyveId, { title: sheet.title.trim(), total, owing: sheet.owing, includeMe: sheet.includeMe, idempotencyKey: sheet.idempotencyKey });
      const list = this.s.bills[sheet.hiyveId] ?? [];
      this.set({ bills: { ...this.s.bills, [sheet.hiyveId]: [...list.filter((b) => b.id !== bill.id), bill] }, billSheet: null });
      return true;
    } catch (e) {
      this.patchBill({ busy: false, error: hiyveFailureKey(e) });
      return false;
    }
  }

  private failBill(error: string): false {
    this.patchBill({ error });
    return false;
  }

  /** Pay my share of a bill: a hiy to whoever paid it, for my share, carrying the bill so it is ticked off. */
  payShare(bill: Bill): void {
    const share = bill.shares.find((x) => x.address === this.s.me.address && x.state === "unpaid");
    if (share === undefined || bill.creator === this.s.me.address) return;
    this.openSheet(bill.creator, "hiy", { billId: bill.id, lockedAmount: share.amount, reason: bill.title });
  }

  // Hiy and Ask inside a hiyve choose from its members.
  openPicker(hiyveId: string, mode: SheetMode): void {
    this.set({ picker: { hiyveId, mode } });
  }

  closePicker(): void {
    this.set({ picker: null });
  }

  pickMember(address: string): void {
    const picker = this.s.picker;
    if (picker === null) return;
    this.set({ picker: null });
    this.openSheet(address, picker.mode);
  }
}

/** Has everyone in a bill paid? Used for the settled card. */
export const isSettled = (bill: Bill): boolean => billProgress(bill).settled;

export function hiyveFailureKey(e: unknown): string {
  if (e instanceof ActionError) {
    if (e.kind === "cancelled") return "error.hiyve.cancelled";
    if (e.kind === "offline") return "error.offline";
    if (e.code === "not_found") return "error.hiyve.notFound";
    if (e.code === "limit_reached" || e.code === "too_many") return "error.hiyve.tooMany";
  }
  return "error.hiyve.failed";
}
