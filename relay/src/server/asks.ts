/**
 * Sessions and asks (D-077, D-078).
 *
 * A session is one Touch ID signature (`session.open`, D-064) turned into a 24-hour bearer token bound to the wallet. It
 * covers actions that move no money. The relay keeps only the SHA-256 of the token. Every money movement still needs its
 * own signature on the device.
 *
 * An ask is an off-chain record: someone (the asker) asks a wallet (the payer) for an amount. It is open until it is paid,
 * declined by the payer or cancelled by the asker. Paying an ask is an ordinary hiy that carries the ask's id; the ask
 * becomes paid only when that hiy is verified (see `HiyStrategy.finished`).
 */
import { createHash, randomBytes } from "node:crypto";
import { ApiError } from "./errors.js";
import type { AskCreateRequest, AskView } from "./schemas.js";
import { verifySigned, type SignedFields, type SignedRequestDeps } from "./signedRequest.js";
import type { AskRecord, AskState } from "./store.js";

export const SESSION_SECONDS = 24 * 3600;
/** More live sessions than this and the oldest are signed out. */
export const MAX_LIVE_SESSIONS = 10;
export const MAX_OPEN_ASKS = 50;
const LIST_LIMIT = 500;

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export class SessionService {
  constructor(private readonly d: SignedRequestDeps) {}

  /** One signature in, one token out. */
  async open(f: SignedFields): Promise<{ token: string; expiresAt: number }> {
    const address = await verifySigned(this.d, "session.open", "session", f);
    const now = Math.floor(this.d.now() / 1000);
    if (this.d.store.countLiveSessions(address, now) >= MAX_LIVE_SESSIONS) this.d.store.revokeSessionsOf(address, now);
    const token = randomBytes(32).toString("hex");
    const expiresAt = now + SESSION_SECONDS;
    this.d.store.insertSession(hashToken(token), address, now, expiresAt);
    return { token, expiresAt };
  }

  /** The wallet a request belongs to, from `Authorization: Bearer <token>`. Throws `session_required` for anything else. */
  authenticate(header: string | undefined): string {
    return this.find(header).address;
  }

  revoke(header: string | undefined): void {
    const session = this.find(header);
    this.d.store.revokeSession(session.tokenHash, Math.floor(this.d.now() / 1000));
  }

  private find(header: string | undefined): { tokenHash: string; address: string } {
    const match = /^Bearer ([0-9a-f]{64})$/.exec(header ?? "");
    if (!match) throw new ApiError("session_required", "sign in again to do this");
    const tokenHash = hashToken(match[1]!);
    const s = this.d.store.getSession(tokenHash);
    const now = Math.floor(this.d.now() / 1000);
    if (!s || s.revokedAt !== null || s.expiresAt <= now) throw new ApiError("session_required", "sign in again to do this");
    return { tokenHash, address: s.address };
  }
}

export function askView(a: AskRecord): AskView {
  return {
    id: a.id, asker: a.asker, payer: a.payer, amount: a.amount.toString(), reason: a.reason, state: a.state,
    createdAt: a.createdAt, updatedAt: a.updatedAt, paidTxHash: a.paidTxHash,
  };
}

export class AskService {
  constructor(private readonly d: SignedRequestDeps & { limitAccount: (key: string) => void }) {}

  create(asker: string, req: AskCreateRequest): AskView {
    this.d.limitAccount(asker);
    if (req.to === asker) throw new ApiError("invalid_request", "you cannot ask yourself");
    const existing = this.d.store.getAskByKey(asker, req.idempotencyKey);
    if (existing) {
      if (existing.payer !== req.to || existing.amount !== BigInt(req.amount) || existing.reason !== (req.reason ?? "")) {
        throw new ApiError("conflict", "idempotencyKey was already used with a different ask");
      }
      return askView(existing);
    }
    if (this.d.store.countOpenAsks(asker) >= MAX_OPEN_ASKS) throw new ApiError("rate_limited", "too many open asks; cancel some first");
    const now = Math.floor(this.d.now() / 1000);
    const ask: AskRecord = {
      id: randomBytes(16).toString("hex"), idempotencyKey: req.idempotencyKey, asker, payer: req.to, amount: BigInt(req.amount),
      reason: req.reason ?? "", state: "open", createdAt: now, updatedAt: now, paidPreparedId: null, paidTxHash: null,
    };
    this.d.store.insertAsk(ask);
    return askView(ask);
  }

  /** The asks this wallet made or was asked, changed since `since` (seconds). */
  list(account: string, since: number): AskView[] {
    this.d.limitAccount(account);
    return this.d.store.listAsks(account, since, LIST_LIMIT).map(askView);
  }

  /** Only the asker can cancel, only while it is open. */
  cancel(account: string, id: string): AskView {
    return this.close(account, id, "asker", "cancelled");
  }

  /** Only the payer can decline, only while it is open. */
  decline(account: string, id: string): AskView {
    return this.close(account, id, "payer", "declined");
  }

  private close(account: string, id: string, role: "asker" | "payer", to: Extract<AskState, "cancelled" | "declined">): AskView {
    this.d.limitAccount(account);
    const ask = this.d.store.getAsk(id);
    // Someone who is neither side learns nothing: the same answer as for an ask that does not exist.
    if (!ask || ask[role] !== account) throw new ApiError("not_found", "no such ask");
    if (ask.state === to) return askView(ask);
    if (ask.state !== "open") throw new ApiError("conflict", `this ask is already ${ask.state}`);
    this.d.store.setAskState(id, ["open"], to, Math.floor(this.d.now() / 1000));
    return askView(this.d.store.getAsk(id)!);
  }
}
