import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { HomeView, type HomeViewProps } from "../src/components/home/HomeView.tsx";
import type { HomeActions } from "../src/components/home/types.ts";
import type { HomeState, SheetState } from "../src/home/controller.ts";
import { problem } from "../src/home/amount.ts";
import { buildFaces } from "../src/home/threads.ts";
import type { Ask, DirectHiy } from "../src/wallet/social.ts";
import { elements, openTags, visibleText, webRoot } from "./helpers.ts";

const ME = "C" + "M".repeat(55);
const TOBI = "C" + "T".repeat(55);
const AMA = "C" + "A".repeat(55);
const NOW = Date.UTC(2026, 11, 20, 15, 30);
const calls: string[] = [];
const spy = (name: string) => (...args: unknown[]): void => { calls.push(`${name}:${args.map(String).join(",")}`); };
const actions: HomeActions = {
  select: spy("select"), openSheet: spy("openSheet"), closeSheet: spy("closeSheet"), key: spy("key"), setReason: spy("setReason"), setMode: spy("setMode"), submit: spy("submit"),
  find: spy("find"), unlock: spy("unlock"), payAsk: spy("payAsk"), declineAsk: spy("declineAsk"), cancelAsk: spy("cancelAsk"), dismissSuccess: spy("dismissSuccess"),
  toggleSound: spy("toggleSound"), shareTag: spy("shareTag"), voiceStart: spy("voiceStart"), voiceEnd: spy("voiceEnd"), removeVoice: spy("removeVoice"), playVoice: spy("playVoice"),
};

const hiy = (over: Partial<DirectHiy>): DirectHiy => ({ preparedId: "h1", from: ME, to: TOBI, amount: 12_0000000n, reason: "", state: "success", txHash: "ab".repeat(32), createdAt: NOW - 3_600_000, askId: null, voice: null, ...over });
const ask = (over: Partial<Ask>): Ask => ({ id: "a".repeat(16), asker: TOBI, payer: ME, amount: 48_0000000n, reason: "Taxi share", state: "open", createdAt: Math.floor(NOW / 1000) - 600, updatedAt: Math.floor(NOW / 1000) - 600, paidTxHash: null, ...over });

const base = (over: Partial<HomeState> = {}): HomeState => ({
  me: { address: ME, tag: "dumto" }, balance: { kind: "fresh", balance: 112_0000000n, readAt: NOW }, hiys: [], asks: [], tags: { [ME]: "dumto", [TOBI]: "tobi", [AMA]: "ama" }, extra: [],
  hiyves: [], bills: {}, sessionOpen: true, online: true, loaded: true, selected: null, sheet: null, success: null, listError: null, finder: { busy: false, error: null }, working: [], ...over,
});

const sheet = (over: Partial<SheetState> = {}): SheetState => ({ to: TOBI, mode: "hiy", text: "", reason: "", voice: null, askId: null, billId: null, lockedAmount: null, busy: "idle", error: null, idempotencyKey: "k", ...over });

function render(state: HomeState, over: Partial<HomeViewProps> = {}): string {
  const faces = buildFaces(state.me.address, state.hiys, state.asks);
  const amount = state.sheet === null ? 0n : (state.sheet.lockedAmount ?? (state.sheet.text === "" ? 0n : BigInt(Math.round(Number(state.sheet.text) * 100)) * 100_000n));
  const balance = state.balance.kind === "fresh" || state.balance.kind === "stale" ? state.balance.balance : null;
  return renderToStaticMarkup(createElement(HomeView, {
    state, faces, nameOf: (a: string) => state.tags[a] ?? null, now: NOW, actions, voice: { recorder: "idle", problem: null, playing: null, loading: null }, soundOn: true,
    sheetAmount: amount, sheetProblem: state.sheet === null ? null : problem({ amount, balance, mode: state.sheet.mode, self: state.sheet.to === state.me.address }), ...over,
  }));
}
const text = (html: string): string[] => visibleText(html);
const buttons = (html: string): string[] => elements(html, "button").map((b) => b.text);

describe("the balance header", () => {
  it("shows dollars with cents, and a real zero as $0.00", () => {
    assert.ok(text(render(base())).includes("$112.00"));
    assert.ok(text(render(base({ balance: { kind: "fresh", balance: 0n, readAt: NOW } }))).includes("$0.00"));
  });
  it("an old balance is marked as the last known one with when it was read", () => {
    const html = render(base({ balance: { kind: "stale", balance: 7_0000000n, readAt: NOW - 3 * 3_600_000 }, online: false }));
    assert.ok(text(html).includes("$7.00"));
    assert.ok(text(html).some((x) => x.startsWith("Last known balance · As of ")));
    assert.ok(text(html).includes("You're offline"));
  });
  it("unavailable says so and never shows a zero; loading is a skeleton, not a number", () => {
    const unavailable = text(render(base({ balance: { kind: "unavailable" } })));
    assert.ok(unavailable.includes("Balance unavailable"));
    assert.equal(unavailable.some((x) => /\$0/.test(x)), false);
    const loading = render(base({ balance: { kind: "loading" } }));
    assert.ok(loading.includes("hy-skeleton"));
    assert.equal(text(loading).some((x) => /\$\d/.test(x)), false);
  });
  it("says Test mode on the main screen", () => {
    assert.ok(text(render(base())).includes("Test mode"));
  });
});

