/**
 * The prepare / submit / status state machine shared by `/v1/transfers/*` and `/v1/drops/*`: the relay builds a call, the
 * user's account signs one authorization entry, the relay checks that entry is the one it prepared and sends it. What
 * differs between the two (which call, which preconditions, what happens when it lands) is a `CallStrategy`.
 */
import { randomBytes } from "node:crypto";
import { entryDifferences, entryFromBase64, entryToBase64, signatureExpirationOf } from "../entries.js";
import type { ChainGateway, SentTransfer, TxOutcome } from "./chain.js";
import { ApiError, type ErrorCode } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { ExpectedInvocation, Policy } from "./policy.js";
import { requestHash } from "./requestHash.js";
import type { SubmitRequest, TransferState } from "./schemas.js";
import { MAX_STRIKES, type Store, type StoredFailure, type TransferRecord } from "./store.js";

export interface PreparedServiceDeps {
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  mutex: KeyedMutex;
  now: () => number;
  limitAccount: (key: string) => void;
  preparedTtlMs: number;
  newPreparedId?: () => string;
}

/** What one kind of prepared call has to say; everything else is the shared state machine below. */
export interface CallStrategy<Req extends { idempotencyKey: string }> {
  /** Stored in the record. A strategy only ever sees records of its own kinds (`kinds`). */
  kinds: readonly string[];
  /** The signer's account: rate-limit key and the entry's credentials. */
  account(req: Req): string;
  kindOf(req: Req): string;
  /** Parts of the request that must not change under one idempotency key. */
  hashParts(req: Req): string[];
  /** Preconditions, run only for a new prepare. Throws ApiError. */
  precheck(req: Req): Promise<void>;
  /** The columns of the new record. */
  describe(req: Req): { from: string; to: string; amount: bigint; params: string | null };
  /** Recording-mode simulation of the call. */
  record(req: Req): Promise<{ entryXdr: string; latestLedger: number }>;
  /** The invocation tree the recorded entry must be. */
  expected(req: Req): ExpectedInvocation;
  /** Rebuilds the request from a stored record, for submit. */
  fromRecord(t: TransferRecord): Req;
  /** Sends the signed call. `onSent` runs as soon as the network accepted the transaction. */
  send(req: Req, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer>;
  /** The transaction reached a final state (success or failed) for this record. */
  finished?(t: TransferRecord, outcome: "success" | "failed", txHash: string): Promise<void> | void;
}

export interface PrepareView {
  preparedId: string;
  authEntryXdr: string;
  latestLedger: number;
  networkPassphrase: string;
}

export interface StatusView {
  preparedId: string;
  status: TransferState;
  txHash: string | null;
  error?: StoredFailure;
}

const defaultPreparedId = (): string => `prep_${randomBytes(16).toString("hex")}`;

/**
 * Errors that mean "the client sent something wrong" and so cost a prepared transfer one strike (D-028). On
 * the submit path `invalid_request` is only thrown for an entry that cannot be decoded or whose expiration
 * differs from the request's. `network_error`, `rate_limited`, `not_found`, `expired`, `conflict` and
 * `internal` are not the client's doing and never count.
 */
const STRIKE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["entry_mismatch", "expired_signature", "simulation_failed", "invalid_request"]);

export class PreparedCallService<Req extends { idempotencyKey: string }> {
  constructor(protected readonly d: PreparedServiceDeps, protected readonly strategy: CallStrategy<Req>) {}

