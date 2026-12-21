import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toHex } from "../../../shared/core/src/index.ts";
import { HomeView } from "../src/components/home/HomeView.tsx";
import { noopActions } from "../src/components/home/noopActions.ts";
import { HomeController, hiyveFailureKey } from "../src/home/controller.ts";
import { DESIGN_SCREENS, SAMPLE_NOW, designState } from "../src/home/fixtures.ts";
import { billPaymentOf, billProgress, buildFaces, myShare } from "../src/home/threads.ts";
import { paidForLine } from "../src/home/preview.ts";
import type { AuthDigestVectors } from "../src/selfcheck/selfcheck.ts";
import { ActionError, VALIDITY_LEDGERS, WalletActions } from "../src/wallet/actions.ts";
import { memoryTextStore } from "../src/wallet/balance.ts";
import { dollarsToCents } from "../src/wallet/format.ts";
import { USDC_ID, VERIFIER_ID } from "../src/wallet/config.ts";
import { RelayError } from "../src/wallet/relayClient.ts";
import type { Bill, Hiyve } from "../src/wallet/social.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { copy, elements, repoRoot, visibleText } from "./helpers.ts";
import { FakeRelay, SoftwareAuthenticator } from "./wallet/fakes.ts";
import { FakeSocial } from "./wallet/fakeSocial.ts";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";

const vectors = JSON.parse(readFileSync(resolve(repoRoot, "docs/vectors/auth-digest.json"), "utf8")) as AuthDigestVectors;
const ME = "ME";
const TOBI = "CTOBI";
const KEMI = "CKEMI";

async function setup(opts: { me?: string } = {}) {
  const passkeys = new SoftwareAuthenticator();
  const made = await passkeys.create("Hiy");
  const social = new FakeSocial();
  social.tags.set("tobi", TOBI);
  social.tags.set("kemi", KEMI);
  const actions = new WalletActions({
    wallet: { credentialId: toHex(made.credentialId), publicKey: toHex(made.publicKey65), cAddress: opts.me ?? ME, deployed: true },
    passkeys, social, verify: verifyAssertion, usdc: USDC_ID, verifierId: VERIFIER_ID, now: () => 1_700_000_000_000,
  });
  social.prepareAnswer = () => ({ preparedId: "p", authEntryXdr: vectors.recordedAuthEntry.xdrRecordedBySimulation, latestLedger: vectors.signatureExpirationLedger - VALIDITY_LEDGERS, networkPassphrase: vectors.network.passphrase });
  const relay = new FakeRelay();
  let online = true;
  const home = new HomeController({ actions, relay, social, texts: memoryTextStore(), me: { address: opts.me ?? ME, tag: "dumto" }, online: () => online });
  return { home, social, setOnline: (v: boolean) => { online = v; } };
}

