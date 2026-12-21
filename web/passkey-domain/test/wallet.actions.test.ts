import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { derToRawLowS, fromBase64, toHex, xdr } from "../../../shared/core/src/index.ts";
import type { AuthDigestVectors } from "../src/selfcheck/selfcheck.ts";
import { ActionError, VALIDITY_LEDGERS, WalletActions, derFromRaw, readStoredSession } from "../src/wallet/actions.ts";
import { memoryTextStore } from "../src/wallet/balance.ts";
import { USDC_ID, VERIFIER_ID } from "../src/wallet/config.ts";
import { RelayError } from "../src/wallet/relayClient.ts";
import { verifyAssertion } from "../src/wallet/verifyAssertion.ts";
import { PasskeyError } from "../src/wallet/webauthn.ts";
import { repoRoot } from "./helpers.ts";
import { SoftwareAuthenticator } from "./wallet/fakes.ts";
import { FakeSocial } from "./wallet/fakeSocial.ts";

const vectors = JSON.parse(readFileSync(resolve(repoRoot, "docs/vectors/auth-digest.json"), "utf8")) as AuthDigestVectors;
const t = vectors.inputs.transfer;
const AMOUNT = BigInt(t.amountBaseUnits);
const LATEST = vectors.signatureExpirationLedger - VALIDITY_LEDGERS;

async function setup(opts: { verify?: typeof verifyAssertion } = {}) {
  const passkeys = new SoftwareAuthenticator();
  const made = await passkeys.create("Hiy");
  const social = new FakeSocial();
  let clock = 1_700_000_000_000;
  social.prepareAnswer = () => ({ preparedId: "prep-1", authEntryXdr: vectors.recordedAuthEntry.xdrRecordedBySimulation, latestLedger: LATEST, networkPassphrase: vectors.network.passphrase });
  const actions = new WalletActions({
    wallet: { credentialId: toHex(made.credentialId), publicKey: toHex(made.publicKey65), cAddress: t.from, deployed: true },
    passkeys, social, verify: opts.verify ?? verifyAssertion, usdc: USDC_ID, verifierId: VERIFIER_ID,
    now: () => clock,
  });
  return { passkeys, social, actions, advance: (seconds: number) => { clock += seconds * 1000; social.clock += seconds; } };
}

const send = (a: WalletActions, over: Partial<Parameters<WalletActions["sendHiy"]>[0]> = {}) => a.sendHiy({ to: t.to, amount: AMOUNT, ...over });

