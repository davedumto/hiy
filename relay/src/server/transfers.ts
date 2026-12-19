/** `/v1/transfers/prepare`, `/v1/transfers/submit` and `GET /v1/transfers/:preparedId`. */
import { randomBytes } from "node:crypto";
import { entryDifferences, entryFromBase64, entryToBase64, signatureExpirationOf } from "../entries.js";
import type { ChainGateway, TxOutcome } from "./chain.js";
import { ApiError, type ErrorCode } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { Policy } from "./policy.js";
import { requestHash } from "./requestHash.js";
import type { PrepareRequest, SubmitRequest, TransferState } from "./schemas.js";
import { MAX_STRIKES, type Store, type StoredFailure, type TransferRecord } from "./store.js";

export interface TransferServiceDeps {
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  mutex: KeyedMutex;
  now: () => number;
  limitAccount: (key: string) => void;
  preparedTtlMs: number;
  newPreparedId?: () => string;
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

export class TransferService {
  constructor(private readonly d: TransferServiceDeps) {}

  prepare(req: PrepareRequest): Promise<PrepareView> {
    this.d.limitAccount(req.from);
    const hash = requestHash([req.from, req.to, req.amount]);

    return this.d.mutex.run(`prepare:${req.idempotencyKey}`, async () => {
      const existing = this.d.store.getTransferByKey(req.idempotencyKey);
      if (existing) {
        if (existing.requestHash !== hash) throw new ApiError("conflict", "idempotencyKey was already used with a different request");
        return this.prepareView(existing);
      }

      this.d.policy.assertKnownAccount(req.from);
      const transfer = { from: req.from, to: req.to, amount: BigInt(req.amount) };
      const recorded = await this.d.chain.recordTransfer(transfer);
      this.d.policy.assertEntryMatchesTransfer(entryFromBase64(recorded.entryXdr), transfer);

      const now = this.d.now();
      const record: TransferRecord = {
        preparedId: (this.d.newPreparedId ?? defaultPreparedId)(),
        idempotencyKey: req.idempotencyKey,
        requestHash: hash,
        from: req.from,
        to: req.to,
        amount: transfer.amount,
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

    const sent = await this.d.chain.submitTransfer(
      { from: t.from, to: t.to, amount: t.amount },
      signedXdr,
      (txHash) => this.d.store.markPending(t.preparedId, signedXdr, txHash, this.d.now()),
    );
    return this.settle(t.preparedId, sent.txHash, sent.outcome);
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
    if (!t) throw new ApiError("not_found", "unknown preparedId");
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
    this.d.store.markFinished(t.preparedId, outcome.status, outcome.status === "failed" ? this.toFailure(outcome) : null, this.d.now());
  }

  private settle(preparedId: string, txHash: string, outcome: TxOutcome): { txHash: string; status: "success" | "pending" } {
    if (outcome.status === "pending") return { txHash, status: "pending" };
    if (outcome.status === "success") {
      this.d.store.markFinished(preparedId, "success", null, this.d.now());
      return { txHash, status: "success" };
    }
    const failure = this.toFailure(outcome);
    this.d.store.markFinished(preparedId, "failed", failure, this.d.now());
    throw this.failureError(failure);
  }

  private toFailure(outcome: Extract<TxOutcome, { status: "failed" }>): StoredFailure {
    return { code: "transaction_failed", message: "the transaction failed on chain", cause: outcome.cause };
  }

  private failureError(f: StoredFailure | null): ApiError {
    return new ApiError("transaction_failed", f?.message ?? "the transaction failed on chain", f?.cause ? { cause: f.cause } : {});
  }
}