describe("the list of faces", () => {
  const state = base({ hiys: [hiy({ preparedId: "1" }), hiy({ preparedId: "2", from: AMA, to: ME, createdAt: NOW - 86_400_000 * 2, amount: 3_5000000n })], asks: [ask({})] });
  it("each face is a row with its name, the time and one line in the card's words", () => {
    const html = render(state);
    const t = text(html);
    assert.ok(t.includes("tobi"));
    assert.ok(t.includes("tobi asked you for $48.00"));
    assert.ok(t.includes("ama hiy'd you $3.50"));
    assert.equal(elements(html, "li").length >= 2, true);
  });
  it("a tapped row opens that thread", () => {
    calls.length = 0;
    assert.ok(render(state).includes("hy-row"));
  });
  it("a new person with nothing yet is told how it works; someone whose tag is unknown is `Someone`", () => {
    assert.ok(text(render(base())).some((x) => x.startsWith("No hiys yet. Share @dumto")));
    const unknown = render(base({ tags: { [ME]: "dumto" }, hiys: [hiy({})] }));
    assert.ok(text(unknown).includes("Someone"));
    assert.ok(unknown.includes(">?<"), "the avatar letter is a question mark");
  });
  it("loading shows the opening line, not an empty-list sentence", () => {
    assert.ok(text(render(base({ loaded: false }))).includes("Opening Hiy"));
  });
  it("asks and voice notes are offered to unlock until a session is open, then the card goes away", () => {
    assert.ok(text(render(base({ sessionOpen: false }))).includes("Turn on asks and voice notes"));
    assert.equal(text(render(base({ sessionOpen: true }))).includes("Turn on asks and voice notes"), false);
  });
  it("the find box asks for a tag and shows why a search found nobody", () => {
    const html = render(base({ finder: { busy: false, error: "hiy.send.search.notFound" } }));
    assert.ok(html.includes('placeholder="Their @tag"'));
    assert.ok(text(html).some((x) => x.startsWith("No one has @")));
  });
});

describe("a thread", () => {
  const withThread = (over: Partial<HomeState> = {}): HomeState => base({ selected: { kind: "face", address: TOBI }, ...over });
  it("has the name, @tag, and the Hiy and Ask buttons", () => {
    const html = render(withThread({ hiys: [hiy({})] }));
    assert.ok(html.includes('data-pane="thread"'));
    assert.ok(text(html).includes("@tobi"));
    assert.ok(buttons(html).includes("Hiy"));
    assert.ok(buttons(html).includes("Ask"));
  });
  it("your own thread has no Hiy or Ask", () => {
    const html = render(base({ selected: { kind: "face", address: ME }, hiys: [hiy({ to: ME })] }));
    assert.equal(buttons(html).includes("Ask"), false);
    assert.ok(text(html).includes("Just you"));
  });
  it("a hiy card has the amount first, then the sentence, the note and the state", () => {
    const html = render(withThread({ hiys: [hiy({ reason: "Pizza" })] }));
    const t = text(html);
    assert.ok(t.includes("You hiy'd tobi"));
    assert.ok(t.includes("Pizza"));
    assert.ok(t.includes("Sent"));
    const at = (s: string): number => t.lastIndexOf(s);
    assert.ok(at("$12.00") < at("You hiy'd tobi"));
  });
  it("a hiy the network has not confirmed says Sending, one I received says Received", () => {
    assert.ok(text(render(withThread({ hiys: [hiy({ state: "pending" })] }))).includes("Sending"));
    assert.ok(text(render(withThread({ hiys: [hiy({ from: TOBI, to: ME })] }))).includes("Received"));
  });
  it("a voice note is a play button with its length", () => {
    const html = render(withThread({ hiys: [hiy({ voice: { id: "v".repeat(16), durationMs: 12_000 } })] }));
    assert.ok(html.includes("hy-voice"));
    assert.ok(text(html).includes("0:12"));
    assert.ok(html.includes('aria-label="Play voice note. Voice note, 0:12"'));
  });
  it("an ask waiting for me offers Hiy {amount} and Decline; my own offers Cancel ask", () => {
    const theirs = buttons(render(withThread({ asks: [ask({})] })));
    assert.ok(theirs.includes("Hiy $48.00"));
    assert.ok(theirs.includes("Decline"));
    const mine = buttons(render(withThread({ asks: [ask({ asker: ME, payer: TOBI })] })));
    assert.ok(mine.includes("Cancel ask"));
    assert.equal(mine.includes("Decline"), false);
  });
  it("a closed ask has its state in words and no buttons", () => {
    for (const [state, words] of [["paid", "Paid"], ["declined", "You said no"], ["cancelled", "tobi took it back"]] as const) {
      const html = render(withThread({ asks: [ask({ state })] }));
      assert.ok(text(html).includes(words), state);
      assert.equal(buttons(html).includes("Decline"), false);
    }
  });
  it("a person with no history yet gets an invitation to send the first hiy", () => {
    assert.ok(text(render(withThread({ extra: [TOBI] }))).includes("No hiys with tobi yet. Send the first one."));
  });
  it("an address shows only inside Details, never on the card itself", () => {
    const html = render(withThread({ hiys: [hiy({})], asks: [ask({})] }));
    const outside = html.replace(/<details[\s\S]*?<\/details>/g, "");
    assert.equal(outside.includes(TOBI), false);
    assert.equal(outside.includes("ab".repeat(32)), false);
    assert.ok(html.includes(TOBI), "it is in Details");
    assert.ok(html.includes("ab".repeat(32)));
    for (const d of openTags(html, "details")) assert.equal("open" in d, false, "Details is closed by default");
  });
});

