/**
 * The sample data behind the landing page's demo phone and Mac. It is a picture of the app, so these names, notes and amounts are
 * illustrations, not product copy; every word the app itself uses comes from shared/copy/en.json (see `screenLabels`).
 * Money is whole cents, as everywhere else in Hiy.
 */

export interface Person {
  /** What is drawn in the avatar. */
  letter: string;
  colour: string;
  /** A square avatar, for a hiyve rather than a person. */
  square?: boolean;
}

/** The person whose Hiy the demo shows. Change the name here to change it everywhere. */
export const ME = { name: "David Ejere", letter: "D", colour: "#6B4E3A" } as const;

export const PEOPLE: Readonly<Record<string, Person>> = {
  "@zoobz": { letter: "@", colour: "#5E5734" },
  Ama: { letter: "A", colour: "#7A4A55" },
  "@hiy_friend": { letter: "@", colour: "#4F4A2E" },
  "nepa bill": { letter: "n", colour: "#3E5368", square: true },
};

/** The order of the rows in the demo's list. The last one is the hiyve. */
export const ROWS = ["Ama", "@zoobz", "@hiy_friend", "nepa bill"] as const;
/** The people the try-it form offers. */
export const TRY_PEOPLE = ["@zoobz", "Ama", "@hiy_friend"] as const;
export const HIYVE_NAME = "nepa bill";
export const HIYVE_TOTAL_CENTS = 500_000;
export const HIYVE_SEATS = 4;
/** Who is already in when the hiyve starts, and who pays next, in order. */
export const HIYVE_START_PAID = [true, true, false, false] as const;
export const HIYVE_MEMBERS: ReadonlyArray<{ name: string; letter: string; colour: string }> = [
  { name: "Me", letter: ME.letter, colour: ME.colour },
  { name: "Ama", letter: "A", colour: PEOPLE["Ama"]!.colour },
  { name: "@zoobz", letter: "@", colour: PEOPLE["@zoobz"]!.colour },
  { name: "@hiy_friend", letter: "@", colour: PEOPLE["@hiy_friend"]!.colour },
];

export const START_BALANCE_CENTS = 6_450;
export const DEFAULT_AMOUNT_TEXT = "$20";
export const DEFAULT_REASON = "suya on Friday";
export const MAX_REASON_LENGTH = 28;
/** The most the demo will move at once, in dollars. */
export const MAX_DEMO_DOLLARS = 9_999;

export type CardKind = "out" | "in" | "ask";
export type CardStatus = "sending" | "sent" | "waiting" | "paid" | "received" | "short";
export interface Card {
  kind: CardKind;
  cents: number;
  why: string;
  status: CardStatus;
  /** The clock time drawn on the card. */
  time: string;
  /** When it appeared, in seconds on the demo clock; a negative value is already settled in. */
  born: number;
}

export const START_CARDS: Readonly<Record<string, readonly Card[]>> = {
  "@zoobz": [
    { kind: "out", cents: 1_000, why: "vibes", status: "sent", time: "1:23 PM", born: -9 },
    { kind: "in", cents: 1_500, why: "hehee", status: "received", time: "1:28 PM", born: -9 },
  ],
  Ama: [{ kind: "out", cents: 200, why: "pure water", status: "sent", time: "Sun", born: -9 }],
  "@hiy_friend": [{ kind: "out", cents: 200, why: "airtime", status: "sent", time: "Sat", born: -9 }],
};

/** Hiys that arrive by themselves when nobody is touching the page. */
export const AMBIENT: ReadonlyArray<{ from: string; cents: number; why: string }> = [
  { from: "@zoobz", cents: 1_500, why: "hehee" },
  { from: "Ama", cents: 300, why: "suya change" },
  { from: "@hiy_friend", cents: 200, why: "airtime" },
  { from: "@zoobz", cents: 500, why: "small chops" },
];

/** What the Mac's own buttons send and ask for. */
export const MAC_SEND = { to: "Ama", cents: 300, why: "pure water" } as const;
export const MAC_ASK = { popover: "@hiy_friend", fallback: "@zoobz", cents: 500, why: "data bundle" } as const;
/** The three ways: what each plays on the phone. */
export const WAY_SCRIPTS = {
  hiy: { to: "@zoobz", cents: 2_000, why: DEFAULT_REASON },
  ask: { to: "@zoobz", cents: 1_500, why: "cab back home" },
} as const;

/** What the try-it form sends when the reason box is empty. */
export const FALLBACK_REASON = "just because";
/** What the try-it form sends when the amount box is empty or not an amount. */
export const FALLBACK_AMOUNT_CENTS = 2_000;