  prepare(req: Req): Promise<PrepareView> {
    const account = this.strategy.account(req);
    this.d.limitAccount(account);
    const hash = requestHash([this.strategy.kindOf(req), ...this.strategy.hashParts(req)]);

    return this.d.mutex.run(`prepare:${req.idempotencyKey}`, async () => {
      const existing = this.d.store.getTransferByKey(req.idempotencyKey);
      if (existing && !this.strategy.kinds.includes(existing.kind ?? "transfer")) {
        throw new ApiError("conflict", "idempotencyKey was already used for a different kind of request");
      }
      if (existing) {
        if (existing.requestHash !== hash) throw new ApiError("conflict", "idempotencyKey was already used with a different request");
        return this.prepareView(existing);
      }

      this.d.policy.assertKnownAccount(account);
      await this.strategy.precheck(req);
      const recorded = await this.strategy.record(req);
      this.d.policy.assertEntryMatches(entryFromBase64(recorded.entryXdr), account, this.strategy.expected(req));
      const columns = this.strategy.describe(req);

      const now = this.d.now();
      const record: TransferRecord = {
        preparedId: (this.d.newPreparedId ?? defaultPreparedId)(),
        idempotencyKey: req.idempotencyKey,
        requestHash: hash,
        from: columns.from,
        to: columns.to,
        amount: columns.amount,
        kind: this.strategy.kindOf(req),
        params: columns.params,
        entryXdr: recorded.entryXdr,
        latestLedger: recorded.latestLedger,
        state: "prepared",
        signedEntryXdr: null,
        txHash: null,
        failure: null,
        strikes: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.d.store.insertTransfer(record);
      return this.prepareView(record);
    });
  }

  /**
   * One submit per prepared transfer at a time. A repeat after the transaction was sent never sends a
   * second one: it returns the stored result, or `conflict` if the entry is a different one. A rejected
   * submit costs a strike; the third closes the transfer (D-028).
   */
  submit(req: SubmitRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    return this.d.mutex.run(`transfer:${req.preparedId}`, async () => {
      const t = this.mustGet(req.preparedId);
      this.d.limitAccount(t.from);
      // First check after the lookup: a closed transfer answers the same whatever is sent, and nothing reaches the chain.
      if (t.state === "rejected") {
        throw new ApiError("conflict", `this prepared transfer was closed after ${MAX_STRIKES} rejected submits; prepare a new one`);
      }
      try {
        return await this.submitOnce(t, req);
      } catch (e) {
        throw e instanceof ApiError && STRIKE_CODES.has(e.code) ? this.strike(t, e) : e;
      }
    });
  }

  private async submitOnce(t: TransferRecord, req: SubmitRequest): Promise<{ txHash: string; status: "success" | "pending" }> {
    let signed;
    try {
      signed = entryFromBase64(req.signedAuthEntryXdr);
    } catch {
      throw new ApiError("invalid_request", "signedAuthEntryXdr is not a valid authorization entry");
    }
    const signedXdr = entryToBase64(signed);

    if (t.state !== "prepared") return this.replay(t, signedXdr);
    if (this.expired(t)) throw new ApiError("expired", "the prepared transfer has expired; prepare it again");

    const differences = entryDifferences(entryFromBase64(t.entryXdr), signed);
    if (differences.length > 0) {
      throw new ApiError("entry_mismatch", `the signed entry differs from the prepared entry in: ${differences.join(", ")}`);
    }
    if (signatureExpirationOf(signed) !== req.signatureExpirationLedger) {
      throw new ApiError("invalid_request", "signatureExpirationLedger does not match the expiration inside signedAuthEntryXdr");
    }
    const latest = await this.d.chain.latestLedger();
    if (req.signatureExpirationLedger <= latest) {
      throw new ApiError("expired_signature", `signatureExpirationLedger ${req.signatureExpirationLedger} is not after the current ledger ${latest}`);
    }

    const sent = await this.strategy.send(
      this.strategy.fromRecord(t),
      signedXdr,
      (txHash) => this.d.store.markPending(t.preparedId, signedXdr, txHash, this.d.now()),
    );
    return this.settle(t, sent.txHash, sent.outcome);
  }

  /**
   * Records one rejected submit and returns the error to throw. Strikes 1 and 2 leave the transfer
   * `prepared` and the error unchanged. The third closes it; the same error is returned with a note, and
   * the reason is kept so `GET` can show it. Nothing is counted if the transfer is no longer `prepared`.
   */
  private strike(t: TransferRecord, e: ApiError): ApiError {
    const closing: StoredFailure = { code: e.code, message: e.message, ...(e.causeText ? { cause: e.causeText } : {}) };
    const after = this.d.store.recordStrike(t.preparedId, closing, this.d.now());
    if (after?.state !== "rejected") return e;
    return new ApiError(e.code, `${e.message}. This was rejected submit ${MAX_STRIKES} of ${MAX_STRIKES}: the prepared transfer is closed, prepare a new one`, {
      ...(e.causeText ? { cause: e.causeText } : {}),
      headers: e.headers,
    });
  }

  async status(preparedId: string): Promise<StatusView> {
    let t = this.mustGet(preparedId);
    this.d.limitAccount(t.from);
    if (t.state === "prepared" && this.expired(t)) throw new ApiError("expired", "the prepared transfer has expired");
    if (t.state === "pending") {
      await this.refresh(t);
      t = this.mustGet(preparedId);
    }
    return {
      preparedId: t.preparedId,
      status: t.state,
      txHash: t.txHash,
      ...((t.state === "failed" || t.state === "rejected") && t.failure ? { error: t.failure } : {}),
    };
  }

  // --- internals -----------------------------------------------------------

  private mustGet(preparedId: string): TransferRecord {
    const t = this.d.store.getTransfer(preparedId);
    if (!t || !this.strategy.kinds.includes(t.kind ?? "transfer")) throw new ApiError("not_found", "unknown preparedId");
    return t;
  }

  private expired(t: TransferRecord): boolean {
    return this.d.now() - t.createdAt > this.d.preparedTtlMs;
  }

  private prepareView(t: TransferRecord): PrepareView {
    return { preparedId: t.preparedId, authEntryXdr: t.entryXdr, latestLedger: t.latestLedger, networkPassphrase: this.d.chain.networkPassphrase };
  }

  /** Same signed entry again: the stored answer. Another entry: conflict. Never a second transaction. */
  private async replay(t: TransferRecord, signedXdr: string): Promise<{ txHash: string; status: "success" | "pending" }> {
    if (t.signedEntryXdr !== signedXdr) {
      throw new ApiError("conflict", "this prepared transfer was already submitted with a different signed entry");
    }
    if (t.state === "pending") await this.refresh(t);
    const latest = this.mustGet(t.preparedId);
    if (latest.state === "failed") throw this.failureError(latest.failure);
    return { txHash: latest.txHash!, status: latest.state === "success" ? "success" : "pending" };
  }

  /** Asks the network about a pending transaction and stores a final answer. */
  private async refresh(t: TransferRecord): Promise<void> {
    if (!t.txHash) return;
    const outcome = await this.d.chain.getTransaction(t.txHash);
    if (outcome.status === "pending") return;
    const won = this.d.store.markFinished(t.preparedId, outcome.status, outcome.status === "failed" ? this.toFailure(outcome) : null, this.d.now());
    if (won) await this.strategy.finished?.(t, outcome.status, t.txHash);
  }

  private async settle(t: TransferRecord, txHash: string, outcome: TxOutcome): Promise<{ txHash: string; status: "success" | "pending" }> {
    if (outcome.status === "pending") return { txHash, status: "pending" };
    if (outcome.status === "success") {
      if (this.d.store.markFinished(t.preparedId, "success", null, this.d.now())) await this.strategy.finished?.(t, "success", txHash);
      return { txHash, status: "success" };
    }
    const failure = this.toFailure(outcome);
    if (this.d.store.markFinished(t.preparedId, "failed", failure, this.d.now())) await this.strategy.finished?.(t, "failed", txHash);
    throw this.failureError(failure);
  }

  private toFailure(outcome: Extract<TxOutcome, { status: "failed" }>): StoredFailure {
    return { code: "transaction_failed", message: "the transaction failed on chain", cause: outcome.cause };
  }

  private failureError(f: StoredFailure | null): ApiError {
    return new ApiError("transaction_failed", f?.message ?? "the transaction failed on chain", f?.cause ? { cause: f.cause } : {});
  }
}
