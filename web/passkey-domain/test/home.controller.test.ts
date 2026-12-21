import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { toHex } from "../../../shared/core/src/index.ts";
import { HomeController, PICTURE_REFRESH_MS, failureKey, type HomeEvent } from "../src/home/controller.ts";
import type { AuthDigestVectors } from "../src/selfcheck/selfcheck.ts";
import { ActionError, VALIDITY_LEDGERS, WalletActions } from "../src/wallet/actions.ts";
import { memoryTextStore } from "../src/wallet/balance.ts";
import { USDC_ID, VERIFIER_ID } from "../src/wallet/config.ts";
import { RelayError } from "../src/wallet/relayClient.ts";
import type { Ask, DirectHiy } from "../src/wallet/social.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { PasskeyError } from "../src/wallet/webauthn.ts";
import { repoRoot } from "./helpers.ts";
import { FakeRelay, SoftwareAuthenticator } from "./wallet/fakes.ts";
import { FakeSocial } from "./wallet/fakeSocial.ts";

const vectors = JSON.parse(readFileSync(resolve(repoRoot, "docs/vectors/auth-digest.json"), "utf8")) as AuthDigestVectors;
const ME = vectors.inputs.transfer.from;
const FRIEND = vectors.inputs.transfer.to;
const OTHER = "CDRSFLDLYM2GGJM7MQ5T5D6MG2QJ6QVQQPJSDAVJ524J3PPTAR2Y6VJL";

async function setup() {
  const passkeys = new SoftwareAuthenticator();
  const made = await passkeys.create("Hiy");
  const social = new FakeSocial();
  social.prepareAnswer = () => ({ preparedId: "prep-1", authEntryXdr: vectors.recordedAuthEntry.xdrRecordedBySimulation, latestLedger: vectors.signatureExpirationLedger - VALIDITY_LEDGERS, networkPassphrase: vectors.network.passphrase });
  const relay = new FakeRelay();
  relay.balances.set(ME, 100_0000000n);
  relay.tags.set(FRIEND, "hiy_friend");
  let online = true;
  const clock = { t: 1_000_000 };
  const actions = new WalletActions({
    wallet: { credentialId: toHex(made.credentialId), publicKey: toHex(made.publicKey65), cAddress: ME, deployed: true },
    passkeys, social, verify: verifyAssertion, usdc: USDC_ID, verifierId: VERIFIER_ID, now: () => 1_700_000_000_000,
  });
  const home = new HomeController({ actions, relay, social, texts: memoryTextStore(), me: { address: ME, tag: "dumto" }, online: () => online, now: () => clock.t });
  const events: HomeEvent[] = [];
  home.onEvent((e) => events.push(e));
  return { home, actions, social, relay, passkeys, events, clock, setOnline: (v: boolean) => { online = v; } };
}

const hiy = (over: Partial<DirectHiy>): DirectHiy => ({ preparedId: "h1", from: ME, to: FRIEND, amount: 25_000_000n, reason: "", state: "success", txHash: "ab", createdAt: 1_700_000_000_000, askId: null, voice: null, ...over });
const ask = (over: Partial<Ask>): Ask => ({ id: "a".repeat(16), asker: FRIEND, payer: ME, amount: 12_0000000n, reason: "coffee", state: "open", createdAt: 1_700_000_000, updatedAt: 1_700_000_000, paidTxHash: null, ...over });
const type = (home: HomeController, text: string): void => { for (const ch of text) home.key(ch === "." ? "." : (ch as "0")); };

