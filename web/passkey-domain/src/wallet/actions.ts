/**
 * What the person does once signed in: send a hiy, ask, and everything that needs a day-long session.
 * One class, no browser objects: passkeys, relay and clock come in as dependencies, so Node tests drive it with
 * a software authenticator and a fake relay.
 *
 * Sending money keeps the Mac's order (D-022): relay prepares, the guard checks the entry is exactly the hiy the person
 * approved, only then the passkey is asked, the signature is checked locally, and only then it goes to the relay.
 */
import {
  SIGNED_LIFETIME_SECONDS, xdr, completeEntry, concat, externalSignerScVal, fromBase64, fromHex, newNonce, signedChallenge, signedFields,
  signedMessage, signingRequest, toBase64, verifyTransferEntry, fromBase64Url,
} from "../../../../shared/core/src/index.ts";
import type { TextStore } from "./balance.ts";
import { RelayError } from "./relayClient.ts";
import type { Ask, Bill, DirectHiy, Hiyve, SocialClient, VoiceUpload } from "./social.ts";
import type { StoredWallet } from "./walletStore.ts";
import { PasskeyError, type PasskeyApi } from "./webauthn.ts";
import type { AssertionVerifier } from "./verifyAssertion.ts";

/** About 8 minutes at 5 s per ledger, as on the Mac (AuthEntrySigner.defaultValidityLedgers). */
export const VALIDITY_LEDGERS = 100;
/** A session is renewed this many seconds before the relay would end it. */
const RENEW_MARGIN_SECONDS = 60;

export type ActionFailure =
  /** The person closed the passkey prompt. Nothing was sent. */
  | "cancelled"
  /** The prepared entry was not exactly the hiy approved. The passkey was never asked. */
  | "guard"
  /** The signature did not verify locally, or would not satisfy the account. Never sent. */
  | "signature"
  /** The relay or the network said no (or could not be reached). */
  | "relay"
  | "offline"
  | "unsupported";

export class ActionError extends Error {
  constructor(readonly kind: ActionFailure, message: string, readonly cause2?: unknown) {
    super(message);
    this.name = "ActionError";
  }
  /** The relay's own code when it refused (`insufficient_balance`, `rate_limited`, …). */
  get code(): string | undefined {
    return this.cause2 instanceof RelayError ? this.cause2.code : undefined;
  }
}

export interface ActionsDeps {
  wallet: StoredWallet;
  passkeys: PasskeyApi;
  social: SocialClient;
  verify: AssertionVerifier;
  /** The USDC contract and the account verifier contract the entry must be about. */
  usdc: string;
  verifierId: string;
  now(): number;
  random?(bytes: Uint8Array): Uint8Array;
  /** Where an open session is kept so a reload does not ask again. Without it a session lives only as long as the page. */
  sessionStore?: TextStore;
}

const sessionKey = (address: string): string => `hiy.session.${address}`;