describe("starting a hiyve", () => {
  it("add people by tag, then make it; the new hiyve opens", async () => {
    const { home, social } = await setup();
    home.openNewHiyve();
    home.setHiyveName("Flat 4B");
    assert.equal(await home.addMember("@Tobi"), true);
    assert.equal(await home.addMember("kemi"), true);
    assert.deepEqual(home.state.newHiyve!.members.map((m) => m.tag), ["tobi", "kemi"]);
    assert.equal(await home.submitNewHiyve(), true);
    assert.equal(home.state.newHiyve, null);
    assert.equal(home.state.hiyves[0]!.name, "Flat 4B");
    assert.deepEqual(home.state.selected, { kind: "hiyve", id: home.state.hiyves[0]!.id });
    assert.equal(social.hiyveList[0]!.members.length, 3);
  });
  it("an unknown tag, a bad tag, a repeat, myself and offline each say why and add nobody", async () => {
    const { home, setOnline } = await setup();
    home.openNewHiyve();
    assert.equal(await home.addMember("nobody"), false);
    assert.equal(home.state.newHiyve!.error, "hiy.send.search.notFound");
    assert.equal(await home.addMember("no way"), false);
    assert.equal(await home.addMember("tobi"), true);
    assert.equal(await home.addMember("tobi"), false);
    assert.equal(home.state.newHiyve!.members.length, 1);
    home.openNewHiyve();
    (home as unknown as { d: { social: FakeSocial } }).d.social.tags.set("dumto", ME);
    assert.equal(await home.addMember("dumto"), false);
    assert.equal(home.state.newHiyve!.error, "hiy.send.amount.self");
    setOnline(false);
    assert.equal(await home.addMember("kemi"), false);
    assert.equal(home.state.newHiyve!.error, "hiy.send.search.offline");
  });
  it("cannot go past twelve people including me", async () => {
    const { home, social } = await setup();
    home.openNewHiyve();
    for (let i = 0; i < 11; i++) { social.tags.set(`friend${i}`, `CF${i}`); assert.equal(await home.addMember(`friend${i}`), true); }
    social.tags.set("onetoo", "CX");
    assert.equal(await home.addMember("onetoo"), false);
    assert.equal(home.state.newHiyve!.error, "error.hiyve.tooMany");
  });
  it("needs at least one other person", async () => {
    const { home, social } = await setup();
    home.openNewHiyve();
    assert.equal(await home.submitNewHiyve(), false);
    assert.equal(home.state.newHiyve!.error, "hiyve.start.empty");
    assert.equal(social.calls.includes("createHiyve"), false);
  });
  it("a refusal keeps the screen and the same key; removing a person works; cancelling leaves nothing", async () => {
    const { home, social } = await setup();
    home.openNewHiyve();
    await home.addMember("tobi");
    const key = home.state.newHiyve!.idempotencyKey;
    social.failWith = new RelayError(429, "limit_reached", "too many");
    assert.equal(await home.submitNewHiyve(), false);
    assert.equal(home.state.newHiyve!.error, "error.hiyve.tooMany");
    assert.equal(home.state.newHiyve!.idempotencyKey, key);
    home.removeMember(TOBI);
    assert.equal(home.state.newHiyve!.members.length, 0);
    home.closeNewHiyve();
    assert.equal(home.state.newHiyve, null);
  });
  it("failure keys", () => {
    assert.equal(hiyveFailureKey(new ActionError("cancelled", "x")), "error.hiyve.cancelled");
    assert.equal(hiyveFailureKey(new ActionError("offline", "x")), "error.offline");
    assert.equal(hiyveFailureKey(new ActionError("relay", "x", new RelayError(404, "not_found", "x"))), "error.hiyve.notFound");
    assert.equal(hiyveFailureKey(new Error("?")), "error.hiyve.failed");
  });
});

async function withHiyve() {
  const r = await setup();
  r.home.openNewHiyve();
  await r.home.addMember("tobi");
  await r.home.addMember("kemi");
  await r.home.submitNewHiyve();
  return { ...r, id: r.home.state.hiyves[0]!.id };
}