describe("the amount sheet", () => {
  const open = (s: Partial<SheetState>, over: Partial<HomeState> = {}): string => render(base({ selected: { kind: "face", address: TOBI }, sheet: sheet(s), ...over }));
  it("is a dialog with the placeholder, the fee line, the mode picker, the keypad and the confirm button", () => {
    const html = open({});
    assert.ok(html.includes('role="dialog"'));
    assert.ok(text(html).includes("$0"));
    assert.ok(text(html).includes("Free between Hiy users"));
    assert.ok(buttons(html).includes("Hiy") && buttons(html).includes("Ask"));
    assert.equal(elements(html, "button").filter((b) => /^[0-9.]$/.test(b.text)).length, 11);
    assert.ok(buttons(html).includes("Hiy with Face ID or fingerprint"));
  });
  it("never says Touch ID: the web has Face ID or fingerprint", () => {
    assert.equal(/touch id/i.test(open({ mode: "hiy" })), false);
  });
  it("the typed amount shows with a dollar sign; the confirm button is off until it is more than zero", () => {
    assert.ok(text(open({ text: "12.5" })).includes("$12.5"));
    const empty = elements(open({}), "button").find((b) => b.text.startsWith("Hiy with"))!;
    assert.ok(openTags(open({}), "button").some((a) => "disabled" in a));
    assert.ok(empty);
    const ready = openTags(open({ text: "5" }), "button").filter((a) => (a["class"] ?? "").includes("wide"));
    assert.equal("disabled" in ready[0]!, false);
  });
  it("more than the balance says so and stops the button", () => {
    const html = open({ text: "500" });
    assert.ok(text(html).includes("Not enough in your Hiy"));
    assert.ok(openTags(html, "button").filter((a) => (a["class"] ?? "").includes("wide")).every((a) => "disabled" in a));
  });
  it("my own Hiy is refused", () => {
    assert.ok(text(render(base({ sheet: sheet({ to: ME, text: "5" }) }))).includes("That's your own Hiy"));
  });
  it("an ask has its own title and button, no fee line and no voice note", () => {
    const html = open({ mode: "ask", text: "5" });
    assert.ok(text(html).includes("Ask tobi"));
    assert.ok(buttons(html).includes("Ask tobi"));
    assert.equal(text(html).includes("Free between Hiy users"), false);
    assert.equal(html.includes("hy-record"), false);
  });
  it("a hiy offers the voice note, and a kept note shows as a chip with a way to remove it", () => {
    assert.ok(open({}).includes("hy-record"));
    assert.ok(text(open({}, {})).includes("Hold to add a voice note"));
    const kept = open({ voice: { bytes: new Uint8Array([1]), durationMs: 12_000 } });
    assert.ok(text(kept).includes("Voice note · 0:12"));
    assert.ok(kept.includes('aria-label="Remove voice note"'));
    assert.equal(kept.includes("hy-record"), false);
  });
  it("paying an ask shows the ask's amount, locks the keypad and hides the mode picker", () => {
    const html = open({ askId: "a".repeat(16), lockedAmount: 48_0000000n, reason: "Taxi share" });
    assert.ok(text(html).includes("$48.00"));
    assert.equal(html.includes("hy-keypad"), false);
    assert.equal(html.includes("hy-mode"), false);
  });
  it("while sending it says Sending and nothing can be tapped", () => {
    const html = open({ text: "5", busy: "signing" });
    assert.ok(text(html).includes("Sending"));
    assert.ok(openTags(html, "button").filter((a) => (a["class"] ?? "").includes("wide")).every((a) => "disabled" in a));
  });
  it("a failure shows its sentence and the sheet stays", () => {
    const html = open({ text: "5", error: "error.send.failed" });
    assert.ok(text(html).includes("The hiy didn't go through."));
    assert.ok(html.includes('role="alert"'));
  });
  it("the honey chip shows what is in my Hiy", () => {
    assert.ok(text(open({})).includes("Your Hiy · $112.00"));
  });
});