/** A stored session, or null for anything missing, malformed or already over. A session token only reads and writes asks and voice notes; money still needs the passkey every time. */
export function readStoredSession(store: TextStore, address: string, nowSeconds: number): { token: string; expiresAt: number } | null {
  const raw = store.get(sessionKey(address));
  if (raw === null || raw === "") return null;
  try {
    const parsed = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
    if (typeof parsed.token !== "string" || parsed.token === "" || typeof parsed.expiresAt !== "number" || !Number.isFinite(parsed.expiresAt)) return null;
    if (parsed.expiresAt - RENEW_MARGIN_SECONDS <= nowSeconds) return null;
    return { token: parsed.token, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

export interface SendHiyInput {
  to: string;
  amount: bigint;
  reason?: string;
  askId?: string;
  voiceId?: string;
  billId?: string;
  /** Reuse the same key to retry the same hiy safely; the relay will not send it twice. */
  idempotencyKey?: string;
}

export interface SentHiy {
  txHash: string;
  status: "success" | "pending";
}

const randomKey = (random: ActionsDeps["random"]): string => {
  const bytes = new Uint8Array(16);
  if (random === undefined) crypto.getRandomValues(bytes);
  else random(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

export class WalletActions {
  private session: { token: string; expiresAt: number } | null = null;
  private opening: Promise<string> | null = null;

  constructor(private readonly d: ActionsDeps) {
    if (d.sessionStore) this.session = readStoredSession(d.sessionStore, d.wallet.cAddress, Math.floor(d.now() / 1000));
  }

  get address(): string {
    return this.d.wallet.cAddress;
  }

  newIdempotencyKey(): string {
    return randomKey(this.d.random);
  }

  // --- the passkey, wrapped so every caller sees ActionError ---------------------------------------------------------

  private async assert(challenge: Uint8Array) {
    if (!this.d.passkeys.supported()) throw new ActionError("unsupported", "this browser cannot use passkeys");
    try {
      return await this.d.passkeys.assert(challenge, fromHex(this.d.wallet.credentialId));
    } catch (e) {
      if (e instanceof PasskeyError && e.kind === "cancelled") throw new ActionError("cancelled", "the passkey prompt was closed", e);
      throw new ActionError("signature", "the passkey could not sign", e);
    }
  }

  private relayFailure(e: unknown): ActionError {
    if (e instanceof ActionError) return e;
    if (e instanceof RelayError) return new ActionError(e.status === 0 ? "offline" : "relay", e.message, e);
    return new ActionError("relay", e instanceof Error ? e.message : "the relay refused", e);
  }

  // --- sessions ------------------------------------------------------------------------------------------------------

  /** A live session token. One passkey signature opens a day; nobody is asked again until it is nearly over. */
  async sessionToken(): Promise<string> {
    const nowSeconds = Math.floor(this.d.now() / 1000);
    if (this.session !== null && this.session.expiresAt - RENEW_MARGIN_SECONDS > nowSeconds) return this.session.token;
    // Two screens asking at once share one prompt.
    this.opening ??= this.openSession().finally(() => { this.opening = null; });
    return this.opening;
  }

  /** Whether a session is open right now, without asking for one. */
  hasSession(): boolean {
    return this.session !== null && this.session.expiresAt - RENEW_MARGIN_SECONDS > Math.floor(this.d.now() / 1000);
  }

  /** Forget the token (the relay said 401, or the person signed out). The next call opens a fresh session. */
  forgetSession(): void {
    this.session = null;
    this.d.sessionStore?.set(sessionKey(this.d.wallet.cAddress), "");
  }

  private async openSession(): Promise<string> {
    const w = this.d.wallet;
    const expiresAt = Math.floor(this.d.now() / 1000) + SIGNED_LIFETIME_SECONDS;
    const nonce = newNonce(this.d.random);
    const message = signedMessage("session.open", w.cAddress, "session", nonce, expiresAt);
    const assertion = await this.assert(signedChallenge(message));
    const fields = signedFields({
      address: w.cAddress, publicKey65: fromHex(w.publicKey), credentialId: fromHex(w.credentialId), nonce, expiresAt,
      authenticatorData: assertion.authenticatorData, clientDataJson: assertion.clientDataJson, signature: assertion.signature,
    });
    try {
      this.session = await this.d.social.openSession(fields);
      this.d.sessionStore?.set(sessionKey(w.cAddress), JSON.stringify(this.session));
      return this.session.token;
    } catch (e) {
      throw this.relayFailure(e);
    }
  }

  /** Runs a session call; if the relay says the token is no good (ended early, revoked), opens one new session and tries once more. */
  private async withSession<T>(run: (token: string) => Promise<T>): Promise<T> {
    try {
      return await run(await this.sessionToken());
    } catch (e) {
      if (e instanceof RelayError && e.status === 401) {
        this.forgetSession();
        try {
          return await run(await this.sessionToken());
        } catch (again) {
          throw this.relayFailure(again);
        }
      }
      throw this.relayFailure(e);
    }
  }

  // --- hiys ------------------------------------------------------------------------------------------------------------

  async sendHiy(input: SendHiyInput): Promise<SentHiy> {
    const w = this.d.wallet;
    if (input.amount <= 0n) throw new ActionError("guard", "an amount must be more than zero");
    const idempotencyKey = input.idempotencyKey ?? this.newIdempotencyKey();
    let prepared;
    try {
      prepared = await this.d.social.prepareHiy({ from: w.cAddress, ...input, idempotencyKey });
    } catch (e) {
      throw this.relayFailure(e);
    }

    // 1. the guard: the entry is exactly "this account pays `to` `amount` of the canonical USDC", or nobody is asked to sign.
    let entry: xdr.SorobanAuthorizationEntry;
    try {
      entry = xdr.SorobanAuthorizationEntry.fromXDR(fromBase64(prepared.authEntryXdr));
      verifyTransferEntry(entry, { from: w.cAddress, to: input.to, amount: input.amount }, this.d.usdc);
    } catch (e) {
      throw new ActionError("guard", "the relay's entry is not the hiy you asked for", e);
    }

    // 2. the challenge, 3. the passkey, 4. the local check.
    const signatureExpirationLedger = prepared.latestLedger + VALIDITY_LEDGERS;
    const request = signingRequest({ entry, networkPassphrase: prepared.networkPassphrase, signatureExpirationLedger });
    const assertion = await this.assert(fromBase64Url(request.challenge));
    if (!(await this.d.verify(fromHex(w.publicKey), fromBase64Url(request.challenge), assertion))) {
      throw new ActionError("signature", "the signature did not check out, so nothing was sent");
    }

    // 5. into the entry, and out.
    let signed: xdr.SorobanAuthorizationEntry;
    try {
      const keyData = concat(fromHex(w.publicKey), fromHex(w.credentialId));
      signed = completeEntry({
        entry, networkPassphrase: prepared.networkPassphrase, signatureExpirationLedger, signer: externalSignerScVal(this.d.verifierId, keyData),
        assertion: { authenticatorData: assertion.authenticatorData, clientDataJson: assertion.clientDataJson, signatureDer: derFromRaw(assertion.signature) },
      });
    } catch (e) {
      throw new ActionError("signature", "the signature could not be put in the entry", e);
    }
    try {
      return await this.d.social.submitHiy(prepared.preparedId, toBase64(signed.toXDR()), signatureExpirationLedger);
    } catch (e) {
      throw this.relayFailure(e);
    }
  }

  /** Hiys this account sent or received, newest first. */
  async hiys(): Promise<DirectHiy[]> {
    try {
      const all = await this.d.social.hiys(this.address);
      return [...all].sort((a, b) => b.createdAt - a.createdAt);
    } catch (e) {
      throw this.relayFailure(e);
    }
  }

  // --- asks ------------------------------------------------------------------------------------------------------------

  askFor(input: { to: string; amount: bigint; reason?: string; idempotencyKey?: string }): Promise<Ask> {
    const key = input.idempotencyKey ?? this.newIdempotencyKey();
    return this.withSession((token) => this.d.social.createAsk(token, { to: input.to, amount: input.amount, ...(input.reason === undefined ? {} : { reason: input.reason }), idempotencyKey: key }));
  }
  asks(since = 0): Promise<Ask[]> { return this.withSession((token) => this.d.social.asks(token, since)); }
  cancelAsk(id: string): Promise<Ask> { return this.withSession((token) => this.d.social.cancelAsk(token, id)); }
  declineAsk(id: string): Promise<Ask> { return this.withSession((token) => this.d.social.declineAsk(token, id)); }

  // --- voice ---------------------------------------------------------------------------------------------------------

  uploadVoice(to: string, audio: Uint8Array): Promise<VoiceUpload> { return this.withSession((token) => this.d.social.uploadVoice(token, to, audio)); }
  downloadAvatar(address: string): Promise<Uint8Array | null> { return this.withSession((token) => this.d.social.downloadAvatar(token, address)); }
  uploadAvatar(jpeg: Uint8Array): Promise<void> { return this.withSession((token) => this.d.social.uploadAvatar(token, jpeg)); }
  deleteAvatar(): Promise<void> { return this.withSession((token) => this.d.social.deleteAvatar(token)); }
  downloadVoice(id: string): Promise<Uint8Array> { return this.withSession((token) => this.d.social.downloadVoice(token, id)); }

  // --- hiyves and bills ------------------------------------------------------------------------------------------------

  createHiyve(input: { name?: string; members: string[]; idempotencyKey?: string }): Promise<Hiyve> {
    const key = input.idempotencyKey ?? this.newIdempotencyKey();
    return this.withSession((token) => this.d.social.createHiyve(token, { ...(input.name === undefined ? {} : { name: input.name }), members: input.members, idempotencyKey: key }));
  }
  hiyves(): Promise<Hiyve[]> { return this.withSession((token) => this.d.social.hiyves(token)); }
  hiyve(id: string): Promise<Hiyve> { return this.withSession((token) => this.d.social.hiyve(token, id)); }
  createBill(hiyveId: string, input: { title: string; total: bigint; owing?: string[]; includeMe?: boolean; idempotencyKey?: string }): Promise<Bill> {
    const { idempotencyKey, ...rest } = input;
    return this.withSession((token) => this.d.social.createBill(token, hiyveId, { ...rest, idempotencyKey: idempotencyKey ?? this.newIdempotencyKey() }));
  }
  bills(hiyveId: string): Promise<Bill[]> { return this.withSession((token) => this.d.social.bills(token, hiyveId)); }
}

/**
 * The passkey layer hands back `r || s` (64 bytes), and `completeEntry` wants the browser's own DER form (it converts to low-S raw).
 * Re-wrapping the raw signature as DER is lossless.
 */
export function derFromRaw(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new RangeError("a raw P-256 signature is 64 bytes");
  const int = (bytes: Uint8Array): Uint8Array => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let body = bytes.subarray(start);
    if ((body[0] ?? 0) & 0x80) body = concat(new Uint8Array([0]), body);
    return concat(new Uint8Array([0x02, body.length]), body);
  };
  const r = int(raw.subarray(0, 32));
  const s = int(raw.subarray(32));
  return concat(new Uint8Array([0x30, r.length + s.length]), r, s);
}