describe("sharing a bill", () => {
  it("title, total and people; the bill appears with its shares", async () => {
    const { home, social, id } = await withHiyve();
    home.openBill(id);
    home.setBillTitle("Internet");
    home.setBillTotal("60");
    assert.equal(home.billTotal(), 600_000_000n);
    assert.equal(await home.submitBill(), true);
    assert.equal(home.state.billSheet, null);
    assert.equal(home.state.bills[id]!.length, 1);
    assert.deepEqual(social.billRequests[0]!.request.owing, [TOBI, KEMI]);
    assert.equal(social.billRequests[0]!.request.total, 600_000_000n);
  });
  it("people can be taken out, and I can leave myself out", async () => {
    const { home, social, id } = await withHiyve();
    home.openBill(id);
    home.setBillTitle("Dinner"); home.setBillTotal("30");
    home.toggleOwing(KEMI);
    home.setIncludeMe(false);
    await home.submitBill();
    assert.deepEqual(social.billRequests[0]!.request.owing, [TOBI]);
    assert.equal(social.billRequests[0]!.request.includeMe, false);
  });
  it("rejects what cannot be a bill, before the relay hears of it", async () => {
    const { home, social, id } = await withHiyve();
    home.openBill(id);
    assert.equal(await home.submitBill(), false);
    home.setBillTitle("x");
    for (const bad of ["", "0", "0.00", "abc", "1.234"]) { home.setBillTotal(bad); assert.equal(home.billTotal() === null || bad === "1.234" ? true : false, true); }
    home.setBillTotal("1.234");
    assert.equal(home.billTotal(), null, "three decimals are not dollars and cents");
    home.setBillTotal("0.01");
    assert.equal(await home.submitBill(), false);
    assert.equal(home.state.billSheet!.error, "hiyve.bill.tooSmall");
    home.setBillTotal("10");
    home.toggleOwing(TOBI); home.toggleOwing(KEMI);
    assert.equal(await home.submitBill(), false);
    assert.equal(home.state.billSheet!.error, "hiyve.start.empty");
    assert.equal(social.calls.includes("createBill"), false);
  });
  it("typing keeps only digits and a point", async () => {
    const { home, id } = await withHiyve();
    home.openBill(id);
    home.setBillTotal("$4a8.5,0");
    assert.equal(home.state.billSheet!.total, "48.50");
  });
  it("paying a share opens a locked sheet that carries the bill and goes to whoever paid", async () => {
    const { home, social } = await setup({ me: vectors.inputs.transfer.from });
    social.billList = [];
    const bill: Bill = { id: "b".repeat(16), hiyveId: "h", creator: vectors.inputs.transfer.to, title: "Internet", total: 100_000_000n, state: "open", createdAt: 1, settledAt: null, shares: [{ address: vectors.inputs.transfer.from, amount: 25_000_000n, state: "unpaid", paidTxHash: null }] };
    home.payShare(bill);
    assert.equal(home.state.sheet!.billId, bill.id);
    assert.equal(home.sheetAmount(), 25_000_000n);
    assert.equal(home.state.sheet!.to, vectors.inputs.transfer.to);
    assert.equal(await home.submitSheet(), true);
    assert.equal(social.prepared[0]!.billId, bill.id);
  });
  it("I cannot pay a share I do not owe, one already paid, or my own bill", async () => {
    const { home } = await setup();
    const bill: Bill = { id: "b".repeat(16), hiyveId: "h", creator: TOBI, title: "x", total: 10n, state: "open", createdAt: 1, settledAt: null, shares: [{ address: ME, amount: 5n, state: "paid", paidTxHash: "z" }] };
    home.payShare(bill);
    assert.equal(home.state.sheet, null);
    home.payShare({ ...bill, shares: [{ address: KEMI, amount: 5n, state: "unpaid", paidTxHash: null }] });
    assert.equal(home.state.sheet, null);
    home.payShare({ ...bill, creator: ME, shares: [{ address: ME, amount: 5n, state: "unpaid", paidTxHash: null }] });
    assert.equal(home.state.sheet, null);
  });
});

describe("hiyves in the lists", () => {
  it("an unlocked refresh reads hiyves and bills", async () => {
    const { home, social, id } = await withHiyve();
    home.openBill(id); home.setBillTitle("Internet"); home.setBillTotal("60"); await home.submitBill();
    social.billList[0]!.shares[1]!.state = "paid";
    await home.refresh();
    assert.equal(home.state.hiyves.length, 1);
    assert.equal(home.state.bills[id]!.length, 1);
  });
  it("a share that turns paid is announced once; the first read announces nothing", async () => {
    const { home, social, id } = await withHiyve();
    const events: string[] = [];
    home.onEvent((e) => events.push(e.kind));
    home.openBill(id); home.setBillTitle("Internet"); home.setBillTotal("60"); await home.submitBill();
    await home.refresh();
    assert.deepEqual(events, []);
    const share = social.billList[0]!.shares.find((s) => s.address === TOBI)!;
    share.state = "paid"; share.paidTxHash = "cc".repeat(32);
    await home.refresh(); await home.refresh();
    assert.deepEqual(events, ["shareArrived"]);
  });
  it("a share marked paid without a transaction is not announced (honey waits for the chain)", async () => {
    const { home, social, id } = await withHiyve();
    const events: string[] = [];
    home.onEvent((e) => events.push(e.kind));
    home.openBill(id); home.setBillTitle("Internet"); home.setBillTotal("60"); await home.submitBill();
    await home.refresh();
    social.billList[0]!.shares.find((s) => s.address === TOBI)!.state = "paid";
    await home.refresh();
    assert.deepEqual(events, []);
  });
  it("opening a hiyve I am not in says so; the member picker lists the others and opens the right sheet", async () => {
    const { home, id } = await withHiyve();
    assert.equal(home.openHiyve("f".repeat(16)), false);
    assert.equal(home.state.notMember, true);
    assert.equal(home.openHiyve(id), true);
    assert.equal(home.state.notMember, false);
    home.openPicker(id, "ask");
    home.pickMember(KEMI);
    assert.equal(home.state.picker, null);
    assert.equal(home.state.sheet!.to, KEMI);
    assert.equal(home.state.sheet!.mode, "ask");
  });
});

