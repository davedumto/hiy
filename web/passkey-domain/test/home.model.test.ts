import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parse, press, problem, type Key } from "../src/home/amount.ts";
import { askStatusKey, asksForMe, billProgress, buildFaces, hiyStatus, hiyveMembersExcept, hiyvePreview, myShare, type AskItem, type HiyItem } from "../src/home/threads.ts";
import type { Ask, Bill, DirectHiy, Hiyve } from "../src/wallet/social.ts";

const ME = "CME";
const TOBI = "CTOBI";
const AMA = "CAMA";

const hiy = (over: Partial<DirectHiy>): DirectHiy => ({ preparedId: "h1", from: ME, to: TOBI, amount: 5_0000000n, reason: "", state: "success", txHash: "ab", createdAt: 1_000_000, askId: null, voice: null, ...over });
const ask = (over: Partial<Ask>): Ask => ({ id: "a1", asker: ME, payer: TOBI, amount: 12_0000000n, reason: "", state: "open", createdAt: 1000, updatedAt: 1000, paidTxHash: null, ...over });

describe("faces", () => {
  it("groups by the other wallet, for hiys I sent and received and asks both ways", () => {
    const faces = buildFaces(ME, [hiy({ preparedId: "1" }), hiy({ preparedId: "2", from: TOBI, to: ME, createdAt: 2_000_000 }), hiy({ preparedId: "3", to: AMA, createdAt: 500 })], [ask({ id: "x", asker: AMA, payer: ME, createdAt: 9 })]);
    assert.deepEqual(faces.map((f) => f.address).sort(), [AMA, TOBI]);
    assert.equal(faces.find((f) => f.address === TOBI)!.items.length, 2);
    assert.equal(faces.find((f) => f.address === AMA)!.items.length, 2);
  });

  it("puts the face with the most recent activity first, and a thread's items oldest first", () => {
    const faces = buildFaces(ME, [hiy({ preparedId: "old", to: AMA, createdAt: 1000 }), hiy({ preparedId: "a", createdAt: 5000 }), hiy({ preparedId: "b", createdAt: 3000 })], []);
    assert.deepEqual(faces.map((f) => f.address), [TOBI, AMA]);
    assert.deepEqual(faces[0]!.items.map((i) => i.id), ["b", "a"]);
  });

  it("an ask's seconds are brought to milliseconds so it sorts against a hiy", () => {
    const faces = buildFaces(ME, [hiy({ createdAt: 1_500_000 })], [ask({ createdAt: 2000, updatedAt: 2000 })]);
    assert.deepEqual(faces[0]!.items.map((i) => i.kind), ["hiy", "ask"]);
    assert.equal(faces[0]!.items[1]!.atMs, 2_000_000);
  });

  it("a face is as recent as the latest change to an ask, not only its creation", () => {
    const faces = buildFaces(ME, [hiy({ to: AMA, createdAt: 5_000_000 })], [ask({ createdAt: 100, updatedAt: 9000 })]);
    assert.equal(faces[0]!.address, TOBI);
  });

  it("the same hiy or ask listed twice shows once", () => {
    const faces = buildFaces(ME, [hiy({}), hiy({})], [ask({}), ask({})]);
    assert.equal(faces[0]!.items.length, 2);
  });

  it("nothing in, nothing out", () => assert.deepEqual(buildFaces(ME, [], []), []));

  it("a hiy to myself is one face, mine", () => {
    const faces = buildFaces(ME, [hiy({ to: ME })], []);
    assert.equal(faces[0]!.address, ME);
  });

  it("ties break by address so the order never flickers", () => {
    const faces = buildFaces(ME, [hiy({ preparedId: "1", to: "CB", createdAt: 7 }), hiy({ preparedId: "2", to: "CA", createdAt: 7 })], []);
    assert.deepEqual(faces.map((f) => f.address), ["CA", "CB"]);
  });
});

describe("hiy and ask states", () => {
  const item = (h: DirectHiy, mine: boolean): HiyItem => ({ kind: "hiy", id: h.preparedId, atMs: 1, mine, hiy: h });
  it("a hiy the network has not confirmed is sending; confirmed is sent or received by side", () => {
    assert.equal(hiyStatus(item(hiy({ state: "pending" }), true)), "sending");
    assert.equal(hiyStatus(item(hiy({}), true)), "sent");
    assert.equal(hiyStatus(item(hiy({}), false)), "received");
  });

  it("each ask state has its own words, by side", () => {
    const a = (state: Ask["state"], mine: boolean): AskItem => ({ kind: "ask", id: "a", atMs: 1, mine, ask: ask({ state }) });
    assert.equal(askStatusKey(a("open", true)), "ask.status.open");
    assert.equal(askStatusKey(a("paid", false)), "ask.status.paid");
    assert.equal(askStatusKey(a("declined", true)), "ask.status.declinedMine");
    assert.equal(askStatusKey(a("declined", false)), "ask.status.declinedTheirs");
    assert.equal(askStatusKey(a("cancelled", true)), "ask.status.cancelledMine");
    assert.equal(askStatusKey(a("cancelled", false)), "ask.status.cancelledTheirs");
  });

  it("only open asks addressed to me wait for me", () => {
    const list = [ask({ id: "1", payer: ME, asker: TOBI }), ask({ id: "2", payer: ME, asker: TOBI, state: "paid" }), ask({ id: "3" })];
    assert.deepEqual(asksForMe(ME, list).map((a) => a.id), ["1"]);
  });
});

