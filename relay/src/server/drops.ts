/**
 * Drops (docs/relay-v2-drops.md): the prepare strategy for the calls a user's passkey signs, and the service for the
 * calls that need no user signature (attested claim, refund), the listing, and the sponsorship log.
 *
 * The escrow contract decides everything that matters (who can be paid, when, the 24 hour expiry). Here the relay
 * only builds, sponsors and records; every check below is a courtesy that gives a clear error before a failing
 * transaction, and the contract repeats it.
 */
import { createDropCall, claimCall, declineCall, refundCall, settleCallFor, type CallSpec } from "./escrow.js";
import type { ChainDrop, ChainGateway } from "./chain.js";
import { ApiError } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { ExpectedInvocation, Policy } from "./policy.js";
import type { CallStrategy } from "./prepared.js";
import { requestHash } from "./requestHash.js";
import type { AttestedClaimRequest, DropPrepareRequest, DropView, RefundRequest } from "./schemas.js";
import type { DropRecord, Store, TransferRecord } from "./store.js";
import type { TxOutcome } from "./chain.js";

/** One day, as the contract fixes it. Only used to estimate when the chain could not be read. */
const DROP_LIFETIME_SECONDS = 86_400;
/** How many open drops a listing re-reads from the contract. */
const RECONCILE_LIMIT = 10;
const LIST_LIMIT = 100;

export type SponsoredKind = "create" | "claim" | "decline" | "refund" | "transfer" | "deploy";

/** Every transaction the relay pays for is logged here (D-038): to the log, and to the `sponsored_txs` table. No keys, no codes. */
export class SponsorshipLog {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly out: (entry: Record<string, unknown>, message: string) => void,
  ) {}

  record(kind: SponsoredKind, account: string | null, dropId: string | null, txHash: string): void {
    this.store.recordSponsored({ txHash, kind, account, dropId, createdAt: Math.floor(this.now() / 1000) });
    this.out({ sponsored: { kind, account, dropId, txHash } }, "sponsored transaction");
  }
}

const nowSeconds = (now: () => number): number => Math.floor(now() / 1000);

interface DropParams {
  kind: "create" | "claim" | "decline";
  dropId: string;
  recipient?: string | null;
  phone?: string | null;
  reason?: string;
}

export interface DropStrategyDeps {
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  escrow: string;
  now: () => number;
  sponsor: SponsorshipLog;
  /** Set when the relay has an attester key; a phone drop cannot be created without one (nobody could claim it). */
  canAttest: boolean;
}

export class DropStrategy implements CallStrategy<DropPrepareRequest> {
  readonly kinds = ["drop-create", "drop-claim", "drop-decline"] as const;

  constructor(private readonly d: DropStrategyDeps) {}

  account = (req: DropPrepareRequest): string => req.account;
  kindOf = (req: DropPrepareRequest): string => `drop-${req.kind}`;

  hashParts = (req: DropPrepareRequest): string[] =>
    req.kind === "create" ? [req.account, req.dropId, req.amount, req.recipient ?? "", req.phone ?? "", req.reason] : [req.account, req.dropId];

  async precheck(req: DropPrepareRequest): Promise<void> {
    if (req.kind === "create") {
      if (req.phone !== undefined && !this.d.canAttest) {
        throw new ApiError("unavailable", "phone payments are off: this relay has no attester key, so nobody could claim the drop");
      }
      if (this.d.store.getDrop(req.dropId)) throw new ApiError("conflict", "a drop with this dropId already exists");
      return;
    }
    const drop = await this.d.chain.readDrop(this.d.escrow, req.dropId);
    if (!drop) throw new ApiError("not_found", "no such drop");
    if (drop.state !== "open") throw new ApiError("conflict", `the drop is already ${drop.state}`);
    if (drop.recipient !== req.account) throw new ApiError("policy_denied", "this drop is not addressed to this account");
    if (nowSeconds(this.d.now) >= drop.expiresAt) throw new ApiError("expired", "the drop has expired; it can only be refunded now");
  }