describe("reading", () => {
  it("reads the balance and hiys, finds tags, and builds faces", async () => {
    const { home, social } = await setup();
    social.hiyList = [hiy({ preparedId: "1" }), hiy({ preparedId: "2", from: FRIEND, to: ME, createdAt: 1_700_000_005_000 })];
    await home.refresh();
    assert.equal(home.state.loaded, true);
    assert.equal(home.state.balance.kind, "fresh");
    assert.equal(home.faces().length, 1);
    assert.equal(home.faces()[0]!.items.length, 2);
    assert.equal(home.nameOf(FRIEND), "hiy_friend");
    assert.equal(home.nameOf(ME), "dumto");
  });

  it("does not ask the passkey for anything just to read hiys, and shows no asks until unlocked", async () => {
    const { home, passkeys, social } = await setup();
    await home.refresh();
    assert.equal(passkeys.calls.filter((c) => c.startsWith("assert")).length, 0);
    assert.equal(home.state.sessionOpen, false);
    assert.equal(social.calls.includes("asks"), false);
  });

  it("unlock opens one session, then asks appear", async () => {
    const { home, social } = await setup();
    social.askList = [ask({})];
    await home.unlock();
    assert.equal(home.state.sessionOpen, true);
    assert.equal(home.state.asks.length, 1);
    await home.refresh();
    assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
  });

  it("closing the unlock prompt is quiet", async () => {
    const { home, passkeys } = await setup();
    passkeys.failNext = new PasskeyError("cancelled", "closed");
    await home.unlock();
    assert.equal(home.state.sessionOpen, false);
    assert.equal(home.state.listError, null);
  });

  it("a hiy that arrives after the first read is announced once; the first read announces nothing", async () => {
    const { home, social, events } = await setup();
    social.hiyList = [hiy({ preparedId: "old", from: FRIEND, to: ME })];
    await home.refresh();
    assert.equal(events.length, 0);
    social.hiyList = [...social.hiyList, hiy({ preparedId: "new", from: FRIEND, to: ME })];
    await home.refresh();
    await home.refresh();
    assert.deepEqual(events.map((e) => e.kind), ["received"]);
  });

  it("a hiy I sent, or one still pending, is not announced as received", async () => {
    const { home, social, events } = await setup();
    await home.refresh();
    social.hiyList = [hiy({ preparedId: "mine" }), hiy({ preparedId: "pending", from: FRIEND, to: ME, state: "pending" })];
    await home.refresh();
    assert.equal(events.length, 0);
  });

  it("a new ask for me after unlock is announced; my own asks are not", async () => {
    const { home, social, events } = await setup();
    await home.unlock();
    social.askList = [ask({ id: "1".repeat(16) }), ask({ id: "2".repeat(16), asker: ME, payer: FRIEND })];
    await home.refresh();
    assert.deepEqual(events.map((e) => e.kind), ["askArrived"]);
  });

  it("a failed read keeps what was shown and says so; offline is its own sentence", async () => {
    const { home, social } = await setup();
    social.hiyList = [hiy({})];
    await home.refresh();
    social.failWith = new RelayError(500, "unknown", "boom");
    await home.refresh();
    assert.equal(home.state.hiys.length, 1);
    assert.equal(home.state.listError, "error.syncing");
    social.failWith = new RelayError(0, "network_error", "down");
    await home.refresh();
    assert.equal(home.state.listError, "error.offline");
    await home.refresh();
    assert.equal(home.state.listError, null);
  });

  it("two refreshes at once share one read", async () => {
    const { home, social } = await setup();
    await Promise.all([home.refresh(), home.refresh(), home.refresh()]);
    assert.equal(social.calls.filter((c) => c === "hiys").length, 1);
  });
});

describe("finding someone by tag", () => {
  it("opens a thread with them even before there is a hiy", async () => {
    const { home, social } = await setup();
    social.tags.set("hiy_friend", FRIEND);
    assert.equal(await home.find(" @Hiy_Friend "), true);
    assert.deepEqual(home.state.selected, { kind: "face", address: FRIEND });
    assert.equal(home.faces()[0]!.address, FRIEND);
    assert.equal(home.nameOf(FRIEND), "hiy_friend");
  });
  it("says so when nobody has that tag, when it is not a tag, and when offline", async () => {
    const { home, setOnline } = await setup();
    assert.equal(await home.find("nobody"), false);
    assert.equal(home.state.finder.error, "hiy.send.search.notFound");
    assert.equal(await home.find("no way!"), false);
    assert.equal(home.state.finder.error, "hiy.send.search.notFound");
    setOnline(false);
    assert.equal(await home.find("nobody"), false);
    assert.equal(home.state.finder.error, "hiy.send.search.offline");
  });
});