const text = (html: string): string[] => visibleText(html);
function view(state = designState("hiyve")): string {
  const faces = buildFaces(state.me.address, state.hiys, state.asks);
  return renderToStaticMarkup(createElement(HomeView, { state, faces, nameOf: (a: string) => state.tags[a] ?? null, now: SAMPLE_NOW, actions: noopActions, voice: { recorder: "idle", problem: null, playing: null, loading: null }, soundOn: true, sheetAmount: 0n, sheetProblem: null }));
}

describe("hiyve screens", () => {
  it("the sidebar lists the hiyve with its progress, and Start a hiyve once unlocked", () => {
    const t = text(view(designState("list")));
    assert.ok(t.includes("Flat 4B"));
    assert.ok(t.includes("Hiyve · $30.00 of $60.00"));
    assert.ok(t.includes("Start a hiyve"));
  });
  it("the thread has the honeycomb of members, Share a bill, and each bill's progress", () => {
    const html = view(designState("hiyve"));
    assert.ok(html.includes("hy-honeycomb"));
    assert.ok(text(html).includes("Share a bill"));
    assert.ok(text(html).includes("Internet"));
    assert.ok(text(html).includes("$30.00 of $60.00 settled"));
    assert.equal(elements(html, "polygon").length >= 9, true);
  });
  it("honey only on the shares that are paid and confirmed", () => {
    const html = view(designState("hiyve"));
    assert.equal((html.match(/cell paid/g) ?? []).length, 2);
  });
  it("a person who owes sees Pay my share; the creator does not", () => {
    const state = designState("hiyve");
    const asTobi = { ...state, me: { address: state.hiys[1]!.from, tag: "tobi" } };
    const bill = state.bills[state.hiyves[0]!.id]![0]!;
    const unpaid = { ...state, me: { address: bill.shares[2]!.address, tag: "kemi" } };
    assert.ok(text(view(unpaid)).includes("Pay my $15.00"));
    assert.equal(text(view(state)).includes("Pay my $15.00"), false);
    assert.ok(text(view(asTobi)).includes("Paid ✓"));
  });
  it("a settled bill says everyone is in", () => {
    const state = designState("hiyve");
    const id = state.hiyves[0]!.id;
    const bill = state.bills[id]![0]!;
    const settled: Bill = { ...bill, state: "settled", settledAt: 5, shares: bill.shares.map((s) => ({ ...s, state: "paid", paidTxHash: "ab" })) };
    const t = text(view({ ...state, bills: { [id]: [settled] } }));
    assert.ok(t.includes("Sweet. Everyone's in."));
    assert.ok(t.includes("The Internet hiyve is settled. Nobody had to chase anybody."));
  });
  it("start a hiyve, share a bill and the member picker each render with their words", () => {
    const base = designState("hiyve");
    const hv: Hiyve = base.hiyves[0]!;
    const n = text(view({ ...base, newHiyve: { name: "", members: [{ address: "CX", tag: "tobi" }], error: null, busy: false, idempotencyKey: "k" } }));
    assert.ok(n.includes("What's this hiyve for?") || n.includes("Start a hiyve"));
    assert.ok(n.includes("@tobi"));
    assert.ok(n.includes("Open the hiyve"));
    const b = text(view({ ...base, billSheet: { hiyveId: hv.id, title: "", total: "", owing: [], includeMe: true, error: null, busy: false, idempotencyKey: "k" } }));
    assert.ok(b.includes("Share it"));
    assert.ok(b.includes("Who shares it?"));
    const p = text(view({ ...base, picker: { hiyveId: hv.id, mode: "hiy" } }));
    assert.ok(p.includes("Who in Flat 4B?"));
  });
  it("an invite to a hiyve the person is not in is explained", () => {
    assert.ok(text(view({ ...designState("list"), notMember: true })).some((x) => x.startsWith("You're not in this hiyve yet")));
  });
  it("every design screen renders with no banned word, no open placeholder", () => {
    // The Receive screen and the card details may use chain words; their copy keys say so (receive.outside.*, details.*).
    const labels = new Set(["Your wallet address", "Transaction", ...Object.entries(copy).filter(([k]) => k.startsWith("receive.outside.")).map(([, v]) => v.replace(/\{amount\}/, "$100.00"))]);
    for (const name of DESIGN_SCREENS) for (const x of text(view(designState(name))).filter((l) => !labels.has(l))) {
      assert.deepEqual(bannedWordsIn(x), [], `${name}: ${x}`);
      assert.equal(/\{[a-z]+\}/i.test(x), false, x);
    }
  });
});

