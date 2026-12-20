import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initialOf, itemLine, previewText, shortTime, tintIndex } from "../src/home/preview.ts";
import type { AskItem, Face, HiyItem } from "../src/home/threads.ts";
import type { Ask, DirectHiy } from "../src/wallet/social.ts";

const hiy = (over: Partial<DirectHiy>): DirectHiy => ({ preparedId: "h", from: "ME", to: "T", amount: 12_0000000n, reason: "", state: "success", txHash: null, createdAt: 1, askId: null, voice: null, ...over });
const hiyItem = (h: DirectHiy, mine: boolean): HiyItem => ({ kind: "hiy", id: h.preparedId, atMs: 1, mine, hiy: h });
const askItem = (mine: boolean): AskItem => ({ kind: "ask", id: "a", atMs: 1, mine, ask: { id: "a", asker: "x", payer: "y", amount: 48_0000000n, reason: "", state: "open", createdAt: 1, updatedAt: 1, paidTxHash: null } as Ask });

describe("the line under a name", () => {
  it("says it in the card's words, from my side", () => {
    assert.equal(itemLine(hiyItem(hiy({}), true), "Tobi"), "You hiy'd Tobi $12.00");
    assert.equal(itemLine(hiyItem(hiy({}), false), "Tobi"), "Tobi hiy'd you $12.00");
    assert.equal(itemLine(askItem(true), "Tobi"), "You asked $48.00");
    assert.equal(itemLine(askItem(false), "Tobi"), "Tobi asked you for $48.00");
  });
  it("a voice note shows its length", () => {
    assert.equal(itemLine(hiyItem(hiy({ voice: { id: "v", durationMs: 12_000 } }), false), "Tobi"), "Voice note (0:12)");
  });
  it("an empty thread says so", () => {
    const face: Face = { address: "T", items: [], lastAtMs: 0 };
    assert.equal(previewText(face, "Tobi"), "No messages yet");
  });
  it("the preview is the latest item", () => {
    const face: Face = { address: "T", items: [hiyItem(hiy({ preparedId: "1" }), true), askItem(false)], lastAtMs: 2 };
    assert.equal(previewText(face, "Tobi"), "Tobi asked you for $48.00");
  });
});

describe("short times", () => {
  const tz = "UTC";
  const now = Date.parse("2026-12-20T15:00:00Z");
  it("today is the clock, yesterday is a word, this week is the weekday, older is the date", () => {
    assert.equal(shortTime(Date.parse("2026-12-20T09:14:00Z"), now, "en-GB", tz), "09:14");
    assert.equal(shortTime(Date.parse("2026-12-19T23:59:00Z"), now, "en-GB", tz), "Yesterday");
    assert.equal(shortTime(Date.parse("2026-12-16T10:00:00Z"), now, "en-US", tz), "Wed");
    assert.equal(shortTime(Date.parse("2026-11-02T10:00:00Z"), now, "en-US", tz), "Nov 2");
  });
  it("a face with no time yet shows none", () => {
    assert.equal(shortTime(0, now), "");
    assert.equal(shortTime(Number.MAX_SAFE_INTEGER, now), "");
  });
  it("midnight is the day boundary, not 24 hours", () => {
    assert.equal(shortTime(Date.parse("2026-12-20T00:00:00Z"), Date.parse("2026-12-20T00:05:00Z"), "en-GB", tz), "00:00");
    assert.equal(shortTime(Date.parse("2026-12-19T23:59:59Z"), Date.parse("2026-12-20T00:00:01Z"), "en-GB", tz), "Yesterday");
  });
});

describe("avatars", () => {
  it("the letter comes from the tag, and a person with no known tag is a question mark", () => {
    assert.equal(initialOf("tobi"), "T");
    assert.equal(initialOf(null), "?");
    assert.equal(initialOf(""), "?");
  });
  it("the same address always gets the same tint, inside the range", () => {
    assert.equal(tintIndex("CABC", 6), tintIndex("CABC", 6));
    for (const a of ["C1", "C2", "CZZZ", ""]) assert.ok(tintIndex(a, 6) >= 0 && tintIndex(a, 6) < 6);
  });
});
