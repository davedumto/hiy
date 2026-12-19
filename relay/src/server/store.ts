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
  /** What this prepared call is: "transfer" (v1), or a drop call: "drop-create", "drop-claim", "drop-decline". Defaults to "transfer". */
  kind?: string;
  /** JSON of the parameters of a drop call (the transfer's are in `from`, `to` and `amount`). */
  params?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type DropState = "open" | "claimed" | "declined" | "refunded";

/** What the relay keeps about a drop. The escrow contract is the truth for `state`; this follows it. */
export interface DropRecord {
  dropId: string;
  sender: string;
  /** Null for a recipient not yet on Hiy (a phone drop). */
  recipient: string | null;
  /** E.164, kept only for a phone drop so the claimant can be verified. Never returned by any endpoint. */
  phone: string | null;
  amount: bigint;
  reason: string;
  createdAt: number;
  expiresAt: number;
  state: DropState;
  createTxHash: string | null;
  settleTxHash: string | null;
  /** Set when a refund was sent, so a second job run does not send another. */
  refundTxHash: string | null;
}

export interface PhoneCodeRecord {
  id: number;
  dropId: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  used: boolean;
  createdAt: number;
}

export interface SponsoredRecord {
  txHash: string;
  kind: string;
  account: string | null;
  dropId: string | null;
  createdAt: number;
}

/** Rejected submits one prepared transfer survives (D-028). */
export const MAX_STRIKES = 3;

const SCHEMA_VERSION = 3;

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

/** v2 -> v3: drop calls share the prepared-call table (kind, params), and the drop, phone-code and sponsorship tables. */
const MIGRATE_V2_TO_V3 = `
ALTER TABLE prepared_transfers ADD COLUMN kind TEXT NOT NULL DEFAULT 'transfer';
ALTER TABLE prepared_transfers ADD COLUMN params_json TEXT;
`;

const DROP_TABLES = `
CREATE TABLE IF NOT EXISTS drops (
  drop_id        TEXT PRIMARY KEY,
  sender         TEXT NOT NULL,
  recipient      TEXT,
  phone          TEXT,
  amount         TEXT NOT NULL,
  reason         TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('open','claimed','declined','refunded')),
  create_tx_hash TEXT,
  settle_tx_hash TEXT,
  refund_tx_hash TEXT
);
CREATE INDEX IF NOT EXISTS drops_sender ON drops (sender);
CREATE INDEX IF NOT EXISTS drops_recipient ON drops (recipient);
CREATE INDEX IF NOT EXISTS drops_open_expiry ON drops (state, expires_at);
CREATE TABLE IF NOT EXISTS phone_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  drop_id    TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS phone_codes_drop ON phone_codes (drop_id, created_at);
CREATE TABLE IF NOT EXISTS drop_calls (
  idempotency_key TEXT PRIMARY KEY,
  request_hash    TEXT NOT NULL,
  tx_hash         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('success','pending')),
  created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sponsored_txs (
  tx_hash    TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  account    TEXT,
  drop_id    TEXT,
  created_at INTEGER NOT NULL
);
`;

interface DropRow {
  drop_id: string; sender: string; recipient: string | null; phone: string | null; amount: string; reason: string;
  created_at: number; expires_at: number; state: DropState; create_tx_hash: string | null; settle_tx_hash: string | null; refund_tx_hash: string | null;
}
interface PhoneCodeRow { id: number; drop_id: string; code_hash: string; expires_at: number; attempts: number; used: number; created_at: number }

interface AccountRow { address: string; credential_id: string; public_key: string; deploy_tx_hash: string | null; created_at: number }
interface DeployRow { idempotency_key: string; request_hash: string; address: string; tx_hash: string | null; created_at: number }
interface TransferRow {
  prepared_id: string; idempotency_key: string; request_hash: string; from_address: string; to_address: string;
  amount: string; entry_xdr: string; latest_ledger: number; state: TransferState; signed_entry_xdr: string | null;
  tx_hash: string | null; failure_json: string | null; strikes: number; kind: string; params_json: string | null; created_at: number; updated_at: number;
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
      if (from === 0) this.db.exec(preparedTransfersTable("prepared_transfers") + MIGRATE_V2_TO_V3);
      if (from === 1) this.db.exec(MIGRATE_V1_TO_V2 + MIGRATE_V2_TO_V3);
      if (from === 2) this.db.exec(MIGRATE_V2_TO_V3);
      this.db.exec(DROP_TABLES);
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
           latest_ledger, state, signed_entry_xdr, tx_hash, failure_json, strikes, kind, params_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.preparedId, t.idempotencyKey, t.requestHash, t.from, t.to, t.amount.toString(), t.entryXdr, t.latestLedger,
        t.state, t.signedEntryXdr, t.txHash, t.failure ? JSON.stringify(t.failure) : null, t.strikes, t.kind ?? "transfer", t.params ?? null,
        t.createdAt, t.updatedAt,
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
      kind: r.kind, params: r.params_json, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  // drops ----------------------------------------------------------------------

  /** Records a drop. A second insert of the same id is ignored (the first record stands). */
  insertDrop(d: DropRecord): void {
    this.db
      .prepare(
        `INSERT INTO drops (drop_id, sender, recipient, phone, amount, reason, created_at, expires_at, state, create_tx_hash, settle_tx_hash, refund_tx_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (drop_id) DO NOTHING`,
      )
      .run(d.dropId, d.sender, d.recipient, d.phone, d.amount.toString(), d.reason, d.createdAt, d.expiresAt, d.state, d.createTxHash, d.settleTxHash, d.refundTxHash);
  }

