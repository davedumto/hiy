/**
 * Claims (docs/relay-v2-claims.md): the prepare strategy for the calls a user's passkey signs, and the service for the
 * calls that need no user signature (attested claim, refund), the listing, and the sponsorship log.
 *
 * The escrow contract decides everything that matters (who can be paid, when, the 24 hour expiry). Here the relay
 * only builds, sponsors and records; every check below is a courtesy that gives a clear error before a failing
 * transaction, and the contract repeats it.
 */
import { createClaimCall, acceptCall, declineCall, refundCall, settleCallFor, type CallSpec } from "./escrow.js";
import type { ChainClaim, ChainGateway } from "./chain.js";
import { ApiError } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { ExpectedInvocation, Policy } from "./policy.js";
import type { CallStrategy } from "./prepared.js";
import { requestHash } from "./requestHash.js";
import type { AttestedAcceptRequest, ClaimPrepareRequest, ClaimView, RefundRequest } from "./schemas.js";
import type { ClaimRecord, Store, HiyRecord } from "./store.js";
import type { TxOutcome } from "./chain.js";

/** One day, as the contract fixes it. Only used to estimate when the chain could not be read. */
const CLAIM_LIFETIME_SECONDS = 86_400;
/** How many open claims a listing re-reads from the contract. */
const RECONCILE_LIMIT = 10;
const LIST_LIMIT = 100;

export type SponsoredKind = "create" | "accept" | "decline" | "refund" | "hiy" | "deploy";

/** Every transaction the relay pays for is logged here (D-038): to the log, and to the `sponsored_txs` table. No keys, no codes. */
export class SponsorshipLog {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly out: (entry: Record<string, unknown>, message: string) => void,
  ) {}

  record(kind: SponsoredKind, account: string | null, claimId: string | null, txHash: string): void {
    this.store.recordSponsored({ txHash, kind, account, claimId, createdAt: Math.floor(this.now() / 1000) });
    this.out({ sponsored: { kind, account, claimId, txHash } }, "sponsored transaction");
  }
}

const nowSeconds = (now: () => number): number => Math.floor(now() / 1000);

interface ClaimParams {
  kind: "create" | "accept" | "decline";
  claimId: string;
  recipient?: string | null;
  phone?: string | null;
  reason?: string;
}

export interface ClaimStrategyDeps {
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  escrow: string;
  now: () => number;
  sponsor: SponsorshipLog;
  /** Set when the relay has an attester key; a phone claim cannot be created without one (nobody could claim it). */
  canAttest: boolean;
}

export class ClaimStrategy implements CallStrategy<ClaimPrepareRequest> {
  readonly kinds = ["claim-create", "claim-accept", "claim-decline"] as const;

  constructor(private readonly d: ClaimStrategyDeps) {}

  account = (req: ClaimPrepareRequest): string => req.account;
  kindOf = (req: ClaimPrepareRequest): string => `claim-${req.kind}`;

  hashParts = (req: ClaimPrepareRequest): string[] =>
    req.kind === "create" ? [req.account, req.claimId, req.amount, req.recipient ?? "", req.phone ?? "", req.reason] : [req.account, req.claimId];

  async precheck(req: ClaimPrepareRequest): Promise<void> {
    if (req.kind === "create") {
      if (req.phone !== undefined && !this.d.canAttest) {
        throw new ApiError("unavailable", "hiys to phone numbers are off: this relay has no attester key, so nobody could accept the claim");
      }
      if (this.d.store.getClaim(req.claimId)) throw new ApiError("conflict", "a claim with this claimId already exists");
      return;
    }
    const claim = await this.d.chain.readClaim(this.d.escrow, req.claimId);
    if (!claim) throw new ApiError("not_found", "no such claim");
    if (claim.state !== "open") throw new ApiError("conflict", `the claim is already ${claim.state}`);
    if (claim.recipient !== req.account) throw new ApiError("policy_denied", "this claim is not addressed to this account");
    if (nowSeconds(this.d.now) >= claim.expiresAt) throw new ApiError("expired", "the claim has expired; it can only be refunded now");
  }