const bill = (over: Partial<Bill> = {}): Bill => ({
  id: "b", hiyveId: "h", creator: ME, title: "dinner", total: 300n, state: "open", createdAt: 5, settledAt: null,
  shares: [{ address: ME, amount: 100n, state: "paid", paidTxHash: "x" }, { address: TOBI, amount: 100n, state: "unpaid", paidTxHash: null }, { address: AMA, amount: 100n, state: "paid", paidTxHash: "y" }], ...over,
});

describe("bills and the honeycomb", () => {
  it("honey is only for shares paid and confirmed on chain", () => {
    const p = billProgress(bill());
    assert.deepEqual(p.paid, [ME, AMA]);
    assert.equal(p.collected, 200n);
    assert.equal(p.total, 300n);
    assert.equal(p.settled, false);
  });

  it("a share marked paid with no transaction hash is not honey", () => {
    const b = bill({ shares: [{ address: TOBI, amount: 100n, state: "paid", paidTxHash: null }] });
    assert.deepEqual(billProgress(b).paid, []);
    assert.equal(billProgress(b).collected, 0n);
  });

  it("a settled bill says so", () => assert.equal(billProgress(bill({ state: "settled" })).settled, true));

  it("my share is what I still owe, and nothing once paid or when I owe nothing", () => {
    assert.equal(myShare(bill(), TOBI), 100n);
    assert.equal(myShare(bill(), ME), null);
    assert.equal(myShare(bill(), "CNOBODY"), null);
  });

  it("the sidebar line follows the latest bill", () => {
    assert.deepEqual(hiyvePreview([]), { settled: 0n, total: 0n });
    assert.deepEqual(hiyvePreview([bill({ id: "old", createdAt: 1, shares: [{ address: ME, amount: 9n, state: "paid", paidTxHash: "z" }] }), bill()]), { settled: 200n, total: 300n });
  });

  it("members other than me", () => {
    const hv: Hiyve = { id: "h", name: "x", creator: ME, createdAt: 1, members: [{ address: ME, joinedAt: 1 }, { address: TOBI, joinedAt: 1 }] };
    assert.deepEqual(hiyveMembersExcept(hv, ME), [TOBI]);
  });
});

describe("typing an amount", () => {
  const type = (...keys: Key[]): string => keys.reduce((text, key) => press(text, key), "");

  it("builds dollars and cents, two decimals at most", () => {
    assert.equal(type("1", "2", ".", "5"), "12.5");
    assert.equal(type("1", ".", "2", "5", "9"), "1.25");
  });
  it("a point first is 0., a second point does nothing", () => {
    assert.equal(type("."), "0.");
    assert.equal(type("1", ".", "."), "1.");
  });
  it("no leading zeros, and 0 stays 0", () => {
    assert.equal(type("0", "0", "0"), "0");
    assert.equal(type("0", "7"), "7");
    assert.equal(type("0", ".", "0", "5"), "0.05");
  });
  it("backspace removes one character and does nothing on empty", () => {
    assert.equal(type("1", "2", "back"), "1");
    assert.equal(type("back"), "");
  });
  it("stops at nine digits before the point, so a number never overflows", () => {
    assert.equal(type(...Array<Key>(12).fill("9")), "999999999");
    assert.ok(parse("999999999.99") < 2n ** 63n);
  });
  it("parses to base units with no rounding", () => {
    assert.equal(parse("12.5"), 125_000_000n);
    assert.equal(parse("0.05"), 500_000n);
    assert.equal(parse("7."), 70_000_000n);
    assert.equal(parse(""), 0n);
    assert.equal(parse("."), 0n);
    assert.equal(parse("0"), 0n);
  });
  it("a hiy over the balance is stopped; an ask is not", () => {
    assert.equal(problem({ amount: 11n, balance: 10n, mode: "hiy", self: false }), "insufficient");
    assert.equal(problem({ amount: 10n, balance: 10n, mode: "hiy", self: false }), null);
    assert.equal(problem({ amount: 11n, balance: 10n, mode: "ask", self: false }), null);
  });
  it("zero, and one's own Hiy, are stopped; an unknown balance does not block", () => {
    assert.equal(problem({ amount: 0n, balance: 10n, mode: "hiy", self: false }), "zero");
    assert.equal(problem({ amount: 5n, balance: 10n, mode: "hiy", self: true }), "self");
    assert.equal(problem({ amount: 5n, balance: null, mode: "hiy", self: false }), null);
  });
});
