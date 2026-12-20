import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { fromHex, toHex } from "../../../shared/core/src/index.ts";
import { Store } from "../../../relay/src/server/store.ts";
import { verifySigned } from "../../../relay/src/server/signedRequest.ts";
import { deriveAddress } from "../src/wallet/address.ts";
import { Onboarding, deployKey, suggestTag, type OnboardingDeps, type Screen } from "../src/wallet/onboarding.ts";
import { RelayError } from "../src/wallet/relayClient.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { PasskeyError } from "../src/wallet/webauthn.ts";
import { memoryWalletStore, type StoredWallet } from "../src/wallet/walletStore.ts";
import { FakeRelay, SoftwareAuthenticator } from "./wallet/fakes.ts";

let auth: SoftwareAuthenticator;
let relay: FakeRelay;
let store: ReturnType<typeof memoryWalletStore>;
let now: number;

function build(over: Partial<OnboardingDeps> = {}): Onboarding {
  return new Onboarding({ passkeys: auth, relay, store, verify: verifyAssertion, now: () => now, passkeyLabel: "My Hiy", ...over });
}
const kind = (o: Onboarding): string => o.screen.kind;

beforeEach(() => {
  auth = new SoftwareAuthenticator();
  relay = new FakeRelay();
  store = memoryWalletStore();
  now = 1_700_000_000_000;
});

describe("starting up", () => {
  it("a browser without passkeys sees the unsupported screen and nothing is asked of the relay", async () => {
    auth.isSupported = false;
    const o = build();
    await o.boot();
    assert.equal(kind(o), "unsupported");
    assert.deepEqual(relay.calls, []);
  });

  it("nothing stored means the welcome screen, and nothing is created on its own", async () => {
    const o = build();
    await o.boot();
    assert.deepEqual(o.screen, { kind: "welcome" });
    assert.deepEqual(auth.calls, []);
    assert.deepEqual(relay.calls, []);
  });

  it("storage that cannot be read is the same as nothing stored", async () => {
    const o = build({ store: { load: async () => { throw new Error("blocked"); }, save: async () => undefined } });
    await o.boot();
    assert.deepEqual(o.screen, { kind: "welcome" });
  });

  it("a finished wallet goes straight home with its tag", async () => {
    const o = build();
    await o.create();
    await o.saveName("Ama");
    await o.reserveTag("ama");
    const again = build();
    await again.boot();
    assert.equal(again.screen.kind, "home");
    assert.equal((again.screen as Extract<Screen, { kind: "home" }>).tag, "ama");
  });

  it("home still opens when the relay cannot be reached, with no tag shown rather than an error", async () => {
    const o = build();
    await o.create();
    await o.saveName("");
    await o.skipTag();
    relay.down.add("tagOf");
    const again = build();
    await again.boot();
    assert.equal(again.screen.kind, "home");
    assert.equal((again.screen as Extract<Screen, { kind: "home" }>).tag, null);
  });

  it("a stored wallet whose address does not match its own key is a conflict, and nothing is changed or sent", async () => {
    const o = build();
    await o.create();
    const good = store.current()!;
    for (const bad of [{ ...good, cAddress: good.cAddress.slice(0, -1) + (good.cAddress.endsWith("A") ? "B" : "A") }, { ...good, publicKey: "04" + "00".repeat(64) }, { ...good, credentialId: "zz" }]) {
      const s = memoryWalletStore(bad as StoredWallet);
      relay.calls.length = 0;
      const again = build({ store: s });
      await again.boot();
      assert.equal(kind(again), "conflict");
      assert.deepEqual(s.current(), bad);
      assert.deepEqual(relay.calls, []);
    }
  });

  it("a set-up that was cut off (saved, not deployed) finishes by itself on the next visit", async () => {
    relay.down.add("deploy");
    const first = build();
    await first.create();
    assert.deepEqual(first.screen, { kind: "setupFailed", reason: "setup" });
    assert.equal(store.current()!.deployed, false);
    relay.down.clear();
    const second = build();
    await second.boot();
    assert.equal(kind(second), "name");
    assert.equal(store.current()!.deployed, true);
    assert.equal(auth.passkeys.length, 1, "no second passkey was made");
  });
});