  describe(req: ClaimPrepareRequest): { from: string; to: string; amount: bigint; params: string } {
    const params: ClaimParams =
      req.kind === "create"
        ? { kind: "create", claimId: req.claimId, recipient: req.recipient ?? null, phone: req.phone ?? null, reason: req.reason }
        : { kind: req.kind, claimId: req.claimId };
    return {
      from: req.account,
      to: req.kind === "create" ? (req.recipient ?? this.d.escrow) : this.d.escrow,
      amount: req.kind === "create" ? BigInt(req.amount) : 0n,
      params: JSON.stringify(params),
    };
  }

  record = (req: ClaimPrepareRequest): Promise<{ entryXdr: string; latestLedger: number }> => this.d.chain.recordCall(this.call(req));

  expected(req: ClaimPrepareRequest): ExpectedInvocation {
    if (req.kind !== "create") return { call: this.call(req) };
    // The one allowed sub-call: the escrow pulls the money with USDC.transfer(sender, escrow, amount), which the sender authorizes too.
    return { call: this.call(req), subs: [this.d.policy.transferCall({ from: req.account, to: this.d.escrow, amount: BigInt(req.amount) })] };
  }

  fromRecord(t: HiyRecord): ClaimPrepareRequest {
    const p = JSON.parse(t.params ?? "{}") as ClaimParams;
    const base = { account: t.from, claimId: p.claimId, idempotencyKey: t.idempotencyKey };
    if (p.kind === "create") {
      return {
        kind: "create", ...base, amount: t.amount.toString(), reason: p.reason ?? "",
        ...(p.recipient ? { recipient: p.recipient } : {}), ...(p.phone ? { phone: p.phone } : {}),
      };
    }
    return { kind: p.kind, ...base };
  }

  send: CallStrategy<ClaimPrepareRequest>["send"] = (req, signedEntryXdr, onSent) => this.d.chain.submitCall(this.call(req), signedEntryXdr, onSent);

  /** The transaction landed (or failed). Log it as sponsored, and follow the claim's new state. */
  async finished(t: HiyRecord, outcome: "success" | "failed", txHash: string): Promise<void> {
    const params = JSON.parse(t.params ?? "{}") as ClaimParams;
    this.d.sponsor.record(params.kind, t.from, params.claimId, txHash);
    if (outcome !== "success") return;
    if (params.kind === "create") return this.recordCreated(t, params, txHash);
    this.d.store.settleClaim(params.claimId, params.kind === "accept" ? "accepted" : "declined", txHash);
  }

  private async recordCreated(t: HiyRecord, p: ClaimParams, txHash: string): Promise<void> {
    let chainClaim: ChainClaim | undefined;
    try {
      chainClaim = await this.d.chain.readClaim(this.d.escrow, p.claimId);
    } catch {
      // The transaction is final; a failed read must not turn a payment into an error. Estimate, and let a listing correct it.
    }
    const created = chainClaim?.createdAt ?? nowSeconds(this.d.now);
    this.d.store.insertClaim({
      claimId: p.claimId, sender: t.from, recipient: p.recipient ?? null, phone: p.phone ?? null, amount: t.amount, reason: p.reason ?? "",
      createdAt: created, expiresAt: chainClaim?.expiresAt ?? created + CLAIM_LIFETIME_SECONDS, state: chainClaim?.state ?? "open",
      createTxHash: txHash, settleTxHash: null, refundTxHash: null, escrowId: this.d.escrow,
    });
  }

  private call(req: ClaimPrepareRequest): CallSpec {
    const escrow = this.d.escrow;
    switch (req.kind) {
      case "create":
        return createClaimCall({ escrow, sender: req.account, claimId: req.claimId, recipient: req.recipient ?? null, amount: BigInt(req.amount) });
      case "accept":
        return acceptCall({ escrow, claimId: req.claimId, recipient: req.account, attestation: null, validUntil: 0 });
      case "decline":
        return declineCall({ escrow, claimId: req.claimId, recipient: req.account, attestation: null, validUntil: 0 });
    }
  }
}

// --- the unsigned calls, listing and refunds ------------------------------------------------------------

export interface ClaimServiceDeps {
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
  | { result: "not_open"; state: ChainClaim["state"] }
  | { result: "not_expired"; expiresAt: number }
  | { result: "unknown_claim" };

export class ClaimService {
  constructor(private readonly d: ClaimServiceDeps) {}