  describe(req: DropPrepareRequest): { from: string; to: string; amount: bigint; params: string } {
    const params: DropParams =
      req.kind === "create"
        ? { kind: "create", dropId: req.dropId, recipient: req.recipient ?? null, phone: req.phone ?? null, reason: req.reason }
        : { kind: req.kind, dropId: req.dropId };
    return {
      from: req.account,
      to: req.kind === "create" ? (req.recipient ?? this.d.escrow) : this.d.escrow,
      amount: req.kind === "create" ? BigInt(req.amount) : 0n,
      params: JSON.stringify(params),
    };
  }

  record = (req: DropPrepareRequest): Promise<{ entryXdr: string; latestLedger: number }> => this.d.chain.recordCall(this.call(req));

  expected(req: DropPrepareRequest): ExpectedInvocation {
    if (req.kind !== "create") return { call: this.call(req) };
    // The one allowed sub-call: the escrow pulls the money with USDC.transfer(sender, escrow, amount), which the sender authorizes too.
    return { call: this.call(req), subs: [this.d.policy.transferCall({ from: req.account, to: this.d.escrow, amount: BigInt(req.amount) })] };
  }

  fromRecord(t: TransferRecord): DropPrepareRequest {
    const p = JSON.parse(t.params ?? "{}") as DropParams;
    const base = { account: t.from, dropId: p.dropId, idempotencyKey: t.idempotencyKey };
    if (p.kind === "create") {
      return {
        kind: "create", ...base, amount: t.amount.toString(), reason: p.reason ?? "",
        ...(p.recipient ? { recipient: p.recipient } : {}), ...(p.phone ? { phone: p.phone } : {}),
      };
    }
    return { kind: p.kind, ...base };
  }

  send: CallStrategy<DropPrepareRequest>["send"] = (req, signedEntryXdr, onSent) => this.d.chain.submitCall(this.call(req), signedEntryXdr, onSent);

  /** The transaction landed (or failed). Log it as sponsored, and follow the drop's new state. */
  async finished(t: TransferRecord, outcome: "success" | "failed", txHash: string): Promise<void> {
    const params = JSON.parse(t.params ?? "{}") as DropParams;
    this.d.sponsor.record(params.kind, t.from, params.dropId, txHash);
    if (outcome !== "success") return;
    if (params.kind === "create") return this.recordCreated(t, params, txHash);
    this.d.store.settleDrop(params.dropId, params.kind === "claim" ? "claimed" : "declined", txHash);
  }

  private async recordCreated(t: TransferRecord, p: DropParams, txHash: string): Promise<void> {
    let chainDrop: ChainDrop | undefined;
    try {
      chainDrop = await this.d.chain.readDrop(this.d.escrow, p.dropId);
    } catch {
      // The transaction is final; a failed read must not turn a payment into an error. Estimate, and let a listing correct it.
    }
    const created = chainDrop?.createdAt ?? nowSeconds(this.d.now);
    this.d.store.insertDrop({
      dropId: p.dropId, sender: t.from, recipient: p.recipient ?? null, phone: p.phone ?? null, amount: t.amount, reason: p.reason ?? "",
      createdAt: created, expiresAt: chainDrop?.expiresAt ?? created + DROP_LIFETIME_SECONDS, state: chainDrop?.state ?? "open",
      createTxHash: txHash, settleTxHash: null, refundTxHash: null,
    });
  }

  private call(req: DropPrepareRequest): CallSpec {
    const escrow = this.d.escrow;
    switch (req.kind) {
      case "create":
        return createDropCall({ escrow, sender: req.account, dropId: req.dropId, recipient: req.recipient ?? null, amount: BigInt(req.amount) });
      case "claim":
        return claimCall({ escrow, dropId: req.dropId, recipient: req.account, attestation: null, validUntil: 0 });
      case "decline":
        return declineCall({ escrow, dropId: req.dropId, recipient: req.account, attestation: null, validUntil: 0 });
    }
  }
}

// --- the unsigned calls, listing and refunds ------------------------------------------------------------

export interface DropServiceDeps {
  store: Store;
  chain: ChainGateway;
  escrow: string;
  mutex: KeyedMutex;
  now: () => number;
  sponsor: SponsorshipLog;
  limitAccount: (key: string) => void;
}

