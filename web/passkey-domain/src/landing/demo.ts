/**
 * The demo's state: a balance, a few chats and a hiyve, shared by the phone and the Mac so a hiy sent on one shows on the other.
 * Pure data and timers, no DOM, so it runs the same in a test as in the browser. Money is whole cents.
 */
import {
  AMBIENT, HIYVE_NAME, HIYVE_SEATS, HIYVE_START_PAID, HIYVE_TOTAL_CENTS, MAX_DEMO_DOLLARS, START_BALANCE_CENTS, START_CARDS,
  type Card, type CardKind, type CardStatus,
} from "./demoContent.ts";

export type View = "home" | "thread" | "hiyve";
export interface Toast { who: string; kind: "in" | "askPaid"; cents: number; why: string; born: number }

/** "$1,250.00" from 125000. Whole cents in, so no rounding anywhere. */
export function money(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}$${whole}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
}

/** What a person typed in the amount box, as whole cents: "$20", "20.5", "1,250" → cents. 0 when it is not an amount. Capped at the demo's limit. */
export function parseAmount(text: string): number {
  const clean = text.replace(/[^0-9.]/g, "");
  const match = /^(\d*)(?:\.(\d*))?/.exec(clean);
  if (!match) return 0;
  const dollars = Number(match[1] || "0");
  const cents = Number(((match[2] ?? "") + "00").slice(0, 2));
  if (!Number.isFinite(dollars) || dollars > MAX_DEMO_DOLLARS) return MAX_DEMO_DOLLARS * 100;
  return dollars * 100 + cents;
}

/** An amount for the box: "$20" for whole dollars, "$20.50" otherwise. */
export function amountText(cents: number): string {
  return cents % 100 === 0 ? money(cents).replace(".00", "") : money(cents);
}

/** Fills {name}-style placeholders in a copy template. Unknown placeholders stay as they are. */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

export interface DemoDeps {
  /** Seconds on a steady clock. */
  now: () => number;
  /** Runs `fn` after `ms`; returns a way to cancel it. */
  after: (ms: number, fn: () => void) => () => void;
  /** Runs `fn` every `ms`; returns a way to stop it. */
  every: (ms: number, fn: () => void) => () => void;
  /** The time drawn on a new card, like "1:23 PM". */
  clockLabel: () => string;
}

export interface Demo {
  view: View;
  who: string;
  balance: number;
  /** When the balance last changed, for the gold flash. */
  flash: number;
  toast: Toast | null;
  /** When the last hiy, ask or hiyve started. */
  busy: number;
  /** When a person last used the page, so the ambient hiys wait their turn. */
  lastUser: number;
  cards: Record<string, Card[]>;
  hiyve: { paid: boolean[]; born: number; done: number };
  /** Set by the 3D layer: flies a pill from an element to the phone's screen. */
  fx: { fly?: (text: string, from: Element) => void; kick?: number; screenPoint?: () => { x: number; y: number } };
  subscribe: (fn: () => void) => () => void;
  touch: () => void;
  setWho: (who: string) => void;
  send: (to: string, cents: number, why: string) => void;
  ask: (to: string, cents: number, why: string) => void;
  incoming: (from: string, cents: number, why: string) => void;
  runHiyve: () => void;
  home: () => void;
  /** The last card in a chat, or undefined. */
  lastCard: (who: string) => Card | undefined;
  /** How many seats of the hiyve have paid. */
  seatsPaid: () => number;
  /** Starts the hiys that arrive when nobody is touching the page. Returns a way to stop them. */
  startAmbient: (opts: { reduceMotion: boolean; hidden: () => boolean; random: () => number }) => () => void;
  dispose: () => void;
}

const SEND_SETTLES_MS = 900;
const ASK_PAID_MS = 2300;
const HIYVE_PAYS: ReadonlyArray<readonly [number, number]> = [[2, 1400], [3, 2600]];
const AMBIENT_EVERY_MS = 8000;
const AMBIENT_QUIET_SECONDS = 7;
const FIRST_HIY_AFTER_MS = 2200;
const FIRST_HIY_QUIET_SECONDS = 3;