describe("the amount sheet", () => {
  it("a hiy: type, add a note, send; the sheet closes and the success carries the amount", async () => {
    const { home, social, events } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    home.setReason("  pizza  ");
    assert.equal(home.sheetAmount(), 25_000_000n);
    assert.equal(await home.submitSheet(), true);
    assert.equal(home.state.sheet, null);
    assert.equal(home.state.success!.amount, 25_000_000n);
    assert.equal(home.state.success!.txHash, "cd".repeat(32));
    assert.equal(social.prepared[0]!.reason, "pizza");
    assert.equal(events.at(-1)!.kind, "sent");
  });

  it("with a voice note: the note goes up first and the hiy carries its id", async () => {
    const { home, social } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    home.setVoice({ bytes: new Uint8Array([1, 2, 3]), durationMs: 1500 });
    assert.equal(await home.submitSheet(), true);
    assert.equal(social.calls.indexOf("uploadVoice") < social.calls.indexOf("prepareHiy"), true);
    assert.equal(social.prepared[0]!.voiceId, "b".repeat(16));
    assert.equal(home.state.success!.voice, true);
  });

  it("a voice note that cannot be sent stops the hiy, says so, and moves no money", async () => {
    const { home, social } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    home.setVoice({ bytes: new Uint8Array([1]), durationMs: 1000 });
    await home.unlock();
    social.failWith = new RelayError(413, "too_large", "big");
    assert.equal(await home.submitSheet(), false);
    assert.equal(home.state.sheet!.error, "voice.error.send");
    assert.equal(home.state.sheet!.busy, "idle");
    assert.equal(social.prepared.length, 0);
  });

  it("more than the balance, zero, and my own Hiy are all stopped before anything is asked", async () => {
    const { home, social, passkeys } = await setup();
    await home.refresh();
    home.openSheet(FRIEND, "hiy");
    assert.equal(home.sheetProblem(), "zero");
    type(home, "100.01");
    assert.equal(home.sheetProblem(), "insufficient");
    assert.equal(await home.submitSheet(), false);
    home.closeSheet();
    home.openSheet(ME, "hiy");
    type(home, "1");
    assert.equal(home.sheetProblem(), "self");
    assert.equal(await home.submitSheet(), false);
    assert.equal(social.calls.includes("prepareHiy"), false);
    assert.equal(passkeys.calls.filter((c) => c.startsWith("assert")).length, 0);
  });

  it("an ask can be for more than I have", async () => {
    const { home } = await setup();
    await home.refresh();
    home.openSheet(FRIEND, "ask");
    type(home, "500");
    assert.equal(home.sheetProblem(), null);
    assert.equal(await home.submitSheet(), true);
    assert.equal(home.state.asks.length, 1);
    assert.equal(home.state.success!.mode, "ask");
  });

  it("offline keeps the sheet open with the offline sentence and sends nothing", async () => {
    const { home, social, setOnline } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    setOnline(false);
    assert.equal(await home.submitSheet(), false);
    assert.equal(home.state.sheet!.error, "error.offline.thread");
    assert.deepEqual(social.calls, []);
  });

  it("closing the passkey prompt keeps the sheet and says nothing; a retry uses the same idempotency key", async () => {
    const { home, social, passkeys } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    passkeys.failNext = new PasskeyError("cancelled", "closed");
    assert.equal(await home.submitSheet(), false);
    assert.equal(home.state.sheet!.error, null);
    assert.equal(home.state.sheet!.busy, "idle");
    assert.equal(await home.submitSheet(), true);
    assert.equal(social.prepared.length, 2);
    assert.equal(social.prepared[0]!.idempotencyKey, social.prepared[1]!.idempotencyKey, "a retry is the same hiy to the relay, so it can never send twice");
    assert.equal(social.submitted.length, 1, "only the second try was submitted");
  });

  it("a relay refusal is shown by its code and the sheet stays for another try with the same key", async () => {
    const { home, social } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    const key = home.state.sheet!.idempotencyKey;
    social.failWith = new RelayError(422, "insufficient_balance", "no");
    assert.equal(await home.submitSheet(), false);
    assert.equal(home.state.sheet!.error, "error.send.insufficient");
    assert.equal(home.state.sheet!.idempotencyKey, key);
  });

  it("the keypad is locked while sending and when the amount is an ask's", async () => {
    const { home } = await setup();
    home.payAsk(ask({ amount: 25_000_000n }));
    type(home, "9");
    assert.equal(home.sheetAmount(), 25_000_000n);
    assert.equal(home.state.sheet!.text, "");
    assert.equal(home.state.sheet!.askId, "a".repeat(16));
    assert.equal(home.state.sheet!.reason, "coffee");
  });

  it("paying an ask sends the hiy with the ask's id, to the asker, for the ask's amount", async () => {
    const { home, social } = await setup();
    home.payAsk(ask({ amount: 25_000_000n }));
    assert.equal(await home.submitSheet(), true);
    assert.equal(social.prepared[0]!.askId, "a".repeat(16));
    assert.equal(social.prepared[0]!.to, FRIEND);
    assert.equal(social.prepared[0]!.amount, 25_000_000n);
  });

  it("the mode switch is not offered while paying an ask, and an ask never carries a voice note", async () => {
    const { home } = await setup();
    home.payAsk(ask({}));
    home.setMode("ask");
    assert.equal(home.state.sheet!.mode, "hiy");
    home.closeSheet();
    home.openSheet(FRIEND, "hiy");
    home.setVoice({ bytes: new Uint8Array([1]), durationMs: 900 });
    home.setMode("ask");
    assert.equal(home.state.sheet!.voice, null);
  });

  it("the note is cut at 280 characters", async () => {
    const { home } = await setup();
    home.openSheet(FRIEND, "hiy");
    home.setReason("x".repeat(400));
    assert.equal(home.state.sheet!.reason.length, 280);
  });

  it("while a send is in progress the sheet cannot be closed or sent twice", async () => {
    const { home, social } = await setup();
    home.openSheet(FRIEND, "hiy");
    type(home, "2.5");
    const first = home.submitSheet();
    home.closeSheet();
    assert.notEqual(home.state.sheet, null);
    const second = await home.submitSheet();
    assert.equal(second, false);
    assert.equal(await first, true);
    assert.equal(social.prepared.length, 1);
  });
});

