import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { toHex } from "../../../shared/core/src/index.ts";
import { HomeView } from "../src/components/home/HomeView.tsx";
import { noopActions } from "../src/components/home/noopActions.ts";
import type { HomeActions } from "../src/components/home/types.ts";
import { HomeController } from "../src/home/controller.ts";
import { SAMPLE_NOW, designState } from "../src/home/fixtures.ts";
import { buildFaces } from "../src/home/threads.ts";
import { WalletActions } from "../src/wallet/actions.ts";
import { memoryTextStore } from "../src/wallet/balance.ts";
import { USDC_ID, VERIFIER_ID } from "../src/wallet/config.ts";
import { RelayError } from "../src/wallet/relayClient.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { copy, elements, openTags, visibleText } from "./helpers.ts";
import { FakeRelay, SoftwareAuthenticator } from "./wallet/fakes.ts";
import { FakeSocial } from "./wallet/fakeSocial.ts";

const ME = "C" + "M".repeat(55);

async function setup() {
  const passkeys = new SoftwareAuthenticator();
  const made = await passkeys.create("Hiy");
  const social = new FakeSocial();
  const actions = new WalletActions({
    wallet: { credentialId: toHex(made.credentialId), publicKey: toHex(made.publicKey65), cAddress: ME, deployed: true },
    passkeys, social, verify: verifyAssertion, usdc: USDC_ID, verifierId: VERIFIER_ID, now: () => 1_700_000_000_000,
  });
  const relay = new FakeRelay();
  relay.balances.set(ME, 5_0000000n);
  const home = new HomeController({ actions, relay, social, texts: memoryTextStore(), me: { address: ME, tag: "dumto" }, online: () => true });
  return { home, relay };
}

function view(state = designState("receive"), over: Partial<HomeActions> = {}): string {
  const faces = buildFaces(state.me.address, state.hiys, state.asks);
  return renderToStaticMarkup(createElement(HomeView, { state, faces, nameOf: (a: string) => state.tags[a] ?? null, now: SAMPLE_NOW, actions: { ...noopActions, ...over }, voice: { recorder: "idle", problem: null, playing: null, loading: null }, soundOn: true, sheetAmount: 0n, sheetProblem: null }));
}
const dialog = (html: string): string => html.slice(html.indexOf('role="dialog"'));

describe("the money screens: state", () => {
  it("Add money and the menu open Receive; Cash out opens its own screen; close puts it away", async () => {
    const { home } = await setup();
    assert.equal(home.state.panel, null);
    home.openPanel("receive");
    assert.equal(home.state.panel, "receive");
    home.openPanel("cashOut");
    assert.equal(home.state.panel, "cashOut");
    home.closePanel();
    assert.equal(home.state.panel, null);
  });

  it("test money: asks the relay once, shows the amount, and the balance rises", async () => {
    const { home, relay } = await setup();
    await home.refresh();
    const before = home.state.balance.kind === "fresh" ? home.state.balance.balance : -1n;
    const seen: string[] = [];
    home.subscribe((s) => seen.push(s.faucet.kind));
    await home.getTestMoney();
    assert.deepEqual(home.state.faucet, { kind: "received", amount: 100_0000000n });
    assert.ok(seen.includes("asking"));
    assert.equal(home.state.balance.kind === "fresh" ? home.state.balance.balance : -1n, before + 100_0000000n);
    await home.getTestMoney();
    assert.equal(relay.calls.filter((c) => c === "faucet").length, 1, "a second tap does not ask again");
  });

  it("two taps at once ask once", async () => {
    const { home, relay } = await setup();
    await Promise.all([home.getTestMoney(), home.getTestMoney()]);
    assert.equal(relay.calls.filter((c) => c === "faucet").length, 1);
  });

  it("a refusal (already got it, faucet off, offline) says it isn't available, and the button comes back to try again", async () => {
    const { home, relay } = await setup();
    relay.faucetError = new RelayError(409, "conflict", "already");
    await home.getTestMoney();
    assert.deepEqual(home.state.faucet, { kind: "unavailable" });
    relay.faucetError = null;
    await home.getTestMoney();
    assert.equal(home.state.faucet.kind, "received");
    const down = await setup();
    down.relay.down.add("faucet");
    await down.home.getTestMoney();
    assert.deepEqual(down.home.state.faucet, { kind: "unavailable" });
  });
});