describe("Get Hiy", () => {
  it("makes one passkey, saves it before sending, checks the address against the relay, deploys with a stable key, then asks for a name", async () => {
    const order: string[] = [];
    const saving = { ...store, save: async (w: StoredWallet) => { order.push(`save:${w.deployed}`); await store.save(w); } };
    const origPredict = relay.predict.bind(relay);
    relay.predict = async (...a) => { order.push("predict"); return origPredict(...a); };
    const o = build({ store: saving });
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.kind === "busy" ? `busy:${s.step}` : s.kind));
    await o.create();
    assert.deepEqual(order, ["save:false", "predict", "save:true"]);
    assert.deepEqual(seen, ["busy:creating", "busy:deploying", "name"]);
    const wallet = store.current()!;
    assert.equal(wallet.cAddress, deriveAddress(fromHex(wallet.publicKey), fromHex(wallet.credentialId)));
    assert.equal(wallet.deployed, true);
    assert.deepEqual(auth.calls, ["create:My Hiy"]);
    assert.ok(relay.calls.includes(`deploy-key:${deployKey(fromHex(wallet.credentialId))}`));
    assert.match(deployKey(fromHex(wallet.credentialId)), /^web-[0-9a-f]{40}$/);
  });

  it("the deploy key is the same for the same passkey and different for another", () => {
    assert.equal(deployKey(Uint8Array.of(1, 2, 3)), deployKey(Uint8Array.of(1, 2, 3)));
    assert.notEqual(deployKey(Uint8Array.of(1, 2, 3)), deployKey(Uint8Array.of(1, 2, 4)));
  });

  it("a second tap while it is working does nothing", async () => {
    const o = build();
    await Promise.all([o.create(), o.create(), o.recover()]);
    assert.equal(auth.passkeys.length, 1);
  });

  it("closing the passkey prompt returns to the welcome screen with a note, and makes nothing", async () => {
    auth.failNext = new PasskeyError("cancelled", "closed");
    const o = build();
    await o.create();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "cancelled" });
    assert.equal(store.current(), null);
    assert.deepEqual(relay.calls, []);
  });

  it("a browser that refuses passkeys ends on the unsupported screen; any other passkey failure is a set-up problem", async () => {
    auth.failNext = new PasskeyError("unsupported", "no");
    const o = build();
    await o.create();
    assert.equal(kind(o), "unsupported");
    auth.failNext = new PasskeyError("failed", "weird");
    await o.create();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "setup" });
  });

  it("when the browser will not save, the passkey is kept in memory and Try again saves and finishes without a second passkey", async () => {
    let broken = true;
    const flaky = { load: async () => store.load(), save: async (w: StoredWallet) => { if (broken) throw new Error("quota"); await store.save(w); } };
    const o = build({ store: flaky });
    await o.create();
    assert.deepEqual(o.screen, { kind: "setupFailed", reason: "save" });
    assert.deepEqual(relay.calls, [], "nothing was sent before the descriptor was safe");
    broken = false;
    await o.retry();
    assert.equal(kind(o), "name");
    assert.equal(auth.passkeys.length, 1);
    assert.equal(store.current()!.deployed, true);
  });

  it("when the relay is down the descriptor stays saved, the screen offers Try again, and Try again deploys with the same key", async () => {
    relay.down.add("predict");
    const o = build();
    await o.create();
    assert.deepEqual(o.screen, { kind: "setupFailed", reason: "setup" });
    assert.equal(store.current()!.deployed, false);
    relay.down.clear();
    await o.retry();
    assert.equal(kind(o), "name");
    const keys = relay.calls.filter((c) => c.startsWith("deploy-key:"));
    assert.equal(keys.length, 1);
    assert.equal(auth.passkeys.length, 1);
  });

  it("a deploy that fails after predict succeeded is retryable the same way", async () => {
    relay.down.add("deploy");
    const o = build();
    await o.create();
    assert.equal(kind(o), "setupFailed");
    relay.down.clear();
    await o.retry();
    assert.equal(kind(o), "name");
  });

  it("if the relay's predicted address is not the one worked out here, nothing is deployed and the screen says conflict", async () => {
    relay.predictOverride = deriveAddress(new Uint8Array(65).fill(4), new Uint8Array(32));
    const o = build();
    await o.create();
    assert.equal(kind(o), "conflict");
    assert.equal(relay.calls.includes("deploy"), false);
    assert.equal(store.current()!.deployed, false);
  });

  it("if the deploy answers with a different address the wallet is not marked deployed", async () => {
    relay.deployOverride = deriveAddress(new Uint8Array(65).fill(4), new Uint8Array(32));
    const o = build();
    await o.create();
    assert.equal(kind(o), "conflict");
    assert.equal(store.current()!.deployed, false);
  });

  it("asks the browser to keep its storage, and carries on if it says no", async () => {
    let asked = 0;
    const o = build({ requestPersistence: async () => { asked++; throw new Error("denied"); } });
    await o.create();
    assert.ok(asked >= 1);
    assert.equal(kind(o), "name");
  });
});