describe("asks in a thread", () => {
  it("declining and cancelling update the ask in place; a failure keeps the list and says so", async () => {
    const { home, social } = await setup();
    social.askList = [ask({})];
    await home.unlock();
    await home.declineAsk(home.state.asks[0]!);
    assert.equal(home.state.asks[0]!.state, "declined");
    social.failWith = new RelayError(409, "conflict", "closed");
    await home.cancelAsk(home.state.asks[0]!);
    assert.equal(home.state.listError, "error.ask.failed");
    assert.deepEqual(home.state.working, []);
  });
});

describe("failure sentences", () => {
  it("each kind of failure has words, and a closed prompt has none", () => {
    assert.equal(failureKey(new ActionError("cancelled", "x")), null);
    assert.equal(failureKey(new ActionError("guard", "x")), "error.send.mismatch");
    assert.equal(failureKey(new ActionError("signature", "x")), "error.send.notYou");
    assert.equal(failureKey(new ActionError("offline", "x")), "error.offline.thread");
    assert.equal(failureKey(new ActionError("offline", "x"), "ask"), "error.offline");
    assert.equal(failureKey(new ActionError("relay", "x", new RelayError(429, "rate_limited", "x"))), "error.generic");
    assert.equal(failureKey(new ActionError("relay", "x", new RelayError(400, "other", "x")), "ask"), "error.ask.failed");
    assert.equal(failureKey(new Error("surprise")), "error.generic");
  });
});