export function createDemo(deps: DemoDeps): Demo {
  const cancels = new Set<() => void>();
  const listeners = new Set<() => void>();
  const emit = (): void => listeners.forEach((fn) => fn());
  const later = (ms: number, fn: () => void): void => {
    const cancel = deps.after(ms, () => { cancels.delete(cancel); fn(); });
    cancels.add(cancel);
  };

  const cards: Record<string, Card[]> = {};
  for (const [who, list] of Object.entries(START_CARDS)) cards[who] = list.map((c) => ({ ...c }));

  const demo: Demo = {
    view: "home", who: "@zoobz", balance: START_BALANCE_CENTS, flash: 0, toast: null, busy: 0, lastUser: -99, cards,
    hiyve: { paid: [...HIYVE_START_PAID], born: -9, done: 0 },
    fx: {},
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    touch() { demo.lastUser = deps.now(); },
    setWho(who) { demo.who = who; if (demo.view === "thread") emit(); },
    lastCard: (who) => demo.cards[who]?.at(-1),
    seatsPaid: () => demo.hiyve.paid.filter(Boolean).length,
    send(to, cents, why) {
      demo.view = "thread"; demo.who = to; demo.busy = deps.now();
      const card = push(to, "out", cents, why, "sending");
      later(SEND_SETTLES_MS, () => {
        if (cents > demo.balance) card.status = "short";
        else { card.status = "sent"; demo.balance -= cents; demo.flash = deps.now(); }
        emit();
      });
      emit();
    },
    ask(to, cents, why) {
      demo.view = "thread"; demo.who = to; demo.busy = deps.now();
      const card = push(to, "ask", cents, why, "waiting");
      later(ASK_PAID_MS, () => {
        card.status = "paid"; demo.balance += cents; demo.flash = deps.now();
        demo.toast = { who: to, kind: "askPaid", cents, why, born: deps.now() };
        emit();
      });
      emit();
    },
    incoming(from, cents, why) {
      push(from, "in", cents, why, "received");
      demo.balance += cents; demo.flash = deps.now();
      demo.toast = { who: from, kind: "in", cents, why, born: deps.now() };
      emit();
    },
    runHiyve() {
      demo.view = "hiyve"; demo.busy = deps.now();
      demo.hiyve = { paid: [...HIYVE_START_PAID], born: deps.now(), done: 0 };
      emit();
      for (const [seat, ms] of HIYVE_PAYS) {
        later(ms, () => {
          demo.hiyve.paid[seat] = true;
          if (demo.hiyve.paid.every(Boolean)) demo.hiyve.done = deps.now();
          emit();
        });
      }
    },
    home() { demo.view = "home"; emit(); },
    startAmbient({ reduceMotion, hidden, random }) {
      if (reduceMotion) return () => {};
      const stops: Array<() => void> = [];
      let next = 0;
      later(FIRST_HIY_AFTER_MS, () => {
        if (deps.now() - demo.lastUser > FIRST_HIY_QUIET_SECONDS) demo.send("@zoobz", 2_000, "suya on Friday");
      });
      stops.push(deps.every(AMBIENT_EVERY_MS, () => {
        if (deps.now() - demo.lastUser < AMBIENT_QUIET_SECONDS || hidden()) return;
        const item = AMBIENT[next++ % AMBIENT.length]!;
        demo.incoming(item.from, item.cents, item.why);
        if (demo.view === "home" && random() < 0.5) demo.who = item.from;
      }));
      const stop = (): void => stops.forEach((s) => s());
      cancels.add(stop);
      return stop;
    },
    dispose() { cancels.forEach((c) => c()); cancels.clear(); listeners.clear(); },
  };

  function push(who: string, kind: CardKind, cents: number, why: string, status: CardStatus): Card {
    const card: Card = { kind, cents, why, status, time: deps.clockLabel(), born: deps.now() };
    (demo.cards[who] ??= []).push(card);
    return card;
  }
  return demo;
}

/** The hiyve's share for one seat, in cents. */
export const HIYVE_SHARE_CENTS = HIYVE_TOTAL_CENTS / HIYVE_SEATS;
export { HIYVE_NAME };

/** The browser's dependencies: a steady clock, real timers and the wall-clock label. */
export function browserDeps(): DemoDeps {
  return {
    now: () => performance.now() / 1000,
    after: (ms, fn) => { const id = setTimeout(fn, ms); return () => clearTimeout(id); },
    every: (ms, fn) => { const id = setInterval(fn, ms); return () => clearInterval(id); },
    clockLabel: () => new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
  };
}