  // listing -------------------------------------------------------------------------------------------

  async list(account: string): Promise<ClaimView[]> {
    this.d.limitAccount(account);
    const claims = this.d.store.listClaims(account, LIST_LIMIT);
    await this.reconcile(claims.filter((x) => x.state === "open").slice(0, RECONCILE_LIMIT));
    return this.d.store.listClaims(account, LIST_LIMIT).map(toView);
  }

  async get(claimId: string): Promise<ClaimView> {
    const claim = this.d.store.getClaim(claimId);
    if (!claim) throw new ApiError("not_found", "no such claim");
    if (claim.state === "open") await this.reconcile([claim]);
    return toView(this.d.store.getClaim(claimId)!);
  }

  /** The contract's state wins: follow it for claims the relay still holds as open. A failed read leaves the record alone. */
  private async reconcile(open: ClaimRecord[]): Promise<void> {
    for (const claim of open) {
      try {
        // A claim on a retired escrow can only be refunded; the new contract knows nothing about it.
        if (claim.escrowId !== this.d.escrow) continue;
        const onChain = await this.d.chain.readClaim(this.d.escrow, claim.claimId);
        if (onChain && onChain.state !== "open") this.d.store.settleClaim(claim.claimId, onChain.state, null);
      } catch {
        // The network is not reachable right now; the next listing tries again.
      }
    }
  }

  // attested claim / decline ---------------------------------------------------------------------------

  /** Submits a claim or decline whose recipient is not known to the contract: it carries the phone attestation. */
  attested(req: AttestedAcceptRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    this.d.limitAccount(req.recipient);
    const hash = requestHash([req.claimId, req.recipient, req.op, req.attestation, String(req.validUntil)]);
    return this.d.mutex.run(`claim:${req.claimId}`, async () => {
      const done = await this.replay(req.idempotencyKey, hash);
      if (done) return done;

      const claim = await this.d.chain.readClaim(this.d.escrow, req.claimId);
      if (!claim) throw new ApiError("not_found", "no such claim");
      if (claim.state !== "open") throw new ApiError("conflict", `the claim is already ${claim.state}`);
      if (claim.recipient !== null) throw new ApiError("policy_denied", "this claim has a known recipient: it is claimed with that account's own signature, through /v1/claims/prepare");
      if (nowSeconds(this.d.now) >= claim.expiresAt) throw new ApiError("expired", "the claim has expired; it can only be refunded now");

      const call = settleCallFor(req.op, { escrow: this.d.escrow, claimId: req.claimId, recipient: req.recipient, attestation: req.attestation, validUntil: req.validUntil });
      const sent = await this.d.chain.executeCall(call, (txHash) => this.d.store.putClaimCall(req.idempotencyKey, hash, txHash, "pending", this.d.now()));
      this.d.sponsor.record(req.op, req.recipient, req.claimId, sent.txHash);
      return this.finish(req.idempotencyKey, hash, sent.txHash, sent.outcome, () => {
        this.d.store.settleClaim(req.claimId, req.op === "accept" ? "accepted" : "declined", sent.txHash);
      });
    });
  }

  // refunds ---------------------------------------------------------------------------------------------

  /** `POST /v1/claims/refund`: the same attempt the job makes, with failures as errors. */
  refund(req: RefundRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    const hash = requestHash([req.claimId]);
    return this.d.mutex.run(`claim:${req.claimId}`, async () => {
      const done = await this.replay(req.idempotencyKey, hash);
      if (done) return done;
      const outcome = await this.refundLocked(req.claimId);
      switch (outcome.result) {
        case "refunded":
        case "pending": {
          const status = outcome.result === "refunded" ? "success" : "pending";
          this.d.store.putClaimCall(req.idempotencyKey, hash, outcome.txHash, status, this.d.now());
          return { txHash: outcome.txHash, status };
        }
        case "unknown_claim":
          throw new ApiError("not_found", "no such claim");
        case "not_open":
          throw new ApiError("conflict", `the claim is already ${outcome.state} (not_open)`);
        case "not_expired":
          throw new ApiError("conflict", `the claim does not expire until ${outcome.expiresAt} (not_expired)`);
      }
    });
  }