describe("my own picture", () => {
  const made = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 0xff, 0xd9]);
  const madeUrl = "data:image/jpeg;base64," + Buffer.from(made).toString("base64");
  const file = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

  async function mine(encode: (f: Blob) => Promise<Uint8Array> = async () => made) {
    const s = await setup();
    s.social.self = ME;
    const home = new HomeController({ actions: s.actions, relay: s.relay, social: s.social, texts: memoryTextStore(), me: { address: ME, tag: "dumto" }, online: () => true, now: () => s.clock.t, encodePicture: encode });
    return { ...s, home };
  }

  it("a chosen picture is made small, sent, and on my face at once", async () => {
    const seen: Blob[] = [];
    const { home, social } = await mine(async (f) => { seen.push(f); return made; });
    await home.choosePicture(file);
    assert.equal(seen[0], file);
    assert.deepEqual([...social.avatars.get(ME)!], [...made]);
    assert.equal(home.state.pictures[ME], madeUrl);
    assert.deepEqual(home.state.picture, { kind: "idle" });
  });

  it("is not asked for again from the relay straight after it was sent", async () => {
    const { home, social } = await mine();
    await home.unlock();
    await home.choosePicture(file);
    social.avatars.delete(ME);
    await home.refresh();
    assert.equal(home.state.pictures[ME], madeUrl, "set a moment ago, so the next read leaves it");
  });

  it("removing it deletes it on the relay and the face goes back to the letter", async () => {
    const { home, social } = await mine();
    await home.choosePicture(file);
    await home.removePicture();
    assert.equal(social.avatars.has(ME), false);
    assert.equal(ME in home.state.pictures, false);
    assert.deepEqual(home.state.picture, { kind: "idle" });
  });

  it("a file the browser cannot use says so in one sentence and sends nothing", async () => {
    const { PictureError } = await import("../src/wallet/picture.ts");
    const { home, social } = await mine(async () => { throw new PictureError("notPicture"); });
    await home.choosePicture(file);
    assert.deepEqual(home.state.picture, { kind: "failed", key: "settings.picture.notPicture" });
    assert.equal(social.calls.includes("uploadAvatar"), false);
    assert.equal(ME in home.state.pictures, false);
  });

  it("a refused upload keeps the old picture and says it could not be changed", async () => {
    const { home, social } = await mine();
    await home.choosePicture(file);
    social.failWith = new RelayError(500, "internal", "down");
    await home.choosePicture(new Blob([new Uint8Array([9])], { type: "image/png" }));
    assert.deepEqual(home.state.picture, { kind: "failed", key: "settings.picture.failed" });
    assert.equal(home.state.pictures[ME], madeUrl);
  });

  it("a failed delete keeps the picture", async () => {
    const { home, social } = await mine();
    await home.choosePicture(file);
    await home.unlock();
    social.failWith = new RelayError(500, "internal", "down");
    await home.removePicture();
    assert.equal(home.state.picture.kind, "failed");
    assert.equal(home.state.pictures[ME], madeUrl);
    assert.equal(social.avatars.has(ME), true);
  });

  it("one change at a time", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    let encoded = 0;
    const { home } = await mine(async () => { encoded++; await gate; return made; });
    const first = home.choosePicture(file);
    await home.choosePicture(file);
    assert.equal(home.state.picture.kind, "saving");
    release();
    await first;
    assert.equal(encoded, 1);
  });

  it("closing the screen clears an old problem, but not while saving", async () => {
    const { PictureError } = await import("../src/wallet/picture.ts");
    const { home } = await mine(async () => { throw new PictureError("tooLarge"); });
    home.openPanel("picture");
    await home.choosePicture(file);
    assert.equal(home.state.picture.kind, "failed");
    home.closePanel();
    assert.deepEqual(home.state.picture, { kind: "idle" });
  });
});

describe("pictures people chose to share", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const dataUrl = "data:image/jpeg;base64," + Buffer.from(jpeg).toString("base64");

  it("a person who shares one has it on their face, as a data: URL, once the day's session is on", async () => {
    const { home, social } = await setup();
    social.hiyList = [hiy({})];
    social.avatars.set(FRIEND, jpeg);
    await home.refresh();
    assert.deepEqual(home.state.pictures, {}, "nothing is asked for before the session is on");
    await home.unlock();
    await home.refresh();
    assert.equal(home.state.pictures[FRIEND], dataUrl);
  });

  it("a person with none stays a letter, and the answer 'none' is not asked again at once", async () => {
    const { home, social } = await setup();
    social.hiyList = [hiy({})];
    await home.unlock();
    await home.refresh();
    assert.deepEqual(home.state.pictures, {});
    social.avatars.set(FRIEND, jpeg);
    await home.refresh();
    assert.deepEqual(home.state.pictures, {}, "looked at a moment ago");
  });

  it("is looked at again after ten minutes, and a picture that was taken away goes", async () => {
    const { home, social, clock } = await setup();
    social.hiyList = [hiy({})];
    social.avatars.set(FRIEND, jpeg);
    await home.unlock();
    await home.refresh();
    assert.equal(home.state.pictures[FRIEND], dataUrl);
    social.avatars.delete(FRIEND);
    clock.t += PICTURE_REFRESH_MS - 1;
    await home.refresh();
    assert.equal(home.state.pictures[FRIEND], dataUrl, "not yet");
    clock.t += 2;
    await home.refresh();
    assert.equal(FRIEND in home.state.pictures, false);
  });
});