describe("name and tag", () => {
  async function atName(): Promise<Onboarding> {
    const o = build();
    await o.create();
    return o;
  }

  it("a name is trimmed and cut to 40 characters; skipping stores an empty name; both go to the tag screen", async () => {
    let o = await atName();
    await o.saveName("  " + "n".repeat(60) + "  ");
    assert.equal(store.current()!.name, "n".repeat(40));
    assert.equal(kind(o), "tag");
    await store.save({ ...store.current()!, name: undefined });
    o = build();
    await o.boot();
    assert.equal(kind(o), "name");
    await o.saveName(null);
    assert.equal(store.current()!.name, "");
    assert.deepEqual(o.screen, { kind: "tag" });
  });

  it("a tag is signed with the passkey for that exact tag, the wallet and an expiry two minutes away, and the relay's own check accepts it", async () => {
    const o = await atName();
    await o.saveName("Ama");
    await o.reserveTag("  Ama_Hiy ".trim());
    assert.equal(o.screen.kind, "home");
    const wallet = store.current()!;
    assert.equal(wallet.tagPromptDone, true);
    const sent = relay.reserved[0]!;
    assert.equal(sent.tag, "ama_hiy");

    // The relay's verifier, on the fields the browser code produced.
    const db = new Store(":memory:");
    db.putAccount({ address: wallet.cAddress, credentialId: wallet.credentialId, publicKey: wallet.publicKey, deployTxHash: null, createdAt: now });
    const fields = sent.fields as Parameters<typeof verifySigned>[3];
    assert.equal(fields.expiresAt, Math.floor(now / 1000) + 120);
    const address = await verifySigned({ store: db, chain: {} as never, now: () => now }, "tag.reserve", "ama_hiy", fields);
    assert.equal(address, wallet.cAddress);
    await assert.rejects(() => verifySigned({ store: db, chain: {} as never, now: () => now }, "tag.reserve", "someone_else", { ...fields, nonce: "ff".repeat(12) }), /does not match|something else/);
    db.close();
  });

  it("the passkey is asked for the wallet's own passkey only", async () => {
    const o = await atName();
    await o.saveName("");
    await o.reserveTag("ama");
    assert.equal(auth.calls.at(-1), `assert:${store.current()!.credentialId}`);
  });

  for (const bad of ["", "ab", "has space", "x".repeat(21), "BAD!", "@"]) {
    it(`${JSON.stringify(bad)} is invalid without asking the passkey or the relay`, async () => {
      const o = await atName();
      await o.saveName("");
      const before = auth.calls.length;
      const sent = relay.calls.length;
      await o.reserveTag(bad);
      assert.deepEqual(o.screen, { kind: "tag", problem: "invalid" });
      assert.equal(auth.calls.length, before);
      assert.equal(relay.calls.length, sent);
    });
  }

  it("cancelling the prompt, or any passkey failure, keeps the person on the tag screen with the right problem", async () => {
    const o = await atName();
    await o.saveName("");
    auth.failNext = new PasskeyError("cancelled", "x");
    await o.reserveTag("ama");
    assert.deepEqual(o.screen, { kind: "tag", problem: "cancelled" });
    auth.failNext = new PasskeyError("failed", "x");
    await o.reserveTag("ama");
    assert.deepEqual(o.screen, { kind: "tag", problem: "error" });
    assert.equal(relay.reserved.length, 0);
  });

  it("a taken tag suggests another valid one; a reserved tag, a limit and a broken relay each say so", async () => {
    relay.tags.set("CSOMEONEELSE", "ama");
    const o = await atName();
    await o.saveName("");
    await o.reserveTag("ama");
    assert.deepEqual(o.screen, { kind: "tag", problem: "taken", tried: "ama", suggestion: "ama1" });
    relay.reserveError = new RelayError(403, "policy_denied", "that tag is reserved");
    await o.reserveTag("admin");
    assert.deepEqual(o.screen, { kind: "tag", problem: "reserved" });
    relay.reserveError = new RelayError(429, "rate_limited", "slow down", 30);
    await o.reserveTag("zed");
    assert.deepEqual(o.screen, { kind: "tag", problem: "limit" });
    relay.reserveError = new RelayError(0, "network_error", "down");
    await o.reserveTag("zed");
    assert.deepEqual(o.screen, { kind: "tag", problem: "error" });
    relay.reserveError = new RelayError(403, "policy_denied", "the signature does not match");
    await o.reserveTag("zed");
    assert.deepEqual(o.screen, { kind: "tag", problem: "error" });
  });

  it("a conflict because this wallet already has a tag (the first answer was lost) goes home with that tag", async () => {
    const o = await atName();
    await o.saveName("");
    relay.tags.set(store.current()!.cAddress, "mine");
    relay.reserveError = new RelayError(409, "conflict", "this wallet already has a tag; change it instead");
    await o.reserveTag("other");
    assert.equal(o.screen.kind, "home");
    assert.equal((o.screen as Extract<Screen, { kind: "home" }>).tag, "mine");
  });

  it("Not now goes home without a tag and is remembered, so the question does not come back", async () => {
    const o = await atName();
    await o.saveName("");
    await o.skipTag();
    assert.equal(o.screen.kind, "home");
    const again = build();
    await again.boot();
    assert.equal(again.screen.kind, "home");
  });

  it("closing the page at the tag step brings the tag question back, not the name question", async () => {
    const o = await atName();
    await o.saveName("Ama");
    const again = build();
    await again.boot();
    assert.deepEqual(again.screen, { kind: "tag" });
  });

  it("suggestions are valid tags, differ from the original, and fit in 20 characters", () => {
    for (const tag of ["ama", "a".repeat(20), "tobi_tobi_tobi_tobi_", "abc"]) {
      const s = suggestTag(tag);
      assert.notEqual(s, tag);
      assert.match(s, /^[a-z0-9_]{3,20}$/);
    }
  });
});