  getDrop(dropId: string): DropRecord | undefined {
    return this.toDrop(this.db.prepare("SELECT * FROM drops WHERE drop_id = ?").get(dropId) as DropRow | undefined);
  }

  /** Drops where `account` is the sender or the recipient, newest first. */
  listDrops(account: string, limit: number): DropRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM drops WHERE sender = ? OR recipient = ? ORDER BY created_at DESC, drop_id DESC LIMIT ?")
      .all(account, account, limit) as DropRow[];
    return rows.map((r) => this.toDrop(r)!);
  }

  /** Drops held as open whose expiry is at or before `nowSeconds`: the refund job's work list. */
  openDropsExpiredBy(nowSeconds: number, limit: number): DropRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM drops WHERE state = 'open' AND expires_at <= ? ORDER BY expires_at ASC LIMIT ?")
      .all(nowSeconds, limit) as DropRow[];
    return rows.map((r) => this.toDrop(r)!);
  }

  /** open -> a final state, with the transaction that did it. False when the drop was no longer open (first writer wins). */
  settleDrop(dropId: string, state: Exclude<DropState, "open">, txHash: string | null): boolean {
    const column = state === "refunded" ? "refund_tx_hash" : "settle_tx_hash";
    return this.db.prepare(`UPDATE drops SET state = ?, ${column} = COALESCE(?, ${column}) WHERE drop_id = ? AND state = 'open'`).run(state, txHash, dropId).changes === 1;
  }

  /** Remembers the refund sent for a drop, before its result is known. A resend after a failed one replaces the hash. */
  markRefundSent(dropId: string, txHash: string): void {
    this.db.prepare("UPDATE drops SET refund_tx_hash = ? WHERE drop_id = ? AND state = 'open'").run(txHash, dropId);
  }

  setDropCreateTx(dropId: string, txHash: string): void {
    this.db.prepare("UPDATE drops SET create_tx_hash = ? WHERE drop_id = ?").run(txHash, dropId);
  }

  private toDrop(r: DropRow | undefined): DropRecord | undefined {
    if (!r) return undefined;
    return {
      dropId: r.drop_id, sender: r.sender, recipient: r.recipient, phone: r.phone, amount: BigInt(r.amount), reason: r.reason,
      createdAt: r.created_at, expiresAt: r.expires_at, state: r.state, createTxHash: r.create_tx_hash, settleTxHash: r.settle_tx_hash,
      refundTxHash: r.refund_tx_hash,
    };
  }

  // phone codes -----------------------------------------------------------------

  insertPhoneCode(dropId: string, codeHash: string, expiresAt: number, now: number): void {
    this.db.prepare("INSERT INTO phone_codes (drop_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)").run(dropId, codeHash, expiresAt, now);
  }

  /** The newest code for a drop that is not used up. */
  latestOpenPhoneCode(dropId: string): PhoneCodeRecord | undefined {
    const r = this.db.prepare("SELECT * FROM phone_codes WHERE drop_id = ? AND used = 0 ORDER BY id DESC LIMIT 1").get(dropId) as PhoneCodeRow | undefined;
    return r && { id: r.id, dropId: r.drop_id, codeHash: r.code_hash, expiresAt: r.expires_at, attempts: r.attempts, used: r.used === 1, createdAt: r.created_at };
  }

  countPhoneCodesSince(dropId: string, since: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM phone_codes WHERE drop_id = ? AND created_at >= ?").get(dropId, since) as { n: number }).n;
  }

  bumpPhoneAttempts(id: number): number {
    this.db.prepare("UPDATE phone_codes SET attempts = attempts + 1 WHERE id = ?").run(id);
    return (this.db.prepare("SELECT attempts FROM phone_codes WHERE id = ?").get(id) as { attempts: number }).attempts;
  }

  /** Uses a code up. False if it was already used (two verifications racing: one wins). */
  usePhoneCode(id: number): boolean {
    return this.db.prepare("UPDATE phone_codes SET used = 1 WHERE id = ? AND used = 0").run(id).changes === 1;
  }

  // unsigned drop calls (attested claim, refund), for idempotency -----------------------------

  getDropCall(key: string): { requestHash: string; txHash: string; status: "success" | "pending" } | undefined {
    const r = this.db.prepare("SELECT * FROM drop_calls WHERE idempotency_key = ?").get(key) as { request_hash: string; tx_hash: string; status: "success" | "pending" } | undefined;
    return r && { requestHash: r.request_hash, txHash: r.tx_hash, status: r.status };
  }

  putDropCall(key: string, requestHash: string, txHash: string, status: "success" | "pending", now: number): void {
    this.db
      .prepare("INSERT INTO drop_calls (idempotency_key, request_hash, tx_hash, status, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (idempotency_key) DO UPDATE SET status = excluded.status WHERE request_hash = excluded.request_hash")
      .run(key, requestHash, txHash, status, now);
  }

  // sponsorship log ---------------------------------------------------------------

  recordSponsored(r: SponsoredRecord): void {
    this.db.prepare("INSERT OR IGNORE INTO sponsored_txs (tx_hash, kind, account, drop_id, created_at) VALUES (?, ?, ?, ?, ?)").run(r.txHash, r.kind, r.account, r.dropId, r.createdAt);
  }

  listSponsored(limit: number): SponsoredRecord[] {
    const rows = this.db.prepare("SELECT * FROM sponsored_txs ORDER BY created_at DESC, tx_hash LIMIT ?").all(limit) as Array<{ tx_hash: string; kind: string; account: string | null; drop_id: string | null; created_at: number }>;
    return rows.map((r) => ({ txHash: r.tx_hash, kind: r.kind, account: r.account, dropId: r.drop_id, createdAt: r.created_at }));
  }
}
