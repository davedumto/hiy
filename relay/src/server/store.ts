/**
 * SQLite persistence (better-sqlite3, synchronous). Public data only: addresses, public keys,
 * transaction hashes and the authorization entries the relay prepared. No secret is ever stored.
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { TransferState } from "./schemas.js";

export interface AccountRecord {
  address: string;
  credentialId: string;
  publicKey: string;
  /** Null when the relay did not send the deploy transaction (the account was already on chain). */
  deployTxHash: string | null;
  createdAt: number;
}

export interface DeployRecord {
  idempotencyKey: string;
  requestHash: string;
  address: string;
  txHash: string | null;
  createdAt: number;
}

export interface StoredFailure {
  code: string;
  message: string;
  cause?: string;
}

export interface TransferRecord {
  preparedId: string;
  idempotencyKey: string;
  requestHash: string;
  from: string;
  to: string;
  amount: bigint;
  entryXdr: string;
  latestLedger: number;
  state: TransferState;
  /** Set once a transaction has been sent. */
  signedEntryXdr: string | null;
  txHash: string | null;
  failure: StoredFailure | null;
  /** Rejected submissions so far (D-028). The transfer becomes `rejected` at `MAX_STRIKES`. */
  strikes: number;
  createdAt: number;
  updatedAt: number;
}

/** Rejected submits one prepared transfer survives (D-028). */
export const MAX_STRIKES = 3;

const SCHEMA_VERSION = 2;

/** The prepared-transfers table. A function of the name so the v1 -> v2 migration can build the new table beside the old one. */
const preparedTransfersTable = (name: string): string => `
CREATE TABLE ${name} (
  prepared_id      TEXT PRIMARY KEY,
  idempotency_key  TEXT NOT NULL UNIQUE,
  request_hash     TEXT NOT NULL,
  from_address     TEXT NOT NULL,
  to_address       TEXT NOT NULL,
  amount           TEXT NOT NULL,
  entry_xdr        TEXT NOT NULL,
  latest_ledger    INTEGER NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('prepared','pending','success','failed','rejected')),
  signed_entry_xdr TEXT,
  tx_hash          TEXT,
  failure_json     TEXT,
  strikes          INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  address        TEXT PRIMARY KEY,
  credential_id  TEXT NOT NULL,
  public_key     TEXT NOT NULL,
  deploy_tx_hash TEXT,
  created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deploy_requests (
  idempotency_key TEXT PRIMARY KEY,
  request_hash    TEXT NOT NULL,
  address         TEXT NOT NULL,
  tx_hash         TEXT,
  created_at      INTEGER NOT NULL
);
`;

/**
 * v1 -> v2: `rejected` joined the allowed states and `strikes` was added. SQLite cannot change a CHECK
 * constraint, so the table is rebuilt (create new, copy, drop old, rename) inside one transaction.
 */
const MIGRATE_V1_TO_V2 = `
${preparedTransfersTable("prepared_transfers_v2")}
INSERT INTO prepared_transfers_v2 (prepared_id, idempotency_key, request_hash, from_address, to_address, amount, entry_xdr,
  latest_ledger, state, signed_entry_xdr, tx_hash, failure_json, strikes, created_at, updated_at)
SELECT prepared_id, idempotency_key, request_hash, from_address, to_address, amount, entry_xdr,
  latest_ledger, state, signed_entry_xdr, tx_hash, failure_json, 0, created_at, updated_at FROM prepared_transfers;
DROP TABLE prepared_transfers;
ALTER TABLE prepared_transfers_v2 RENAME TO prepared_transfers;
`;

interface AccountRow { address: string; credential_id: string; public_key: string; deploy_tx_hash: string | null; created_at: number }
interface DeployRow { idempotency_key: string; request_hash: string; address: string; tx_hash: string | null; created_at: number }
interface TransferRow {
  prepared_id: string; idempotency_key: string; request_hash: string; from_address: string; to_address: string;
  amount: string; entry_xdr: string; latest_ledger: number; state: TransferState; signed_entry_xdr: string | null;
  tx_hash: string | null; failure_json: string | null; strikes: number; created_at: number; updated_at: number;
}

export class Store {
  private readonly db: Database.Database;