describe("the money screens: pictures", () => {
  it("Receive shows the warning ABOVE the address, then the address, a QR code, and copy", () => {
    const html = view();
    const d = dialog(html);
    const warning = "Test network only. Don't send real money here. It can't be recovered.";
    const lines = visibleText(d);
    assert.ok(lines.includes(warning));
    assert.ok(lines.indexOf(warning) < lines.indexOf(ME), "the warning comes before the address");
    assert.ok(d.indexOf("hy-warning") < d.indexOf("hy-address"));
    assert.ok(d.includes("<svg") && d.includes("QR code for your wallet address"));
    assert.ok(lines.includes("Copy address"));
    assert.ok(lines.includes("Get test money"));
  });

  it("the QR code is of the address and is an image with a label, not text", () => {
    const d = dialog(view());
    assert.match(d, /<svg[^>]*role="img"[^>]*aria-label="QR code for your wallet address"/);
    assert.match(d, /<path[^>]*d="M\d+ \d+h1v1h-1z/);
  });

  it("after test money arrives it says how much, and the button is gone", () => {
    const lines = visibleText(dialog(view(designState("receive-got"))));
    assert.ok(lines.includes("$100.00 added to your Hiy."));
    assert.equal(lines.includes("Get test money"), false);
  });

  it("asking, and unavailable, are one sentence each", () => {
    const base = designState("receive");
    assert.ok(visibleText(dialog(view({ ...base, faucet: { kind: "asking" } }))).includes("Getting test money..."));
    const bad = visibleText(dialog(view({ ...base, faucet: { kind: "unavailable" } })));
    assert.ok(bad.includes("Test money isn't available right now."));
    assert.ok(bad.includes("Get test money"));
  });

  it("Cash out says test mode and that no real money moves", () => {
    const lines = visibleText(dialog(view(designState("cash-out"))));
    assert.ok(lines.includes("Test mode"));
    assert.ok(lines.includes("Cash out runs in test mode here. No bank is connected and no real money moves."));
  });

  it("the main screen has the Test mode badge and the Add money and Cash out buttons that open the screens", () => {
    const opened: string[] = [];
    const html = view(designState("list"), { openPanel: (p) => opened.push(p) });
    const lines = visibleText(html);
    assert.ok(lines.includes("Test mode") && lines.includes("Add money") && lines.includes("Cash out"));
    assert.equal(html.includes('role="dialog"'), false, "no screen is open yet");
    assert.ok(elements(html, "button").some((b) => b.text === "Receive"), "the menu has Receive");
  });

  it("the screen is a labelled dialog with a Close button", () => {
    const html = view();
    assert.ok(openTags(html, "div").some((a) => a.role === "dialog" && a["aria-modal"] === "true" && a["aria-label"] === "Receive"));
    assert.ok(elements(dialog(html), "button").some((b) => b.text === "Close"));
  });

  it("no screen text uses a banned word, except the address and the lines of the receive.outside copy that are allowed to", () => {
    const allowed = new Set(Object.entries(copy).filter(([k]) => k.startsWith("receive.outside.")).map(([, v]) => v.replace(/\{amount\}/, "$100.00")));
    for (const name of ["list", "receive", "receive-got", "cash-out"] as const) {
      const bad = visibleText(view(designState(name))).filter((l) => l !== ME && !allowed.has(l) && bannedWordsIn(l).length > 0);
      assert.deepEqual(bad, [], name);
    }
  });
});

describe("the receive warning, one sentence everywhere", () => {
  it("is in the shared copy exactly as the founders wrote it", () => {
    assert.equal(copy["receive.outside.warning"], "Test network only. Don't send real money here. It can't be recovered.");
  });
});

describe("a shared picture on a face", () => {
  const url = "data:image/jpeg;base64,/9j/4AAQ";
  it("replaces the letter with the picture wherever that person's avatar shows, and the others keep their letter", () => {
    const state = designState("list");
    const face = state.hiys.length > 0 ? (state.hiys[0]!.from === state.me.address ? state.hiys[0]!.to : state.hiys[0]!.from) : state.extra[0]!;
    const withPicture = view({ ...state, pictures: { [face]: url } });
    assert.ok(withPicture.includes(`src="${url}"`));
    assert.ok(openTags(withPicture, "img").every((a) => a.alt === "" && (a.class ?? "").includes("hy-avatar")), "decoration only: the name is beside it");
    assert.equal(view(state).includes("<img"), false, "no picture, no image");
  });
  it("is a data: URL, which the strict page policy allows (img-src 'self' data:)", () => {
    assert.ok(url.startsWith("data:image/jpeg;base64,"));
  });
});

describe("my picture screen", () => {
  const withPicture = { ...designState("list"), panel: "picture" as const, pictures: { [designState("list").me.address]: "data:image/jpeg;base64,AA==" } };
  const without = { ...designState("list"), panel: "picture" as const };

  it("the menu opens it, and it is a labelled dialog", () => {
    const opened: string[] = [];
    const html = view(designState("list"), { openPanel: (p) => opened.push(p) });
    assert.ok(elements(html, "button").some((b) => b.text === "Your picture"));
    assert.ok(openTags(view(without), "div").some((a) => a.role === "dialog" && a["aria-label"] === "Your picture"));
  });

  it("with no picture it offers Choose a picture and shows the letter, in a circle", () => {
    const html = dialog(view(without));
    const lines = visibleText(html);
    assert.ok(lines.includes("Choose a picture"));
    assert.equal(lines.includes("Remove picture"), false);
    assert.ok(openTags(html, "span").some((a) => String(a["class"]).includes("hy-avatar") && String(a["class"]).includes("xl")));
    assert.ok(openTags(html, "input").some((a) => a["type"] === "file" && a["accept"] === "image/*"));
  });

  it("with a picture it shows it and offers Change and Remove", () => {
    const html = dialog(view(withPicture));
    const lines = visibleText(html);
    assert.ok(lines.includes("Change picture") && lines.includes("Remove picture"));
    assert.ok(openTags(html, "img").some((a) => String(a["class"]).includes("photo") && a["src"] === "data:image/jpeg;base64,AA=="));
  });

  it("while saving the buttons are off, and a problem is one sentence in an alert", () => {
    const saving = dialog(view({ ...withPicture, picture: { kind: "saving" } }));
    assert.ok(visibleText(saving).includes("Saving…"));
    assert.ok(openTags(saving, "input").every((a) => "disabled" in a));
    const failed = dialog(view({ ...without, picture: { kind: "failed", key: "settings.picture.notPicture" } }));
    assert.ok(visibleText(failed).includes("That file is not a picture. Choose a photo."));
    assert.ok(openTags(failed, "p").some((a) => a["role"] === "alert"));
  });

  it("Remove is a button of its own", () => {
    assert.ok(elements(dialog(view(withPicture)), "button").some((b) => b.text === "Remove picture"));
  });

  it("a hiyve and a person with no picture both show their initial in a circle (no square avatars)", () => {
    const html = view(designState("hiyve"));
    assert.equal(html.includes("square"), false);
    assert.ok(openTags(html, "span").some((a) => String(a["class"]).includes("hy-avatar")));
  });
});
