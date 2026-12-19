/**
 * Hiyves and bills (D-091).
 *
 * A hiyve is a shared space of two to twelve Hiy accounts. Only its members can see it. A bill is an amount one member paid
 * and the others owe back, divided into shares. A share is paid with an ordinary hiy to the person who paid, carrying the
 * bill's id (see `HiyStrategy`); the share is marked paid only when that hiy succeeded on chain, for exactly the share. The
 * bill settles, once, when the last share is paid.
 */
import { randomBytes } from "node:crypto";
import { ApiError } from "./errors.js";
import type { BillCreateRequest, BillView, HiyveCreateRequest, HiyveView } from "./schemas.js";
import type { SignedRequestDeps } from "./signedRequest.js";
import type { BillRecord, HiyveRecord } from "./store.js";

export const MAX_HIYVE_MEMBERS = 12;
export const MAX_HIYVES_PER_ACCOUNT = 50;
export const MAX_OPEN_BILLS = 50;
const LIST_LIMIT = 200;

/**
 * Divides `total` base units evenly among `payers`. The remainder, always fewer base units than there are people, goes one unit
 * each to the first people in address order, so the same bill always divides the same way and the shares add up to the total.
 */
export function shareEvenly(total: bigint, payers: string[]): Array<{ address: string; amount: bigint }> {
  if (payers.length === 0) throw new ApiError("invalid_request", "a bill needs someone to share it with");
  const sorted = [...payers].sort();
  const n = BigInt(sorted.length);
  const base = total / n;
  const extra = Number(total % n);
  return sorted.map((address, i) => ({ address, amount: base + (i < extra ? 1n : 0n) }));
}

export function hiyveView(h: HiyveRecord): HiyveView {
  return { id: h.id, name: h.name, creator: h.creator, createdAt: h.createdAt, members: h.members };
}

export function billView(b: BillRecord): BillView {
  return {
    id: b.id, hiyveId: b.hiyveId, creator: b.creator, title: b.title, total: b.total.toString(), state: b.state, createdAt: b.createdAt, settledAt: b.settledAt,
    shares: b.shares.map((s) => ({ address: s.address, amount: s.amount.toString(), state: s.state, paidTxHash: s.paidTxHash })),
  };
}

export class HiyveService {
  constructor(private readonly d: Pick<SignedRequestDeps, "store" | "now"> & { limitAccount: (key: string) => void }) {}

  create(creator: string, req: HiyveCreateRequest): HiyveView {
    this.d.limitAccount(creator);
    const others = [...new Set(req.members)].filter((m) => m !== creator);
    if (others.length === 0) throw new ApiError("invalid_request", "a hiyve needs at least one other person");
    if (others.length + 1 > MAX_HIYVE_MEMBERS) throw new ApiError("invalid_request", `a hiyve has at most ${MAX_HIYVE_MEMBERS} people`);
    const name = req.name ?? "";
    const existing = this.d.store.getHiyveByKey(creator, req.idempotencyKey);
    if (existing) {
      const same = existing.name === name && existing.members.length === others.length + 1 && others.every((m) => existing.members.some((x) => x.address === m));
      if (!same) throw new ApiError("conflict", "idempotencyKey was already used with a different hiyve");
      return hiyveView(existing);
    }
    if (this.d.store.countHiyvesBy(creator) >= MAX_HIYVES_PER_ACCOUNT) throw new ApiError("rate_limited", "too many hiyves");
    const now = Math.floor(this.d.now() / 1000);
    const id = randomBytes(16).toString("hex");
    this.d.store.insertHiyve({ id, idempotencyKey: req.idempotencyKey, creator, name, createdAt: now }, [creator, ...others]);
    return hiyveView(this.d.store.getHiyve(id)!);
  }

  list(account: string): HiyveView[] {
    this.d.limitAccount(account);
    return this.d.store.listHiyvesOf(account, LIST_LIMIT).map(hiyveView);
  }

  /** A hiyve is visible to its members. Anyone else gets the answer for a hiyve that does not exist. */
  get(account: string, id: string): HiyveView {
    this.d.limitAccount(account);
    return hiyveView(this.member(account, id));
  }

  createBill(creator: string, hiyveId: string, req: BillCreateRequest): BillView {
    this.d.limitAccount(creator);
    const hiyve = this.member(creator, hiyveId);
    const total = BigInt(req.total);
    const includeMe = req.includeMe ?? true;
    const owing = [...new Set(req.owing ?? hiyve.members.map((m) => m.address).filter((a) => a !== creator))];
    for (const a of owing) {
      if (a === creator) throw new ApiError("invalid_request", "you do not owe yourself a share; use includeMe");
      if (!hiyve.members.some((m) => m.address === a)) throw new ApiError("invalid_request", "everyone on a bill must be in the hiyve");
    }
    if (owing.length === 0) throw new ApiError("invalid_request", "a bill needs someone to share it with");
    const payers = includeMe ? [creator, ...owing] : owing;
    const shares = shareEvenly(total, payers);
    if (shares.some((s) => s.amount <= 0n)) throw new ApiError("invalid_request", "the amount is too small to share that many ways");
    const existing = this.d.store.getBillByKey(creator, req.idempotencyKey);
    if (existing) {
      const same = existing.hiyveId === hiyveId && existing.title === req.title && existing.total === total
        && existing.shares.length === shares.length && shares.every((s) => existing.shares.some((x) => x.address === s.address && x.amount === s.amount));
      if (!same) throw new ApiError("conflict", "idempotencyKey was already used with a different bill");
      return billView(existing);
    }
    if (this.d.store.countOpenBills(creator) >= MAX_OPEN_BILLS) throw new ApiError("rate_limited", "too many open bills");
    const now = Math.floor(this.d.now() / 1000);
    const id = randomBytes(16).toString("hex");
    // The person who paid carries their own share already: there is nobody to pay it to.
    this.d.store.insertBill(
      { id, hiyveId, idempotencyKey: req.idempotencyKey, creator, title: req.title, total, state: "open", createdAt: now, settledAt: null },
      shares.map((s) => ({ ...s, paid: s.address === creator })),
    );
    return billView(this.d.store.getBill(id)!);
  }

  listBills(account: string, hiyveId: string): BillView[] {
    this.d.limitAccount(account);
    this.member(account, hiyveId);
    return this.d.store.listBills(hiyveId, LIST_LIMIT).map(billView);
  }

  private member(account: string, hiyveId: string): HiyveRecord {
    const hiyve = this.d.store.getHiyve(hiyveId);
    if (!hiyve || !hiyve.members.some((m) => m.address === account)) throw new ApiError("not_found", "no such hiyve");
    return hiyve;
  }
}