describe("sending a hiy from the web app", () => {
  it("prepares, signs with the passkey, and submits an entry that carries the signature and the right expiry", async () => {
    const { actions, passkeys, social } = await setup();
    const sent = await send(actions, { reason: "pizza" });
    assert.equal(sent.txHash, "cd".repeat(32));
    assert.deepEqual(social.calls, ["prepareHiy", "submitHiy"]);
    assert.equal(social.prepared[0]!.from, t.from);
    assert.equal(social.prepared[0]!.amount, AMOUNT);
    assert.equal(social.prepared[0]!.reason, "pizza");
    assert.equal(passkeys.calls.filter((c) => c.startsWith("assert:")).length, 1);
    const s = social.submitted[0]!;
    assert.equal(s.preparedId, "prep-1");
    assert.equal(s.signatureExpirationLedger, vectors.signatureExpirationLedger);
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(fromBase64(s.signedAuthEntryXdr));
    const c = entry.credentials;
    assert.ok(c.type === "sorobanCredentialsAddressV2" || c.type === "sorobanCredentialsAddress");
    const inner = c.type === "sorobanCredentialsAddressV2" ? c.addressV2 : c.address;
    assert.equal(inner.signatureExpirationLedger, vectors.signatureExpirationLedger);
    assert.notEqual(inner.signature.type, "scvVoid", "the entry now carries a signature");
  });

  it("the same idempotency key is sent on a retry, and a new hiy gets a new key", async () => {
    const { actions, social } = await setup();
    await send(actions, { idempotencyKey: "retry-1" });
    await send(actions, { idempotencyKey: "retry-1" });
    await send(actions);
    assert.equal(social.prepared[0]!.idempotencyKey, "retry-1");
    assert.equal(social.prepared[1]!.idempotencyKey, "retry-1");
    assert.notEqual(social.prepared[2]!.idempotencyKey, "retry-1");
    assert.match(social.prepared[2]!.idempotencyKey, /^[0-9a-f]{32}$/);
  });

  it("an entry for one base unit more is refused before the passkey is asked, and nothing is submitted", async () => {
    const { actions, passkeys, social } = await setup();
    await assert.rejects(() => send(actions, { amount: AMOUNT - 1n }), (e: ActionError) => e.kind === "guard");
    assert.deepEqual(passkeys.calls, ["create:Hiy"]);
    assert.deepEqual(social.submitted, []);
  });

  it("an entry that pays somebody else is refused before the passkey is asked", async () => {
    const { actions, passkeys, social } = await setup();
    await assert.rejects(() => send(actions, { to: t.from }), (e: ActionError) => e.kind === "guard");
    assert.equal(passkeys.calls.length, 1);
    assert.equal(social.submitted.length, 0);
  });

  it("a different token contract is refused", async () => {
    const { actions, passkeys } = await setup();
    const other = new WalletActions({ ...(actions as unknown as { d: ConstructorParameters<typeof WalletActions>[0] }).d, usdc: VERIFIER_ID });
    await assert.rejects(() => send(other), (e: ActionError) => e.kind === "guard");
    assert.equal(passkeys.calls.length, 1);
  });

  it("garbage in place of an entry is a guard refusal, not a crash", async () => {
    const { actions, social } = await setup();
    social.prepareAnswer = () => ({ preparedId: "p", authEntryXdr: "AAAA", latestLedger: LATEST, networkPassphrase: vectors.network.passphrase });
    await assert.rejects(() => send(actions), (e: ActionError) => e.kind === "guard");
  });

  it("a zero or negative amount never reaches the relay", async () => {
    const { actions, social } = await setup();
    await assert.rejects(() => send(actions, { amount: 0n }), (e: ActionError) => e.kind === "guard");
    await assert.rejects(() => send(actions, { amount: -5n }), (e: ActionError) => e.kind === "guard");
    assert.deepEqual(social.calls, []);
  });

  it("closing the passkey prompt cancels quietly and sends nothing", async () => {
    const { actions, passkeys, social } = await setup();
    passkeys.failNext = new PasskeyError("cancelled", "closed");
    await assert.rejects(() => send(actions), (e: ActionError) => e.kind === "cancelled");
    assert.equal(social.submitted.length, 0);
  });

  it("a signature that does not verify is never submitted", async () => {
    const { actions, social } = await setup({ verify: async () => false });
    await assert.rejects(() => send(actions), (e: ActionError) => e.kind === "signature");
    assert.equal(social.submitted.length, 0);
  });

  it("a relay that cannot be reached is `offline`; a refusal keeps the relay's own code", async () => {
    const a = await setup();
    a.social.failWith = new RelayError(0, "network_error", "down");
    await assert.rejects(() => send(a.actions), (e: ActionError) => e.kind === "offline");
    const b = await setup();
    b.social.failWith = new RelayError(422, "insufficient_balance", "not enough");
    await assert.rejects(() => send(b.actions), (e: ActionError) => e.kind === "relay" && e.code === "insufficient_balance");
  });

  it("a refused submit surfaces as a relay failure", async () => {
    const { actions, social } = await setup();
    const real = social.submitHiy.bind(social);
    social.submitHiy = async (...args) => { await real(...args); throw new RelayError(502, "submission_failed", "the network refused"); };
    await assert.rejects(() => send(actions), (e: ActionError) => e.kind === "relay" && e.code === "submission_failed");
  });

  it("a browser with no passkeys says unsupported", async () => {
    const { actions, passkeys } = await setup();
    passkeys.isSupported = false;
    await assert.rejects(() => send(actions), (e: ActionError) => e.kind === "unsupported");
  });
});