/** How one refund attempt ended. The refund job reads this; the HTTP route turns the failures into errors. */
export type RefundOutcome =
  | { result: "refunded"; txHash: string }
  | { result: "pending"; txHash: string }
  | { result: "not_open"; state: ChainDrop["state"] }
  | { result: "not_expired"; expiresAt: number }
  | { result: "unknown_drop" };

export class DropService {
  constructor(private readonly d: DropServiceDeps) {}

  // listing -------------------------------------------------------------------------------------------

  async list(account: string): Promise<DropView[]> {
    this.d.limitAccount(account);
    const drops = this.d.store.listDrops(account, LIST_LIMIT);
    await this.reconcile(drops.filter((x) => x.state === "open").slice(0, RECONCILE_LIMIT));
    return this.d.store.listDrops(account, LIST_LIMIT).map(toView);
  }

  async get(dropId: string): Promise<DropView> {
    const drop = this.d.store.getDrop(dropId);
    if (!drop) throw new ApiError("not_found", "no such drop");
    if (drop.state === "open") await this.reconcile([drop]);
    return toView(this.d.store.getDrop(dropId)!);
  }

  /** The contract's state wins: follow it for drops the relay still holds as open. A failed read leaves the record alone. */
  private async reconcile(open: DropRecord[]): Promise<void> {
    for (const drop of open) {
      try {
        const onChain = await this.d.chain.readDrop(this.d.escrow, drop.dropId);
        if (onChain && onChain.state !== "open") this.d.store.settleDrop(drop.dropId, onChain.state, null);
      } catch {
        // The network is not reachable right now; the next listing tries again.
      }
    }
  }

  // attested claim / decline ---------------------------------------------------------------------------

  /** Submits a claim or decline whose recipient is not known to the contract: it carries the phone attestation. */
  attested(req: AttestedClaimRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    this.d.limitAccount(req.recipient);
    const hash = requestHash([req.dropId, req.recipient, req.op, req.attestation, String(req.validUntil)]);
    return this.d.mutex.run(`drop:${req.dropId}`, async () => {
      const done = await this.replay(req.idempotencyKey, hash);
      if (done) return done;

      const drop = await this.d.chain.readDrop(this.d.escrow, req.dropId);
      if (!drop) throw new ApiError("not_found", "no such drop");
      if (drop.state !== "open") throw new ApiError("conflict", `the drop is already ${drop.state}`);
      if (drop.recipient !== null) throw new ApiError("policy_denied", "this drop has a known recipient: it is claimed with that account's own signature, through /v1/drops/prepare");
      if (nowSeconds(this.d.now) >= drop.expiresAt) throw new ApiError("expired", "the drop has expired; it can only be refunded now");

      const call = settleCallFor(req.op, { escrow: this.d.escrow, dropId: req.dropId, recipient: req.recipient, attestation: req.attestation, validUntil: req.validUntil });
      const sent = await this.d.chain.executeCall(call, (txHash) => this.d.store.putDropCall(req.idempotencyKey, hash, txHash, "pending", this.d.now()));
      this.d.sponsor.record(req.op, req.recipient, req.dropId, sent.txHash);
      return this.finish(req.idempotencyKey, hash, sent.txHash, sent.outcome, () => {
        this.d.store.settleDrop(req.dropId, req.op === "claim" ? "claimed" : "declined", sent.txHash);
      });
    });
  }

  // refunds ---------------------------------------------------------------------------------------------

  /** `POST /v1/drops/refund`: the same attempt the job makes, with failures as errors. */
  refund(req: RefundRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    const hash = requestHash([req.dropId]);
    return this.d.mutex.run(`drop:${req.dropId}`, async () => {
      const done = await this.replay(req.idempotencyKey, hash);
      if (done) return done;
      const outcome = await this.refundLocked(req.dropId);
      switch (outcome.result) {
        case "refunded":
        case "pending": {
          const status = outcome.result === "refunded" ? "success" : "pending";
          this.d.store.putDropCall(req.idempotencyKey, hash, outcome.txHash, status, this.d.now());
          return { txHash: outcome.txHash, status };
        }
        case "unknown_drop":
          throw new ApiError("not_found", "no such drop");
        case "not_open":
          throw new ApiError("conflict", `the drop is already ${outcome.state} (not_open)`);
        case "not_expired":
          throw new ApiError("conflict", `the drop does not expire until ${outcome.expiresAt} (not_expired)`);
      }
    });
  }