  /** `path` is a file path, or ":memory:" for tests. A file's directory is created if missing. */
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version > SCHEMA_VERSION) throw new Error(`database schema v${version} is newer than this relay understands (v${SCHEMA_VERSION})`);
    this.migrate(version);
  }

  private migrate(from: number): void {
    this.db.transaction(() => {
      this.db.exec(SCHEMA);
      if (from === 0) this.db.exec(preparedTransfersTable("prepared_transfers"));
      if (from === 1) this.db.exec(MIGRATE_V1_TO_V2);
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
  }

  close(): void {
    this.db.close();
  }

  // accounts ---------------------------------------------------------------

  getAccount(address: string): AccountRecord | undefined {
    const r = this.db.prepare("SELECT * FROM accounts WHERE address = ?").get(address) as AccountRow | undefined;
    return r && { address: r.address, credentialId: r.credential_id, publicKey: r.public_key, deployTxHash: r.deploy_tx_hash, createdAt: r.created_at };
  }

  /** Records an account. An existing row is kept as is, so a known deploy hash is never overwritten with null. */
  putAccount(a: AccountRecord): AccountRecord {
    this.db
      .prepare("INSERT OR IGNORE INTO accounts (address, credential_id, public_key, deploy_tx_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(a.address, a.credentialId, a.publicKey, a.deployTxHash, a.createdAt);
    return this.getAccount(a.address)!;
  }

  // deploy requests ----------------------------------------------------------

  getDeployRequest(key: string): DeployRecord | undefined {
    const r = this.db.prepare("SELECT * FROM deploy_requests WHERE idempotency_key = ?").get(key) as DeployRow | undefined;
    return r && { idempotencyKey: r.idempotency_key, requestHash: r.request_hash, address: r.address, txHash: r.tx_hash, createdAt: r.created_at };
  }

  putDeployRequest(d: DeployRecord): void {
    this.db
      .prepare("INSERT INTO deploy_requests (idempotency_key, request_hash, address, tx_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(d.idempotencyKey, d.requestHash, d.address, d.txHash, d.createdAt);
  }

  // prepared transfers -------------------------------------------------------

  getTransfer(preparedId: string): TransferRecord | undefined {
    return this.toTransfer(this.db.prepare("SELECT * FROM prepared_transfers WHERE prepared_id = ?").get(preparedId) as TransferRow | undefined);
  }

  getTransferByKey(idempotencyKey: string): TransferRecord | undefined {
    return this.toTransfer(this.db.prepare("SELECT * FROM prepared_transfers WHERE idempotency_key = ?").get(idempotencyKey) as TransferRow | undefined);
  }

  insertTransfer(t: TransferRecord): void {
    this.db
      .prepare(
        `INSERT INTO prepared_transfers (prepared_id, idempotency_key, request_hash, from_address, to_address, amount, entry_xdr,
           latest_ledger, state, signed_entry_xdr, tx_hash, failure_json, strikes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.preparedId, t.idempotencyKey, t.requestHash, t.from, t.to, t.amount.toString(), t.entryXdr, t.latestLedger,
        t.state, t.signedEntryXdr, t.txHash, t.failure ? JSON.stringify(t.failure) : null, t.strikes, t.createdAt, t.updatedAt,
      );
  }

  /** prepared -> pending: the transaction has been sent. Written before the relay starts polling. Throws if the row is not `prepared`. */
  markPending(preparedId: string, signedEntryXdr: string, txHash: string, now: number): void {
    const changes = this.db
      .prepare("UPDATE prepared_transfers SET state = 'pending', signed_entry_xdr = ?, tx_hash = ?, updated_at = ? WHERE prepared_id = ? AND state = 'prepared'")
      .run(signedEntryXdr, txHash, now, preparedId).changes;
    if (changes !== 1) throw new Error(`prepared transfer ${preparedId} is not in state prepared`);
  }

  /**
   * pending -> success | failed. Returns false when the row was no longer pending, which happens when
   * a status check and a submit finish the same transfer at once: the first writer wins.
   */
  markFinished(preparedId: string, state: "success" | "failed", failure: StoredFailure | null, now: number): boolean {
    return (
      this.db
        .prepare("UPDATE prepared_transfers SET state = ?, failure_json = ?, updated_at = ? WHERE prepared_id = ? AND state = 'pending'")
        .run(state, failure ? JSON.stringify(failure) : null, now, preparedId).changes === 1
    );
  }

  /**
   * Counts one rejected submit against a `prepared` transfer (D-028). The count and the state change are one
   * statement, so two racing rejections cannot both read "2 strikes" and leave the transfer open. At
   * `MAX_STRIKES` the state becomes `rejected` and `closing` is stored as the reason. Returns the updated
   * record, or undefined when the row is not `prepared` (nothing is counted against a sent transfer).
   */
  recordStrike(preparedId: string, closing: StoredFailure, now: number): TransferRecord | undefined {
    const changes = this.db
      .prepare(
        `UPDATE prepared_transfers
            SET strikes = strikes + 1,
                state = CASE WHEN strikes + 1 >= ? THEN 'rejected' ELSE state END,
                failure_json = CASE WHEN strikes + 1 >= ? THEN ? ELSE failure_json END,
                updated_at = ?
          WHERE prepared_id = ? AND state = 'prepared'`,
      )
      .run(MAX_STRIKES, MAX_STRIKES, JSON.stringify(closing), now, preparedId).changes;
    return changes === 1 ? this.getTransfer(preparedId) : undefined;
  }

  private toTransfer(r: TransferRow | undefined): TransferRecord | undefined {
    if (!r) return undefined;
    return {
      preparedId: r.prepared_id, idempotencyKey: r.idempotency_key, requestHash: r.request_hash, from: r.from_address, to: r.to_address,
      amount: BigInt(r.amount), entryXdr: r.entry_xdr, latestLedger: r.latest_ledger, state: r.state, signedEntryXdr: r.signed_entry_xdr,
      txHash: r.tx_hash, failure: r.failure_json ? (JSON.parse(r.failure_json) as StoredFailure) : null, strikes: r.strikes,
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
}