describe("I already have a Hiy (recovery on a new browser)", () => {
  /** A wallet made in another browser: its passkey lives in `auth`, the relay knows it, this browser's storage is empty. */
  async function existing(): Promise<StoredWallet> {
    const first = build();
    await first.create();
    await first.saveName("Ama");
    const w = store.current()!;
    await store.save({ ...w, name: undefined, tagPromptDone: undefined } as StoredWallet);
    store = memoryWalletStore();
    return w;
  }

  it("one passkey prompt finds the wallet, the address is re-derived and the signature checked, and a person with a tag goes home", async () => {
    const w = await existing();
    relay.tags.set(w.cAddress, "ama");
    const deploysBefore = relay.calls.filter((c) => c === "deploy").length;
    const o = build();
    await o.boot();
    assert.equal(kind(o), "welcome");
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.kind === "busy" ? `busy:${s.step}` : s.kind));
    await o.recover();
    assert.deepEqual(seen, ["busy:finding", "home"]);
    assert.equal((o.screen as Extract<Screen, { kind: "home" }>).tag, "ama");
    assert.equal(store.current()!.cAddress, w.cAddress);
    assert.equal(store.current()!.deployed, true);
    assert.equal(auth.passkeys.length, 1, "no wallet was made");
    assert.equal(relay.calls.filter((c) => c === "deploy").length, deploysBefore, "recovery never deploys");
  });

  it("without a tag it goes on to the name and tag questions", async () => {
    await existing();
    const o = build();
    await o.recover();
    assert.equal(kind(o), "name");
  });

  it("the passkey prompt shows any Hiy passkey on the device, not one named in advance", async () => {
    await existing();
    await build().recover();
    assert.equal(auth.calls.at(-1), "assert:any");
  });

  it("a passkey the relay has never heard of says so and offers nothing automatic", async () => {
    await auth.create("x");
    const o = build();
    await o.recover();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "notFound" });
    assert.equal(store.current(), null);
    assert.equal(relay.calls.includes("deploy"), false);
  });

  it("closing the prompt, or an unreachable relay, are told apart and change nothing", async () => {
    await existing();
    const o = build();
    auth.failNext = new PasskeyError("cancelled", "x");
    await o.recover();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "cancelled" });
    relay.down.add("byCredential");
    await o.recover();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "recoverFailed" });
    assert.equal(store.current(), null);
  });

  it("a relay that answers with another key or another address is refused, and nothing is saved", async () => {
    const w = await existing();
    const wrongAddress = { ...relay.accounts.get(w.credentialId)!, address: deriveAddress(new Uint8Array(65).fill(4), new Uint8Array(32)) };
    const wrongKey = { ...relay.accounts.get(w.credentialId)!, publicKey: "04" + "11".repeat(64) };
    const wrongId = { ...relay.accounts.get(w.credentialId)!, credentialId: "ab".repeat(32) };
    const garbage = { ...relay.accounts.get(w.credentialId)!, publicKey: "nothex" };
    for (const lie of [wrongAddress, wrongKey, wrongId, garbage]) {
      relay.byCredential = async () => lie;
      const o = build();
      await o.recover();
      assert.deepEqual(o.screen, { kind: "welcome", notice: "mismatch" });
      assert.equal(store.current(), null);
    }
  });

  it("a signature that does not verify against the relay's key is refused even if the address matches", async () => {
    await existing();
    const o = build({ verify: async () => false });
    await o.recover();
    assert.deepEqual(o.screen, { kind: "welcome", notice: "mismatch" });
    assert.equal(store.current(), null);
  });

  it("a browser that will not save the recovered wallet says so, and Try again saves it", async () => {
    await existing();
    let broken = true;
    const flaky = { load: async () => store.load(), save: async (w: StoredWallet) => { if (broken) throw new Error("quota"); await store.save(w); } };
    const o = build({ store: flaky });
    await o.recover();
    assert.deepEqual(o.screen, { kind: "setupFailed", reason: "save" });
    broken = false;
    await o.retry();
    assert.equal(kind(o), "name");
    assert.equal(store.current()!.deployed, true);
  });

  it("when the relay cannot say whether there is a tag, the person is asked for a name instead of being sent home with the wrong answer", async () => {
    await existing();
    relay.down.add("tagOf");
    const o = build();
    await o.recover();
    assert.equal(kind(o), "name");
  });
});

describe("retry with nothing to retry", () => {
  it("goes back to the welcome screen", async () => {
    const o = build();
    await o.retry();
    assert.equal(kind(o), "welcome");
  });
});

describe("the toHex helpers agree with the stored descriptor format", () => {
  it("lower-case hex only, a 65-byte key starting 04", async () => {
    const o = build();
    await o.create();
    const w = store.current()!;
    assert.match(w.publicKey, /^04[0-9a-f]{128}$/);
    assert.match(w.credentialId, /^[0-9a-f]{64}$/);
    assert.equal(toHex(fromHex(w.publicKey)), w.publicKey);
  });
});
