/**
 * Getting into Hiy on the web, mirroring the Mac flow (welcome, set up, name, tag, home) plus recovery on a browser that has
 * the passkey but not the wallet (D-106). No React in here: a screen is a value, a step is a method, and every outside thing
 * (passkeys, the relay, storage, the clock) is passed in, so the whole flow runs in Node tests.
 *
 * Rules it keeps:
 *  - A second wallet is never made on its own. Making one is always a tap on "Get Hiy".
 *  - The passkey's descriptor is saved before anything is sent, so a failed or closed page never orphans a passkey.
 *  - The address is worked out on this device and must equal the relay's; any mismatch stops everything.
 *  - Whatever the browser has stored is checked against its own passkey data before it is believed.
 */
import { SIGNED_LIFETIME_SECONDS, fromHex, newNonce, normalizeTag, sha256, signedChallenge, signedFields, signedMessage, toHex } from "../../../../shared/core/src/index.ts";
import { deriveAddress } from "./address.ts";
import { RelayError, type RelayClient } from "./relayClient.ts";
import type { AssertionVerifier } from "./verifyAssertion.ts";
import { PasskeyError, type PasskeyApi } from "./webauthn.ts";
import type { StoredWallet, WalletStore } from "./walletStore.ts";

export type Notice = "cancelled" | "setup" | "notFound" | "mismatch" | "recoverFailed";
export type TagProblem = "invalid" | "reserved" | "taken" | "limit" | "cancelled" | "error";
export type BusyStep = "creating" | "finding" | "deploying";

export type Screen =
  | { kind: "booting" }
  | { kind: "unsupported" }
  | { kind: "welcome"; notice?: Notice }
  | { kind: "busy"; step: BusyStep }
  /** The passkey exists and is saved, but the relay did not confirm the account (or the browser would not save it). `retry()` finishes it. */
  | { kind: "setupFailed"; reason: "setup" | "save" }
  /** What the browser stored does not match its passkey, or the relay disagrees about the address. Nothing is changed. */
  | { kind: "conflict" }
  | { kind: "name" }
  /** `tried` is the tag that was refused, so "@ama is taken. Try @ama1?" can say it. */
  | { kind: "tag"; problem?: TagProblem; tried?: string; suggestion?: string; busy?: boolean }
  | { kind: "home"; wallet: StoredWallet; tag: string | null };

export interface OnboardingDeps {
  passkeys: PasskeyApi;
  relay: RelayClient;
  store: WalletStore;
  verify: AssertionVerifier;
  /** Milliseconds since 1970. */
  now: () => number;
  /** The name the passkey shows in the browser's list. */
  passkeyLabel: string;
  random?: (bytes: Uint8Array) => Uint8Array;
  /** Asks the browser not to clear storage (Safari clears idle sites). Best effort. */
  requestPersistence?: () => Promise<unknown>;
}

const TAG_SUFFIXES = ["1", "2", "7", "_1", "_hiy"];

/** A tag that is probably free after `tag` was taken, still a valid tag. Never a guess about the relay; the next try is checked by it. */
export function suggestTag(tag: string): string {
  for (const suffix of TAG_SUFFIXES) {
    const candidate = tag.slice(0, 20 - suffix.length) + suffix;
    if (candidate !== tag && normalizeTag(candidate) === candidate) return candidate;
  }
  return tag.slice(0, 19) + "1";
}

/** The same key for the same passkey every time, so a retry after a dropped connection cannot deploy twice (D-049). */
export function deployKey(credentialId: Uint8Array): string {
  return `web-${toHex(sha256(credentialId)).slice(0, 40)}`;
}

export class Onboarding {
  screen: Screen = { kind: "booting" };
  private readonly listeners = new Set<(screen: Screen) => void>();
  private working = false;
  /** The wallet whose set-up is unfinished, kept so `retry` works even if saving it failed. */
  private pending: StoredWallet | null = null;

  constructor(private readonly d: OnboardingDeps) {}