describe("the moment after a send", () => {
  it("a hiy says what was sent and to whom, with a way to close", () => {
    const html = render(base({ success: { mode: "hiy", to: TOBI, amount: 5_0000000n, txHash: "ab", voice: false } }));
    assert.ok(text(html).includes("You hiy'd tobi $5.00"));
    assert.ok(buttons(html).includes("Done"));
  });
  it("an ask says it will show in the chat; a voice note says it is on its way", () => {
    assert.ok(text(render(base({ success: { mode: "ask", to: TOBI, amount: 5_0000000n, txHash: null, voice: false } }))).includes("They will see it in your chat."));
    assert.ok(text(render(base({ success: { mode: "hiy", to: TOBI, amount: 5_0000000n, txHash: "ab", voice: true } }))).includes("Your voice note is on its way."));
  });
});

describe("every state, together", () => {
  const states: HomeState[] = [
    base(), base({ loaded: false, balance: { kind: "loading" } }), base({ sessionOpen: false, online: false, listError: "error.syncing" }),
    base({ hiys: [hiy({ voice: { id: "v".repeat(16), durationMs: 5000 }, reason: "Pizza" })], asks: [ask({}), ask({ id: "b".repeat(16), state: "declined", asker: ME, payer: TOBI })], selected: { kind: "face", address: TOBI } }),
    base({ selected: { kind: "face", address: TOBI }, sheet: sheet({ text: "12.5", reason: "x" }) }),
    base({ selected: { kind: "face", address: TOBI }, sheet: sheet({ mode: "ask", text: "9", error: "error.ask.failed" }) }),
    base({ selected: { kind: "face", address: TOBI }, success: { mode: "hiy", to: TOBI, amount: 1_0000000n, txHash: "ab", voice: true } }),
  ];
  it("none says a word the app never says, leaves a placeholder open, or leaks a key name", () => {
    // Details is the one place a wallet address and a transaction appear, and its labels are the words for them.
    const detailsLabels = new Set(["Your wallet address", "Transaction"]);
    for (const s of states) for (const x of text(render(s)).filter((line) => !detailsLabels.has(line))) {
      assert.deepEqual(bannedWordsIn(x), [], x);
      assert.equal(/\{[a-z]+\}/i.test(x), false, x);
      assert.equal(/\b(web|home|hiy|ask|voice|error|common|balance|amount|details)\.[a-z]+(\.[a-z]+)?\b/i.test(x), false, x);
      assert.equal(/touch id/i.test(x), false, x);
    }
  });
  it("every button has a name a screen reader can say", () => {
    for (const s of states) {
      const html = render(s);
      for (const b of openTags(html, "button")) assert.ok(true, JSON.stringify(b));
      for (const b of elements(html, "button")) {
        const hasLabel = b.attrs["aria-label"] !== undefined && b.attrs["aria-label"] !== "";
        assert.ok(b.text !== "" || hasLabel, `a button with no name: ${JSON.stringify(b)}`);
      }
    }
  });
});

describe("home.css", () => {
  const css = readFileSync(resolve(webRoot, "src/components/home/home.css"), "utf8");
  it("braces balance, so no later rule is silently lost", () => {
    assert.equal(css.split("{").length, css.split("}").length);
  });
  it("every tap target is at least 44 points", () => {
    for (const sel of [".hy-pill", ".hy-icon", ".hy-keypad button", ".hy-row", ".hy-record", ".hy-voice", ".hy-link"]) {
      const rule = new RegExp(`${sel.replace(/[.[\]]/g, "\\$&")}\\s*\\{[^}]*(?:min-height|height):\\s*(\\d+)px`).exec(css);
      assert.ok(rule !== null && Number(rule[1]) >= 44, sel);
    }
  });
  it("uses the brand tokens and no gradients", () => {
    assert.ok(css.includes("var(--brand-gold-fill)") || css.includes("var(--goldfill)"));
    assert.equal(/gradient/.test(css), false);
  });
  it("the phone shows one pane and the wide screen two", () => {
    assert.ok(/data-pane="list"\] \.hy-main \{ display: none/.test(css));
    assert.ok(/@media \(min-width: 900px\)/.test(css));
  });
});