  /**
   * One refund attempt, serialized per drop so two callers (the job, a request, a second job run) cannot both send.
   * The contract is read first, and the refund hash is stored before the result is awaited, so a repeat finds it.
   */
  tryRefund(dropId: string): Promise<RefundOutcome> {
    return this.d.mutex.run(`drop:${dropId}`, () => this.refundLocked(dropId));
  }

  private async refundLocked(dropId: string): Promise<RefundOutcome> {
    const drop = await this.d.chain.readDrop(this.d.escrow, dropId);
    if (!drop) return { result: "unknown_drop" };
    if (drop.state !== "open") {
      this.d.store.settleDrop(dropId, drop.state, null);
      return { result: "not_open", state: drop.state };
    }
    if (nowSeconds(this.d.now) < drop.expiresAt) return { result: "not_expired", expiresAt: drop.expiresAt };

    // A refund already sent for this drop: wait for it instead of sending another.
    const sentBefore = this.d.store.getDrop(dropId)?.refundTxHash;
    if (sentBefore) {
      const earlier = await this.d.chain.getTransaction(sentBefore);
      if (earlier.status === "pending") return { result: "pending", txHash: sentBefore };
      if (earlier.status === "success") {
        // It landed after the contract read above (which still said open): the drop is refunded.
        this.d.store.settleDrop(dropId, "refunded", sentBefore);
        return { result: "refunded", txHash: sentBefore };
      }
      // It failed on chain: fall through and send again.
    }

    const sent = await this.d.chain.executeCall(refundCall(this.d.escrow, dropId), (txHash) => this.d.store.markRefundSent(dropId, txHash));
    this.d.sponsor.record("refund", null, dropId, sent.txHash);
    if (sent.outcome.status === "pending") return { result: "pending", txHash: sent.txHash };
    if (sent.outcome.status === "failed") throw new ApiError("transaction_failed", "the refund failed on chain", { cause: sent.outcome.cause });
    this.d.store.settleDrop(dropId, "refunded", sent.txHash);
    return { result: "refunded", txHash: sent.txHash };
  }

  // shared ----------------------------------------------------------------------------------------------

  /** A repeat of an unsigned call: the stored answer (refreshing a pending one), or a conflict if the request differs. */
  private async replay(key: string, hash: string): Promise<{ txHash: string; status: "success" | "pending" } | undefined> {
    const stored = this.d.store.getDropCall(key);
    if (!stored) return undefined;
    if (stored.requestHash !== hash) throw new ApiError("conflict", "idempotencyKey was already used with a different request");
    if (stored.status === "pending") {
      const outcome = await this.d.chain.getTransaction(stored.txHash);
      if (outcome.status === "success") {
        this.d.store.putDropCall(key, hash, stored.txHash, "success", this.d.now());
        return { txHash: stored.txHash, status: "success" };
      }
    }
    return { txHash: stored.txHash, status: stored.status };
  }

  private finish(key: string, hash: string, txHash: string, outcome: TxOutcome, onSuccess: () => void): { txHash: string; status: "success" | "pending" } {
    if (outcome.status === "pending") return { txHash, status: "pending" };
    if (outcome.status === "failed") throw new ApiError("transaction_failed", "the transaction failed on chain", { cause: outcome.cause });
    this.d.store.putDropCall(key, hash, txHash, "success", this.d.now());
    onSuccess();
    return { txHash, status: "success" };
  }
}

export function toView(d: DropRecord): DropView {
  return {
    dropId: d.dropId, sender: d.sender, recipient: d.recipient, recipientIsPhone: d.recipient === null, amount: d.amount.toString(), reason: d.reason,
    createdAt: d.createdAt, expiresAt: d.expiresAt, state: d.state, createTxHash: d.createTxHash, settleTxHash: d.state === "refunded" ? d.refundTxHash : d.settleTxHash,
  };
}