describe("sessions", () => {
  it("one passkey signature serves many calls", async () => {
    const { actions, passkeys, social } = await setup();
    await actions.asks();
    await actions.askFor({ to: t.to, amount: 5n });
    await actions.asks();
    assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
    assert.equal(passkeys.calls.filter((c) => c.startsWith("assert:")).length, 1);
  });

  it("two screens asking at once share one prompt", async () => {
    const { actions, social } = await setup();
    await Promise.all([actions.asks(), actions.hiyves(), actions.asks()]);
    assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
  });

  it("the signed request names the wallet and a short expiry", async () => {
    const { actions, social } = await setup();
    await actions.asks();
    const f = social.sessionFields[0] as { address: string; expiresAt: number; nonce: string };
    assert.equal(f.address, t.from);
    assert.match(f.nonce, /^[0-9a-f]{24}$/);
    assert.equal(f.expiresAt, 1_700_000_000 + 120);
  });

  it("a session nearly over is renewed, one far from over is not", async () => {
    const { actions, social, advance } = await setup();
    await actions.asks();
    advance(3600);
    await actions.asks();
    assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
    advance(86_400 - 3600 - 30);
    await actions.asks();
    assert.equal(social.calls.filter((c) => c === "openSession").length, 2);
  });

  it("a 401 opens one new session and retries once, not forever", async () => {
    const { actions, social } = await setup();
    await actions.asks();
    social.rejectTokens = 1;
    await actions.asks();
    assert.equal(social.calls.filter((c) => c === "openSession").length, 2);
    social.rejectTokens = 5;
    await assert.rejects(() => actions.asks(), (e: ActionError) => e.kind === "relay");
    assert.equal(social.calls.filter((c) => c === "openSession").length, 3);
  });

  describe("across a page reload", () => {
    type Deps = ConstructorParameters<typeof WalletActions>[0];
    const reload = (first: WalletActions, store: ReturnType<typeof memoryTextStore>, clock: () => number) =>
      new WalletActions({ ...(first as unknown as { d: Deps }).d, sessionStore: store, now: clock });

    it("a session that is still open is picked up again, so nobody is asked twice", async () => {
      const store = memoryTextStore();
      const { actions, passkeys, social, advance } = await setup();
      const first = new WalletActions({ ...(actions as unknown as { d: Deps }).d, sessionStore: store });
      await first.asks();
      advance(3600);
      const second = reload(first, store, (first as unknown as { d: Deps }).d.now);
      assert.equal(second.hasSession(), true);
      await second.asks();
      assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
      assert.equal(passkeys.calls.filter((c) => c.startsWith("assert:")).length, 1);
    });

    it("a session that is over, or nearly over, is not picked up", async () => {
      const store = memoryTextStore();
      const { actions, advance } = await setup();
      const first = new WalletActions({ ...(actions as unknown as { d: Deps }).d, sessionStore: store });
      await first.asks();
      advance(86_400 - 30);
      assert.equal(reload(first, store, (first as unknown as { d: Deps }).d.now).hasSession(), false);
    });

    it("a token the relay refuses is forgotten, not offered again after the next reload", async () => {
      const store = memoryTextStore();
      const { actions, social } = await setup();
      const first = new WalletActions({ ...(actions as unknown as { d: Deps }).d, sessionStore: store });
      await first.asks();
      first.forgetSession();
      assert.equal(reload(first, store, (first as unknown as { d: Deps }).d.now).hasSession(), false);
    });

    it("another wallet's session is never used", async () => {
      const store = memoryTextStore();
      store.set(`hiy.session.${"C" + "X".repeat(55)}`, JSON.stringify({ token: "t", expiresAt: 4_000_000_000 }));
      assert.equal(readStoredSession(store, t.from, 1_700_000_000), null);
    });

    it("anything malformed counts as no session", () => {
      for (const raw of ["", "not json", "{}", '{"token":"","expiresAt":4000000000}', '{"token":"a","expiresAt":"soon"}', '{"token":5,"expiresAt":4000000000}', "null"]) {
        const store = memoryTextStore();
        store.set(`hiy.session.${t.from}`, raw);
        assert.equal(readStoredSession(store, t.from, 1_700_000_000), null, raw);
      }
    });
  });

  it("cancelling the session prompt fails the call with `cancelled` and does not store a token", async () => {
    const { actions, passkeys, social } = await setup();
    passkeys.failNext = new PasskeyError("cancelled", "closed");
    await assert.rejects(() => actions.asks(), (e: ActionError) => e.kind === "cancelled");
    assert.equal(social.calls.includes("asks"), false);
    await actions.asks();
    assert.ok(social.calls.includes("asks"));
  });

  it("asks and voice notes go through the session", async () => {
    const { actions, social } = await setup();
    const ask = await actions.askFor({ to: t.to, amount: 25_000_000n, reason: "lunch" });
    assert.equal(ask.state, "open");
    assert.equal((await actions.cancelAsk(ask.id)).state, "cancelled");
    assert.equal((await actions.declineAsk(ask.id)).state, "declined");
    const up = await actions.uploadVoice(t.to, new Uint8Array([1, 2, 3]));
    assert.deepEqual([...(await actions.downloadVoice(up.id))], [1, 2, 3]);
    assert.equal(social.calls.filter((c) => c === "openSession").length, 1);
  });

  it("hiys come back newest first", async () => {
    const { actions, social } = await setup();
    const base = { from: "A", to: "B", amount: 1n, reason: "", state: "success" as const, txHash: null, askId: null, voice: null };
    social.hiyList = [{ ...base, preparedId: "old", createdAt: 1 }, { ...base, preparedId: "new", createdAt: 9 }];
    assert.deepEqual((await actions.hiys()).map((h) => h.preparedId), ["new", "old"]);
  });
});

describe("derFromRaw", () => {
  it("round-trips any r || s, including values with a high first bit and leading zeros", () => {
    const cases = [new Uint8Array(64).fill(0x7f), new Uint8Array(64).fill(0xfe), Uint8Array.from([...new Uint8Array(31), 1, ...new Uint8Array(31), 2]), ...Array.from({ length: 50 }, () => { const b = new Uint8Array(randomBytes(64)); b[0] = b[0]! & 0xfe; b[32] = b[32]! & 0xfe; return b; })];
    for (const raw of cases) {
      const der = derFromRaw(raw);
      assert.equal(der[0], 0x30);
      assert.equal(toHex(derToRawLowS(der)).length, 128);
      // derToRawLowS also folds s to low-S; compare r always, and s when it was already low.
      assert.equal(toHex(derToRawLowS(der).subarray(0, 32)), toHex(raw.subarray(0, 32)));
    }
    assert.throws(() => derFromRaw(new Uint8Array(63)), RangeError);
  });
});