  /**
   * One refund attempt, serialized per claim so two callers (the job, a request, a second job run) cannot both send.
   * The contract is read first, and the refund hash is stored before the result is awaited, so a repeat finds it.
   */
  tryRefund(claimId: string): Promise<RefundOutcome> {
    return this.d.mutex.run(`claim:${claimId}`, () => this.refundLocked(claimId));
  }

  private async refundLocked(claimId: string): Promise<RefundOutcome> {
    const stored = this.d.store.getClaim(claimId);
    // The escrow this claim lives on is stored with it. A retired escrow has other function names, so it is not read, only refunded.
    const escrow = stored?.escrowId ?? this.d.escrow;
    const claim = escrow === this.d.escrow ? await this.d.chain.readClaim(this.d.escrow, claimId) : stored && { state: stored.state, expiresAt: stored.expiresAt };
    if (!claim) return { result: "unknown_claim" };
    if (claim.state !== "open") {
      this.d.store.settleClaim(claimId, claim.state, null);
      return { result: "not_open", state: claim.state };
    }
    if (nowSeconds(this.d.now) < claim.expiresAt) return { result: "not_expired", expiresAt: claim.expiresAt };

    // A refund already sent for this claim: wait for it instead of sending another.
    const sentBefore = this.d.store.getClaim(claimId)?.refundTxHash;
    if (sentBefore) {
      const earlier = await this.d.chain.getTransaction(sentBefore);
      if (earlier.status === "pending") return { result: "pending", txHash: sentBefore };
      if (earlier.status === "success") {
        // It landed after the contract read above (which still said open): the claim is refunded.
        this.d.store.settleClaim(claimId, "refunded", sentBefore);
        return { result: "refunded", txHash: sentBefore };
      }
      // It failed on chain: fall through and send again.
    }

    const sent = await this.d.chain.executeCall(refundCall(escrow, claimId), (txHash) => this.d.store.markRefundSent(claimId, txHash));
    this.d.sponsor.record("refund", null, claimId, sent.txHash);
    if (sent.outcome.status === "pending") return { result: "pending", txHash: sent.txHash };
    if (sent.outcome.status === "failed") throw new ApiError("transaction_failed", "the refund failed on chain", { cause: sent.outcome.cause });
    this.d.store.settleClaim(claimId, "refunded", sent.txHash);
    return { result: "refunded", txHash: sent.txHash };
  }

  // shared ----------------------------------------------------------------------------------------------

  /** A repeat of an unsigned call: the stored answer (refreshing a pending one), or a conflict if the request differs. */
  private async replay(key: string, hash: string): Promise<{ txHash: string; status: "success" | "pending" } | undefined> {
    const stored = this.d.store.getClaimCall(key);
    if (!stored) return undefined;
    if (stored.requestHash !== hash) throw new ApiError("conflict", "idempotencyKey was already used with a different request");
    if (stored.status === "pending") {
      const outcome = await this.d.chain.getTransaction(stored.txHash);
      if (outcome.status === "success") {
        this.d.store.putClaimCall(key, hash, stored.txHash, "success", this.d.now());
        return { txHash: stored.txHash, status: "success" };
      }
    }
    return { txHash: stored.txHash, status: stored.status };
  }

  private finish(key: string, hash: string, txHash: string, outcome: TxOutcome, onSuccess: () => void): { txHash: string; status: "success" | "pending" } {
    if (outcome.status === "pending") return { txHash, status: "pending" };
    if (outcome.status === "failed") throw new ApiError("transaction_failed", "the transaction failed on chain", { cause: outcome.cause });
    this.d.store.putClaimCall(key, hash, txHash, "success", this.d.now());
    onSuccess();
    return { txHash, status: "success" };
  }
}

export function toView(d: ClaimRecord): ClaimView {
  return {
    claimId: d.claimId, sender: d.sender, recipient: d.recipient, recipientIsPhone: d.recipient === null, amount: d.amount.toString(), reason: d.reason,
    createdAt: d.createdAt, expiresAt: d.expiresAt, state: d.state, createTxHash: d.createTxHash, settleTxHash: d.state === "refunded" ? d.refundTxHash : d.settleTxHash,
  };
}