describe("the person who made the bill (a bug found in testing)", () => {
  const CREATOR = "CCREATOR";
  const bill = (shares: Bill["shares"], state: Bill["state"] = "open"): Bill => ({ id: "b1", hiyveId: "h1", creator: CREATOR, title: "nepa", total: 10_0000000n, state, createdAt: 1, settledAt: null, shares });
  const third = 3_3333333n;

  it("their own share counts as paid from the start, even with no hiy to point to: 1 of 3 paid is $3.33 of $10.00", () => {
    const b = bill([
      { address: CREATOR, amount: 3_3333334n, state: "paid", paidTxHash: null },
      { address: "CA", amount: third, state: "unpaid", paidTxHash: null },
      { address: "CB", amount: third, state: "unpaid", paidTxHash: null },
    ]);
    const p = billProgress(b);
    assert.equal(p.collected, 3_3333334n);
    assert.deepEqual(p.paid, [CREATOR]);
    assert.equal(p.total, 10_0000000n);
  });

  it("the screenshot's bill: creator's share plus one member's paid share is two thirds, and the last member is still owed", () => {
    const b = bill([
      { address: CREATOR, amount: 3_3333334n, state: "paid", paidTxHash: null },
      { address: "CA", amount: third, state: "paid", paidTxHash: "aa".repeat(32) },
      { address: "CB", amount: third, state: "unpaid", paidTxHash: null },
    ]);
    const p = billProgress(b);
    assert.equal(p.collected, 6_6666667n);
    assert.deepEqual(p.paid.sort(), [CREATOR, "CA"].sort());
    assert.equal(myShare(b, CREATOR), null, "the creator owes nothing: there is no button to pay");
    assert.equal(myShare(b, "CB"), third);
  });

  it("someone else's 'paid' with no transaction is still not counted (honey needs the chain)", () => {
    const p = billProgress(bill([{ address: CREATOR, amount: 5_0000000n, state: "paid", paidTxHash: null }, { address: "CA", amount: 5_0000000n, state: "paid", paidTxHash: null }]));
    assert.equal(p.collected, 5_0000000n);
  });

  it("amounts in progress lines show cents: $3.33, never $3.3333333; a whole bill shows $10.00", () => {
    assert.equal(dollarsToCents(3_3333333n), "$3.33");
    assert.equal(dollarsToCents(6_6666667n), "$6.66");
    assert.equal(dollarsToCents(10_0000000n), "$10.00");
    assert.equal(dollarsToCents(0n), "$0.00");
  });
});

describe("a hiy that pays a share says what it was for", () => {
  const hv = { id: "h1", name: "money", creator: "CC", createdAt: 1, members: [] } as unknown as Hiyve;
  const b = { id: "b1", hiyveId: "h1", creator: "CC", title: "nepa", total: 10_0000000n, state: "open", createdAt: 1, settledAt: null, shares: [{ address: "CA", amount: 3_0000000n, state: "paid", paidTxHash: "aa".repeat(32) }] } as Bill;

  it("finds the bill by the transaction both the hiy and the share carry", () => {
    assert.deepEqual(billPaymentOf("aa".repeat(32), [hv], { h1: [b] }), { hiyveName: "money", title: "nepa" });
  });
  it("an ordinary hiy, a missing hash and an empty hash are not a bill payment", () => {
    assert.equal(billPaymentOf("bb".repeat(32), [hv], { h1: [b] }), null);
    assert.equal(billPaymentOf(null, [hv], { h1: [b] }), null);
    assert.equal(billPaymentOf("", [hv], { h1: [b] }), null);
    assert.equal(billPaymentOf("aa".repeat(32), [], {}), null);
  });
  it("the words: You hiy'd money for nepa; and mawuli hiy'd you for nepa", () => {
    assert.equal(paidForLine(true, "mawuli", { hiyveName: "money", title: "nepa" }), "You hiy'd money for nepa");
    assert.equal(paidForLine(false, "mawuli", { hiyveName: "money", title: "nepa" }), "mawuli hiy'd you for nepa");
  });
});