  subscribe(listener: (screen: Screen) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private show(screen: Screen): void {
    this.screen = screen;
    for (const l of this.listeners) l(screen);
  }

  /** Runs one step at a time; a second tap while one is running does nothing. */
  private async exclusive(step: () => Promise<void>): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      await step();
    } finally {
      this.working = false;
    }
  }

  /** First thing on every visit. */
  boot(): Promise<void> {
    return this.exclusive(async () => {
      if (!this.d.passkeys.supported()) return this.show({ kind: "unsupported" });
      let stored: StoredWallet | null;
      try {
        stored = await this.d.store.load();
      } catch {
        stored = null;
      }
      if (stored === null) return this.show({ kind: "welcome" });
      if (!this.matchesItsKey(stored)) return this.show({ kind: "conflict" });
      if (!stored.deployed) return this.finishSetup(stored);
      return this.next(stored);
    });
  }

  /** "Get Hiy": a new passkey, a new wallet. */
  create(): Promise<void> {
    return this.exclusive(async () => {
      this.show({ kind: "busy", step: "creating" });
      let made;
      try {
        made = await this.d.passkeys.create(this.d.passkeyLabel);
      } catch (e) {
        return this.passkeyFailed(e, "setup");
      }
      const wallet: StoredWallet = {
        credentialId: toHex(made.credentialId),
        publicKey: toHex(made.publicKey65),
        cAddress: deriveAddress(made.publicKey65, made.credentialId),
        deployed: false,
      };
      this.pending = wallet;
      // Saved before anything is sent: from here on the passkey can always be found again.
      if (!(await this.save(wallet))) return this.show({ kind: "setupFailed", reason: "save" });
      return this.finishSetup(wallet);
    });
  }

  /** "I already have a Hiy": one passkey prompt, then the relay says which wallet it belongs to. */
  recover(): Promise<void> {
    return this.exclusive(async () => {
      this.show({ kind: "busy", step: "finding" });
      const challenge = (this.d.random ?? ((b) => crypto.getRandomValues(b as Uint8Array<ArrayBuffer>)))(new Uint8Array(32));
      let assertion;
      try {
        assertion = await this.d.passkeys.assert(challenge);
      } catch (e) {
        return this.passkeyFailed(e, "recoverFailed");
      }
      let found;
      try {
        found = await this.d.relay.byCredential(toHex(assertion.credentialId));
      } catch {
        return this.show({ kind: "welcome", notice: "recoverFailed" });
      }
      if (found === null) return this.show({ kind: "welcome", notice: "notFound" });

      // The relay's answer is believed only if it checks out on this device: right id, right address, and a signature by that key.
      const publicKey65 = tryFromHex(found.publicKey);
      const ok = publicKey65 !== null
        && found.credentialId === toHex(assertion.credentialId)
        && deriveAddress(publicKey65, assertion.credentialId) === found.address
        && (await this.d.verify(publicKey65, challenge, assertion));
      if (!ok) return this.show({ kind: "welcome", notice: "mismatch" });

      const wallet: StoredWallet = { credentialId: found.credentialId, publicKey: found.publicKey, cAddress: found.address, deployed: true };
      this.pending = wallet;
      if (!(await this.save(wallet))) return this.show({ kind: "setupFailed", reason: "save" });
      this.pending = null;
      const tag = await this.lookupTag(wallet.cAddress);
      if (tag !== undefined && tag !== null) {
        // They already have a tag: no name or tag questions again.
        const done = { ...wallet, name: "", tagPromptDone: true };
        await this.save(done);
        return this.show({ kind: "home", wallet: done, tag });
      }
      return this.next(wallet);
    });
  }

  /** After "Try again" on a failed set-up. */
  retry(): Promise<void> {
    return this.exclusive(async () => {
      const wallet = this.pending ?? (await this.d.store.load().catch(() => null));
      if (wallet === null) return this.show({ kind: "welcome" });
      if (!(await this.save(wallet))) return this.show({ kind: "setupFailed", reason: "save" });
      return wallet.deployed ? this.next(wallet) : this.finishSetup(wallet);
    });
  }

  async saveName(name: string | null): Promise<void> {
    return this.exclusive(async () => {
      const wallet = await this.d.store.load();
      if (wallet === null) return this.show({ kind: "welcome" });
      const updated = { ...wallet, name: (name ?? "").trim().slice(0, 40) };
      if (!(await this.save(updated))) return this.show({ kind: "setupFailed", reason: "save" });
      return this.next(updated);
    });
  }

  /** Signs a request for `input` with the passkey and sends it; the relay checks the signature (D-064). */
  reserveTag(input: string): Promise<void> {
    return this.exclusive(async () => {
      const wallet = await this.d.store.load();
      if (wallet === null) return this.show({ kind: "welcome" });
      const tag = normalizeTag(input);
      if (tag === null) return this.show({ kind: "tag", problem: "invalid" });
      this.show({ kind: "tag", busy: true });

      const expiresAt = Math.floor(this.d.now() / 1000) + SIGNED_LIFETIME_SECONDS;
      const nonce = newNonce(this.d.random);
      const message = signedMessage("tag.reserve", wallet.cAddress, tag, nonce, expiresAt);
      let assertion;
      try {
        assertion = await this.d.passkeys.assert(signedChallenge(message), fromHex(wallet.credentialId));
      } catch (e) {
        if (e instanceof PasskeyError && e.kind === "cancelled") return this.show({ kind: "tag", problem: "cancelled" });
        return this.show({ kind: "tag", problem: "error" });
      }
      const fields = signedFields({
        address: wallet.cAddress,
        publicKey65: fromHex(wallet.publicKey),
        credentialId: fromHex(wallet.credentialId),
        nonce,
        expiresAt,
        authenticatorData: assertion.authenticatorData,
        clientDataJson: assertion.clientDataJson,
        signature: assertion.signature,
      });
      try {
        const reserved = await this.d.relay.reserveTag(tag, fields);
        const done = { ...wallet, tagPromptDone: true };
        await this.save(done);
        return this.show({ kind: "home", wallet: done, tag: reserved.tag });
      } catch (e) {
        return this.tagRefused(e, wallet, tag);
      }
    });
  }

  /** "Not now". */
  skipTag(): Promise<void> {
    return this.exclusive(async () => {
      const wallet = await this.d.store.load();
      if (wallet === null) return this.show({ kind: "welcome" });
      const done = { ...wallet, tagPromptDone: true };
      await this.save(done);
      return this.show({ kind: "home", wallet: done, tag: null });
    });
  }

  // --- steps ---------------------------------------------------------------------------------------------------

  /** Predict (and compare), deploy, mark deployed. Safe to run again: the relay answers the same for the same key. */
  private async finishSetup(wallet: StoredWallet): Promise<void> {
    this.pending = wallet;
    this.show({ kind: "busy", step: "deploying" });
    try {
      const predicted = await this.d.relay.predict(wallet.credentialId, wallet.publicKey);
      if (predicted !== wallet.cAddress) return this.show({ kind: "conflict" });
      const deployed = await this.d.relay.deploy(wallet.credentialId, wallet.publicKey, deployKey(fromHex(wallet.credentialId)));
      if (deployed.address !== wallet.cAddress) return this.show({ kind: "conflict" });
    } catch {
      return this.show({ kind: "setupFailed", reason: "setup" });
    }
    const done = { ...wallet, deployed: true };
    this.pending = done;
    if (!(await this.save(done))) return this.show({ kind: "setupFailed", reason: "save" });
    this.pending = null;
    return this.next(done);
  }

  /** Where a set-up wallet goes: the questions it has not been asked, then home. */
  private async next(wallet: StoredWallet): Promise<void> {
    if (wallet.tagPromptDone) {
      const tag = await this.lookupTag(wallet.cAddress);
      return this.show({ kind: "home", wallet, tag: tag ?? null });
    }
    if (wallet.name === undefined) return this.show({ kind: "name" });
    return this.show({ kind: "tag" });
  }

  /** The tag of a wallet; `undefined` when the relay could not be asked (so offline is not "no tag"). */
  private async lookupTag(address: string): Promise<string | null | undefined> {
    try {
      return await this.d.relay.tagOf(address);
    } catch {
      return undefined;
    }
  }

  private async tagRefused(e: unknown, wallet: StoredWallet, tag: string): Promise<void> {
    if (!(e instanceof RelayError)) return this.show({ kind: "tag", problem: "error" });
    if (e.code === "rate_limited") return this.show({ kind: "tag", problem: "limit" });
    if (e.code === "conflict") {
      // Taken by someone else, or this wallet already has one (a retry after the answer was lost): ask, do not guess.
      const mine = await this.lookupTag(wallet.cAddress);
      if (mine) {
        const done = { ...wallet, tagPromptDone: true };
        await this.save(done);
        return this.show({ kind: "home", wallet: done, tag: mine });
      }
      return this.show({ kind: "tag", problem: "taken", tried: tag, suggestion: suggestTag(tag) });
    }
    if (e.code === "policy_denied" && /reserved/i.test(e.message)) return this.show({ kind: "tag", problem: "reserved" });
    return this.show({ kind: "tag", problem: "error" });
  }

  private passkeyFailed(e: unknown, otherwise: "setup" | "recoverFailed"): void {
    if (e instanceof PasskeyError && e.kind === "unsupported") return this.show({ kind: "unsupported" });
    if (e instanceof PasskeyError && e.kind === "cancelled") return this.show({ kind: "welcome", notice: "cancelled" });
    return this.show({ kind: "welcome", notice: otherwise });
  }

  private async save(wallet: StoredWallet): Promise<boolean> {
    try {
      await this.d.store.save(wallet);
    } catch {
      return false;
    }
    void this.d.requestPersistence?.().catch(() => undefined);
    return true;
  }

  /** The stored descriptor is believed only if its address is what its own key and id work out to. */
  private matchesItsKey(w: StoredWallet): boolean {
    const publicKey65 = tryFromHex(w.publicKey);
    const id = tryFromHex(w.credentialId);
    if (publicKey65 === null || id === null || id.length === 0) return false;
    return deriveAddress(publicKey65, id) === w.cAddress;
  }
}

function tryFromHex(text: string): Uint8Array | null {
  try {
    return /^([0-9a-f]{2})+$/.test(text) ? fromHex(text) : null;
  } catch {
    return null;
  }
}

