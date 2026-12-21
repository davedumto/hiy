/**
 * SQLite persistence (better-sqlite3, synchronous). Public data only: addresses, public keys,
 * transaction hashes and the authorization entries the relay prepared. No secret is ever stored.
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { HiyState } from "./schemas.js";
import { RampStore } from "./ramp/rampStore.js";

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

export interface HiyRecord {
  preparedId: string;
  idempotencyKey: string;
  requestHash: string;
  from: string;
  to: string;
  amount: bigint;
  entryXdr: string;
  latestLedger: number;
  state: HiyState;
  /** Set once a transaction has been sent. */
  signedEntryXdr: string | null;
  txHash: string | null;
  failure: StoredFailure | null;
  /** Rejected submissions so far (D-028). The transfer becomes `rejected` at `MAX_STRIKES`. */
  strikes: number;
  /** What this prepared call is: "hiy" (a plain hiy), or a claim call: "claim-create", "claim-accept", "claim-decline". Defaults to "hiy". */
  kind?: string;
  /** JSON of the parameters of a claim call (the transfer's are in `from`, `to` and `amount`). */
  params?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type ClaimState = "open" | "accepted" | "declined" | "refunded";

/** What the relay keeps about a claim. The escrow contract is the truth for `state`; this follows it. */
export interface ClaimRecord {
  claimId: string;
  sender: string;
  /** Null for a recipient not yet on Hiy (a phone claim). */
  recipient: string | null;
  /** E.164, kept only for a phone claim so the claimant can be verified. Never returned by any endpoint. */
  phone: string | null;
  amount: bigint;
  reason: string;
  createdAt: number;
  expiresAt: number;
  state: ClaimState;
  createTxHash: string | null;
  settleTxHash: string | null;
  /** Set when a refund was sent, so a second job run does not send another. */
  refundTxHash: string | null;
  /** The escrow contract this claim was made on. A redeploy leaves older claims on the older contract. */
  escrowId: string;
}

export interface PhoneCodeRecord {
  id: number;
  claimId: string;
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
  claimId: string | null;
  createdAt: number;
}

/** Rejected submits one prepared transfer survives (D-028). */
export const MAX_STRIKES = 3;

const SCHEMA_VERSION = 11;

// legacy-names:begin (older relays' databases; these statements keep the retired names on purpose)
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
CREATE INDEX IF NOT EXISTS accounts_by_credential ON accounts (credential_id);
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

const LEGACY_V3_TABLES = `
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
/**
 * v3 -> v4 (glossary rename, D-058): drop -> claim and transfer -> hiy. Tables, columns, indexes and the stored
 * `kind` and `params_json` values change; every row is kept. The statements above are the databases older relays
 * wrote, so they keep the old names on purpose. SQLite renames a table's indexes' targets but not their names,
 * so the three indexes are dropped and made again.
 */
const MIGRATE_V3_TO_V4 = `
ALTER TABLE prepared_transfers RENAME TO prepared_hiys;
UPDATE prepared_hiys SET kind = 'hiy' WHERE kind = 'transfer';
UPDATE prepared_hiys SET kind = 'claim-' || substr(kind, 6) WHERE kind LIKE 'drop-%';
UPDATE prepared_hiys SET params_json = replace(params_json, '"dropId"', '"claimId"') WHERE params_json IS NOT NULL;
ALTER TABLE drops RENAME TO claims;
ALTER TABLE claims RENAME COLUMN drop_id TO claim_id;
DROP INDEX drops_sender;
DROP INDEX drops_recipient;
DROP INDEX drops_open_expiry;
CREATE INDEX claims_sender ON claims (sender);
CREATE INDEX claims_recipient ON claims (recipient);
CREATE INDEX claims_open_expiry ON claims (state, expires_at);
ALTER TABLE phone_codes RENAME COLUMN drop_id TO claim_id;
DROP INDEX phone_codes_drop;
CREATE INDEX phone_codes_claim ON phone_codes (claim_id, created_at);
ALTER TABLE drop_calls RENAME TO claim_calls;
ALTER TABLE sponsored_txs RENAME COLUMN drop_id TO claim_id;
UPDATE sponsored_txs SET kind = 'hiy' WHERE kind = 'transfer';
`;

/**
 * v4 -> v5 (D-060): the escrow's `claim` is `accept`, so the state `claimed` is `accepted` and the prepared and sponsored
 * kinds follow; and every claim stores the escrow contract it lives on. SQLite cannot change a CHECK constraint, so the
 * claims table is rebuilt. Every claim before v5 was made on the first escrow (the redeploy of D-058 was the only one, and
 * it happened before any claim on it was stored), so those rows get its id.
 */
const FIRST_ESCROW_ID = "CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO";
const MIGRATE_V4_TO_V5 = `
CREATE TABLE claims_v5 (
  claim_id        TEXT PRIMARY KEY,
  sender         TEXT NOT NULL,
  recipient      TEXT,
  phone          TEXT,
  amount         TEXT NOT NULL,
  reason         TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('open','accepted','declined','refunded')),
  create_tx_hash TEXT,
  settle_tx_hash TEXT,
  refund_tx_hash TEXT,
  escrow_id      TEXT NOT NULL
);
INSERT INTO claims_v5
SELECT claim_id, sender, recipient, phone, amount, reason, created_at, expires_at,
  CASE state WHEN 'claimed' THEN 'accepted' ELSE state END, create_tx_hash, settle_tx_hash, refund_tx_hash, '${FIRST_ESCROW_ID}'
FROM claims;
DROP TABLE claims;
ALTER TABLE claims_v5 RENAME TO claims;
CREATE INDEX claims_sender ON claims (sender);
CREATE INDEX claims_recipient ON claims (recipient);
CREATE INDEX claims_open_expiry ON claims (state, expires_at);
UPDATE prepared_hiys SET kind = 'claim-accept' WHERE kind = 'claim-claim';
UPDATE prepared_hiys SET params_json = replace(params_json, '"kind":"claim"', '"kind":"accept"') WHERE params_json IS NOT NULL;
UPDATE sponsored_txs SET kind = 'accept' WHERE kind = 'claim';
`;
// legacy-names:end

/**
 * v5 -> v6 (D-064): tags, the nonces of signed requests, and testnet faucet grants. Only new tables, so every old row is
 * untouched. A tag is stored lower case; one address has at most one tag; a tag given up is locked for 30 days.
 */
const MIGRATE_V8_TO_V9 = `
CREATE TABLE IF NOT EXISTS hiyves (
  id               TEXT PRIMARY KEY,
  idempotency_key  TEXT NOT NULL,
  creator          TEXT NOT NULL,
  name             TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  UNIQUE (creator, idempotency_key)
);
CREATE TABLE IF NOT EXISTS hiyve_members (
  hiyve_id   TEXT NOT NULL REFERENCES hiyves (id),
  address    TEXT NOT NULL,
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (hiyve_id, address)
);
CREATE INDEX IF NOT EXISTS hiyve_members_address ON hiyve_members (address);
CREATE TABLE IF NOT EXISTS bills (
  id               TEXT PRIMARY KEY,
  hiyve_id         TEXT NOT NULL REFERENCES hiyves (id),
  idempotency_key  TEXT NOT NULL,
  creator          TEXT NOT NULL,
  title            TEXT NOT NULL,
  total            TEXT NOT NULL,
  state            TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  settled_at       INTEGER,
  UNIQUE (creator, idempotency_key)
);
CREATE INDEX IF NOT EXISTS bills_hiyve ON bills (hiyve_id, created_at);
CREATE TABLE IF NOT EXISTS bill_shares (
  bill_id           TEXT NOT NULL REFERENCES bills (id),
  address           TEXT NOT NULL,
  amount            TEXT NOT NULL,
  state             TEXT NOT NULL,
  paid_prepared_id  TEXT,
  paid_tx_hash      TEXT,
  paid_at           INTEGER,
  PRIMARY KEY (bill_id, address)
);
CREATE TABLE IF NOT EXISTS bill_events (
  bill_id  TEXT NOT NULL,
  kind     TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (bill_id, kind)
);
`;

/** Ramp orders and the hops of their money through the inbox (D-124, D-125). */
const MIGRATE_V10_TO_V11 = `
CREATE TABLE IF NOT EXISTS ramp_orders (
  id                 TEXT PRIMARY KEY,
  direction          TEXT NOT NULL CHECK (direction IN ('offramp', 'onramp')),
  provider           TEXT NOT NULL,
  account            TEXT NOT NULL,
  state              TEXT NOT NULL,
  raw_status         TEXT NOT NULL DEFAULT '',
  amount_units       TEXT NOT NULL,
  amount_ngn         TEXT,
  provider_order_id  TEXT,
  provider_key       TEXT NOT NULL UNIQUE,
  client_key         TEXT NOT NULL,
  customer_ref       TEXT NOT NULL,
  deposit_address    TEXT,
  bank_label         TEXT,
  expires_at         INTEGER,
  deposit_state      TEXT,
  forward_state      TEXT,
  alert              TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE (account, client_key)
);
CREATE INDEX IF NOT EXISTS ramp_orders_state ON ramp_orders (state);
CREATE TABLE IF NOT EXISTS ramp_hops (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      TEXT NOT NULL REFERENCES ramp_orders (id),
  hop           TEXT NOT NULL,
  tx_hash       TEXT,
  amount_units  TEXT,
  at            INTEGER NOT NULL,
  detail        TEXT
);
CREATE TABLE IF NOT EXISTS ramp_inbox_watch (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  nonzero_since  INTEGER
);
`;

const MIGRATE_V9_TO_V10 = `
CREATE TABLE IF NOT EXISTS avatars (
  account     TEXT PRIMARY KEY,
  bytes       BLOB NOT NULL,
  updated_at  INTEGER NOT NULL
);
`;

const MIGRATE_V7_TO_V8 = `
CREATE TABLE IF NOT EXISTS voice_notes (
  id           TEXT PRIMARY KEY,
  uploader     TEXT NOT NULL,
  recipient    TEXT NOT NULL,
  duration_ms  INTEGER NOT NULL,
  bytes        BLOB NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS voice_notes_uploader ON voice_notes (uploader, created_at);
`;

const MIGRATE_V6_TO_V7 = `
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  address     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_address ON sessions (address);
CREATE TABLE IF NOT EXISTS asks (
  id               TEXT PRIMARY KEY,
  idempotency_key  TEXT NOT NULL,
  asker            TEXT NOT NULL,
  payer            TEXT NOT NULL,
  amount           TEXT NOT NULL,
  reason           TEXT NOT NULL,
  state            TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  paid_prepared_id TEXT,
  paid_tx_hash     TEXT,
  UNIQUE (asker, idempotency_key)
);
CREATE INDEX IF NOT EXISTS asks_asker ON asks (asker, updated_at);
CREATE INDEX IF NOT EXISTS asks_payer ON asks (payer, updated_at);
`;

const MIGRATE_V5_TO_V6 = `
CREATE TABLE IF NOT EXISTS tags (
  tag          TEXT PRIMARY KEY,
  address      TEXT NOT NULL UNIQUE,
  reserved_at  INTEGER NOT NULL,
  changed_at   INTEGER
);
CREATE TABLE IF NOT EXISTS released_tags (
  tag           TEXT PRIMARY KEY,
  released_at   INTEGER NOT NULL,
  locked_until  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS signed_nonces (
  nonce      TEXT PRIMARY KEY,
  address    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS signed_nonces_expiry ON signed_nonces (expires_at);
CREATE TABLE IF NOT EXISTS faucet_grants (
  address     TEXT PRIMARY KEY,
  amount      TEXT NOT NULL,
  tx_hash     TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS faucet_grants_time ON faucet_grants (created_at);
`;

export interface TagRecord { tag: string; address: string; reservedAt: number; changedAt: number | null }
interface TagRow { tag: string; address: string; reserved_at: number; changed_at: number | null }
const toTag = (r: TagRow): TagRecord => ({ tag: r.tag, address: r.address, reservedAt: r.reserved_at, changedAt: r.changed_at });
export interface FaucetGrant { address: string; amount: bigint; txHash: string | null; createdAt: number }
interface FaucetRow { address: string; amount: string; tx_hash: string | null; created_at: number }

interface ClaimRow {
  claim_id: string; sender: string; recipient: string | null; phone: string | null; amount: string; reason: string;
  created_at: number; expires_at: number; state: ClaimState; create_tx_hash: string | null; settle_tx_hash: string | null; refund_tx_hash: string | null;
  escrow_id: string;
}
interface PhoneCodeRow { id: number; claim_id: string; code_hash: string; expires_at: number; attempts: number; used: number; created_at: number }

interface AccountRow { address: string; credential_id: string; public_key: string; deploy_tx_hash: string | null; created_at: number }
interface DeployRow { idempotency_key: string; request_hash: string; address: string; tx_hash: string | null; created_at: number }
interface HiyRow {
  prepared_id: string; idempotency_key: string; request_hash: string; from_address: string; to_address: string;
  amount: string; entry_xdr: string; latest_ledger: number; state: HiyState; signed_entry_xdr: string | null;
  tx_hash: string | null; failure_json: string | null; strikes: number; kind: string; params_json: string | null; created_at: number; updated_at: number;
}

export type AskState = "open" | "paid" | "declined" | "cancelled";

export interface AskRecord {
  id: string;
  idempotencyKey: string;
  /** The wallet that asked, and is paid. */
  asker: string;
  /** The wallet that was asked, and pays. */
  payer: string;
  amount: bigint;
  reason: string;
  state: AskState;
  createdAt: number;
  updatedAt: number;
  paidPreparedId: string | null;
  paidTxHash: string | null;
}

/** A voice note without its bytes. */
export interface VoiceMeta {
  id: string;
  uploader: string;
  recipient: string;
  durationMs: number;
  size: number;
  createdAt: number;
}

interface AskRow {
  id: string; idempotency_key: string; asker: string; payer: string; amount: string; reason: string; state: string;
  created_at: number; updated_at: number; paid_prepared_id: string | null; paid_tx_hash: string | null;
}

const toAsk = (r: AskRow): AskRecord => ({
  id: r.id, idempotencyKey: r.idempotency_key, asker: r.asker, payer: r.payer, amount: BigInt(r.amount), reason: r.reason, state: r.state as AskState,
  createdAt: r.created_at, updatedAt: r.updated_at, paidPreparedId: r.paid_prepared_id, paidTxHash: r.paid_tx_hash,
});

export interface HiyveRecord {
  id: string;
  idempotencyKey: string;
  creator: string;
  name: string;
  createdAt: number;
  /** Everyone in it, the creator first. */
  members: Array<{ address: string; joinedAt: number }>;
}

export type BillState = "open" | "settled";
export type ShareState = "unpaid" | "paid";

export interface BillShareRecord {
  address: string;
  amount: bigint;
  state: ShareState;
  paidPreparedId: string | null;
  paidTxHash: string | null;
  paidAt: number | null;
}

export interface BillRecord {
  id: string;
  hiyveId: string;
  idempotencyKey: string;
  /** Who paid the bill, and is paid back by the others' shares. */
  creator: string;
  title: string;
  total: bigint;
  state: BillState;
  createdAt: number;
  settledAt: number | null;
  shares: BillShareRecord[];
}

export interface SessionRecord {
  tokenHash: string;
  address: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
}

interface SessionRow { token_hash: string; address: string; created_at: number; expires_at: number; revoked_at: number | null }

export class Store {
  private readonly db: Database.Database;

  /** The ramp orders and their hops (D-124). Same database, same transactions. */
  ramp(): RampStore {
    return (this.rampStore ??= new RampStore(this.db));
  }
  private rampStore: RampStore | undefined;

  /** True when the database answers a read. Used by the readiness check. */
  ping(): boolean {
    return this.db.prepare("SELECT 1 AS ok").get() !== undefined;
  }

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
      if (from === 0) this.db.exec(preparedTransfersTable("prepared_transfers") + MIGRATE_V2_TO_V3); // legacy-names:line
      if (from === 1) this.db.exec(MIGRATE_V1_TO_V2 + MIGRATE_V2_TO_V3);
      if (from === 2) this.db.exec(MIGRATE_V2_TO_V3);
      if (from < 3) this.db.exec(LEGACY_V3_TABLES);
      if (from < 4) this.db.exec(MIGRATE_V3_TO_V4);
      if (from < 5) this.db.exec(MIGRATE_V4_TO_V5);
      if (from < 6) this.db.exec(MIGRATE_V5_TO_V6);
      if (from < 7) this.db.exec(MIGRATE_V6_TO_V7);
      if (from < 8) this.db.exec(MIGRATE_V7_TO_V8);
      if (from < 9) this.db.exec(MIGRATE_V8_TO_V9);
      if (from < 10) this.db.exec(MIGRATE_V9_TO_V10);
      if (from < 11) this.db.exec(MIGRATE_V10_TO_V11);
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
  }

  /** A consistent copy of the whole database, taken while the relay runs (SQLite's online backup). */
  async backupTo(path: string): Promise<void> {
    await this.db.backup(path);
  }

  close(): void {
    this.db.close();
  }

  // accounts ---------------------------------------------------------------

  getAccount(address: string): AccountRecord | undefined {
    const r = this.db.prepare("SELECT * FROM accounts WHERE address = ?").get(address) as AccountRow | undefined;
    return r && { address: r.address, credentialId: r.credential_id, publicKey: r.public_key, deployTxHash: r.deploy_tx_hash, createdAt: r.created_at };
  }

  /** The wallet a passkey credential belongs to (the oldest, if one credential was ever recorded twice). */
  getAccountByCredential(credentialId: string): AccountRecord | undefined {
    const r = this.db.prepare("SELECT * FROM accounts WHERE credential_id = ? ORDER BY created_at ASC, address ASC LIMIT 1").get(credentialId) as AccountRow | undefined;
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

  getHiy(preparedId: string): HiyRecord | undefined {
    return this.toHiy(this.db.prepare("SELECT * FROM prepared_hiys WHERE prepared_id = ?").get(preparedId) as HiyRow | undefined);
  }

  getHiyByKey(idempotencyKey: string): HiyRecord | undefined {
    return this.toHiy(this.db.prepare("SELECT * FROM prepared_hiys WHERE idempotency_key = ?").get(idempotencyKey) as HiyRow | undefined);
  }

  /** Plain hiys (not claim calls) that account sent or received and that were sent to the network, newest first. */
  listDirectHiys(account: string, limit: number): HiyRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM prepared_hiys WHERE kind = 'hiy' AND state IN ('pending','success') AND (from_address = ? OR to_address = ?)
         ORDER BY created_at DESC, prepared_id DESC LIMIT ?`,
      )
      .all(account, account, limit) as HiyRow[];
    return rows.map((r) => this.toHiy(r)!);
  }

  insertHiy(t: HiyRecord): void {
    this.db
      .prepare(
        `INSERT INTO prepared_hiys (prepared_id, idempotency_key, request_hash, from_address, to_address, amount, entry_xdr,
           latest_ledger, state, signed_entry_xdr, tx_hash, failure_json, strikes, kind, params_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.preparedId, t.idempotencyKey, t.requestHash, t.from, t.to, t.amount.toString(), t.entryXdr, t.latestLedger,
        t.state, t.signedEntryXdr, t.txHash, t.failure ? JSON.stringify(t.failure) : null, t.strikes, t.kind ?? "hiy", t.params ?? null,
        t.createdAt, t.updatedAt,
      );
  }

  /** prepared -> pending: the transaction has been sent. Written before the relay starts polling. Throws if the row is not `prepared`. */
  markPending(preparedId: string, signedEntryXdr: string, txHash: string, now: number): void {
    const changes = this.db
      .prepare("UPDATE prepared_hiys SET state = 'pending', signed_entry_xdr = ?, tx_hash = ?, updated_at = ? WHERE prepared_id = ? AND state = 'prepared'")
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
        .prepare("UPDATE prepared_hiys SET state = ?, failure_json = ?, updated_at = ? WHERE prepared_id = ? AND state = 'pending'")
        .run(state, failure ? JSON.stringify(failure) : null, now, preparedId).changes === 1
    );
  }

  /**
   * Counts one rejected submit against a `prepared` transfer (D-028). The count and the state change are one
   * statement, so two racing rejections cannot both read "2 strikes" and leave the transfer open. At
   * `MAX_STRIKES` the state becomes `rejected` and `closing` is stored as the reason. Returns the updated
   * record, or undefined when the row is not `prepared` (nothing is counted against a sent transfer).
   */
  recordStrike(preparedId: string, closing: StoredFailure, now: number): HiyRecord | undefined {
    const changes = this.db
      .prepare(
        `UPDATE prepared_hiys
            SET strikes = strikes + 1,
                state = CASE WHEN strikes + 1 >= ? THEN 'rejected' ELSE state END,
                failure_json = CASE WHEN strikes + 1 >= ? THEN ? ELSE failure_json END,
                updated_at = ?
          WHERE prepared_id = ? AND state = 'prepared'`,
      )
      .run(MAX_STRIKES, MAX_STRIKES, JSON.stringify(closing), now, preparedId).changes;
    return changes === 1 ? this.getHiy(preparedId) : undefined;
  }

  private toHiy(r: HiyRow | undefined): HiyRecord | undefined {
    if (!r) return undefined;
    return {
      preparedId: r.prepared_id, idempotencyKey: r.idempotency_key, requestHash: r.request_hash, from: r.from_address, to: r.to_address,
      amount: BigInt(r.amount), entryXdr: r.entry_xdr, latestLedger: r.latest_ledger, state: r.state, signedEntryXdr: r.signed_entry_xdr,
      txHash: r.tx_hash, failure: r.failure_json ? (JSON.parse(r.failure_json) as StoredFailure) : null, strikes: r.strikes,
      kind: r.kind, params: r.params_json, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  // claims ----------------------------------------------------------------------

  /** Records a claim. A second insert of the same id is ignored (the first record stands). */
  insertClaim(d: ClaimRecord): void {
    this.db
      .prepare(
        `INSERT INTO claims (claim_id, sender, recipient, phone, amount, reason, created_at, expires_at, state, create_tx_hash, settle_tx_hash, refund_tx_hash, escrow_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (claim_id) DO NOTHING`,
      )
      .run(d.claimId, d.sender, d.recipient, d.phone, d.amount.toString(), d.reason, d.createdAt, d.expiresAt, d.state, d.createTxHash, d.settleTxHash, d.refundTxHash, d.escrowId);
  }

  getClaim(claimId: string): ClaimRecord | undefined {
    return this.toClaim(this.db.prepare("SELECT * FROM claims WHERE claim_id = ?").get(claimId) as ClaimRow | undefined);
  }

  /** Claims where `account` is the sender or the recipient, newest first. */
  listClaims(account: string, limit: number): ClaimRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM claims WHERE sender = ? OR recipient = ? ORDER BY created_at DESC, claim_id DESC LIMIT ?")
      .all(account, account, limit) as ClaimRow[];
    return rows.map((r) => this.toClaim(r)!);
  }

  /** Claims held as open whose expiry is at or before `nowSeconds`: the refund job's work list. */
  openClaimsExpiredBy(nowSeconds: number, limit: number): ClaimRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM claims WHERE state = 'open' AND expires_at <= ? ORDER BY expires_at ASC LIMIT ?")
      .all(nowSeconds, limit) as ClaimRow[];
    return rows.map((r) => this.toClaim(r)!);
  }

  /** open -> a final state, with the transaction that did it. False when the claim was no longer open (first writer wins). */
  settleClaim(claimId: string, state: Exclude<ClaimState, "open">, txHash: string | null): boolean {
    const column = state === "refunded" ? "refund_tx_hash" : "settle_tx_hash";
    return this.db.prepare(`UPDATE claims SET state = ?, ${column} = COALESCE(?, ${column}) WHERE claim_id = ? AND state = 'open'`).run(state, txHash, claimId).changes === 1;
  }

  /** Remembers the refund sent for a claim, before its result is known. A resend after a failed one replaces the hash. */
  markRefundSent(claimId: string, txHash: string): void {
    this.db.prepare("UPDATE claims SET refund_tx_hash = ? WHERE claim_id = ? AND state = 'open'").run(txHash, claimId);
  }

  setClaimCreateTx(claimId: string, txHash: string): void {
    this.db.prepare("UPDATE claims SET create_tx_hash = ? WHERE claim_id = ?").run(txHash, claimId);
  }

  private toClaim(r: ClaimRow | undefined): ClaimRecord | undefined {
    if (!r) return undefined;
    return {
      claimId: r.claim_id, sender: r.sender, recipient: r.recipient, phone: r.phone, amount: BigInt(r.amount), reason: r.reason,
      createdAt: r.created_at, expiresAt: r.expires_at, state: r.state, createTxHash: r.create_tx_hash, settleTxHash: r.settle_tx_hash,
      refundTxHash: r.refund_tx_hash, escrowId: r.escrow_id,
    };
  }

  // phone codes -----------------------------------------------------------------

  insertPhoneCode(claimId: string, codeHash: string, expiresAt: number, now: number): void {
    this.db.prepare("INSERT INTO phone_codes (claim_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)").run(claimId, codeHash, expiresAt, now);
  }

  /** The newest code for a claim that is not used up. */
  latestOpenPhoneCode(claimId: string): PhoneCodeRecord | undefined {
    const r = this.db.prepare("SELECT * FROM phone_codes WHERE claim_id = ? AND used = 0 ORDER BY id DESC LIMIT 1").get(claimId) as PhoneCodeRow | undefined;
    return r && { id: r.id, claimId: r.claim_id, codeHash: r.code_hash, expiresAt: r.expires_at, attempts: r.attempts, used: r.used === 1, createdAt: r.created_at };
  }

  countPhoneCodesSince(claimId: string, since: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM phone_codes WHERE claim_id = ? AND created_at >= ?").get(claimId, since) as { n: number }).n;
  }

  bumpPhoneAttempts(id: number): number {
    this.db.prepare("UPDATE phone_codes SET attempts = attempts + 1 WHERE id = ?").run(id);
    return (this.db.prepare("SELECT attempts FROM phone_codes WHERE id = ?").get(id) as { attempts: number }).attempts;
  }

  /** Uses a code up. False if it was already used (two verifications racing: one wins). */
  usePhoneCode(id: number): boolean {
    return this.db.prepare("UPDATE phone_codes SET used = 1 WHERE id = ? AND used = 0").run(id).changes === 1;
  }

  // unsigned claim calls (attested claim, refund), for idempotency -----------------------------

  getClaimCall(key: string): { requestHash: string; txHash: string; status: "success" | "pending" } | undefined {
    const r = this.db.prepare("SELECT * FROM claim_calls WHERE idempotency_key = ?").get(key) as { request_hash: string; tx_hash: string; status: "success" | "pending" } | undefined;
    return r && { requestHash: r.request_hash, txHash: r.tx_hash, status: r.status };
  }

  putClaimCall(key: string, requestHash: string, txHash: string, status: "success" | "pending", now: number): void {
    this.db
      .prepare("INSERT INTO claim_calls (idempotency_key, request_hash, tx_hash, status, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (idempotency_key) DO UPDATE SET status = excluded.status WHERE request_hash = excluded.request_hash")
      .run(key, requestHash, txHash, status, now);
  }

  // sponsorship log ---------------------------------------------------------------

  recordSponsored(r: SponsoredRecord): void {
    this.db.prepare("INSERT OR IGNORE INTO sponsored_txs (tx_hash, kind, account, claim_id, created_at) VALUES (?, ?, ?, ?, ?)").run(r.txHash, r.kind, r.account, r.claimId, r.createdAt);
  }

  // tags --------------------------------------------------------------------------

  getTag(tag: string): TagRecord | undefined {
    const r = this.db.prepare("SELECT * FROM tags WHERE tag = ?").get(tag) as TagRow | undefined;
    return r && toTag(r);
  }

  getTagOf(address: string): TagRecord | undefined {
    const r = this.db.prepare("SELECT * FROM tags WHERE address = ?").get(address) as TagRow | undefined;
    return r && toTag(r);
  }

  /** Seconds until which `tag` is locked after being given up, or 0 when it is not locked. */
  tagLockedUntil(tag: string, now: number): number {
    const r = this.db.prepare("SELECT locked_until FROM released_tags WHERE tag = ?").get(tag) as { locked_until: number } | undefined;
    return r && r.locked_until > now ? r.locked_until : 0;
  }

  /** Gives `address` a tag it did not have. Throws (a constraint) when the tag or the address is already in the table. */
  insertTag(tag: string, address: string, now: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM released_tags WHERE tag = ? AND locked_until <= ?").run(tag, now);
      this.db.prepare("INSERT INTO tags (tag, address, reserved_at, changed_at) VALUES (?, ?, ?, NULL)").run(tag, address, now);
    })();
  }

  /** Moves `address` from its tag to `next`; the old tag is locked until `lockedUntil`. */
  changeTag(address: string, next: string, now: number, lockedUntil: number): void {
    this.db.transaction(() => {
      const old = this.db.prepare("SELECT tag FROM tags WHERE address = ?").get(address) as { tag: string } | undefined;
      if (!old) throw new Error("the address has no tag");
      this.db.prepare("DELETE FROM released_tags WHERE tag = ? AND locked_until <= ?").run(next, now);
      this.db.prepare("UPDATE tags SET tag = ?, changed_at = ? WHERE address = ?").run(next, now, address);
      this.db.prepare("INSERT OR REPLACE INTO released_tags (tag, released_at, locked_until) VALUES (?, ?, ?)").run(old.tag, now, lockedUntil);
    })();
  }

  // signed requests ----------------------------------------------------------------

  /** Remembers the nonce of a signed request. Returns false when it was used before (a replay). Expired nonces are dropped. */
  useNonce(nonce: string, address: string, expiresAt: number, now: number): boolean {
    this.db.prepare("DELETE FROM signed_nonces WHERE expires_at < ?").run(now);
    return this.db.prepare("INSERT OR IGNORE INTO signed_nonces (nonce, address, expires_at) VALUES (?, ?, ?)").run(nonce, address, expiresAt).changes === 1;
  }

  // faucet --------------------------------------------------------------------------

  getFaucetGrant(address: string): FaucetGrant | undefined {
    const r = this.db.prepare("SELECT * FROM faucet_grants WHERE address = ?").get(address) as FaucetRow | undefined;
    return r && { address: r.address, amount: BigInt(r.amount), txHash: r.tx_hash, createdAt: r.created_at };
  }

  /** Reserves the grant before the money is sent. Returns false when the address already has one. */
  beginFaucetGrant(address: string, amount: bigint, now: number): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO faucet_grants (address, amount, tx_hash, created_at) VALUES (?, ?, NULL, ?)").run(address, amount.toString(), now).changes === 1;
  }

  finishFaucetGrant(address: string, txHash: string): void {
    this.db.prepare("UPDATE faucet_grants SET tx_hash = ? WHERE address = ?").run(txHash, address);
  }

  /** The send failed: the address may ask again. */
  cancelFaucetGrant(address: string): void {
    this.db.prepare("DELETE FROM faucet_grants WHERE address = ? AND tx_hash IS NULL").run(address);
  }

  countFaucetGrantsSince(since: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM faucet_grants WHERE created_at >= ?").get(since) as { n: number }).n;
  }

  // sessions ------------------------------------------------------------------------

  insertSession(tokenHash: string, address: string, now: number, expiresAt: number): void {
    this.db.prepare("INSERT INTO sessions (token_hash, address, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, NULL)").run(tokenHash, address, now, expiresAt);
  }

  /** The session for a token hash, or undefined. Expiry and revocation are the caller's to check. */
  getSession(tokenHash: string): SessionRecord | undefined {
    const r = this.db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(tokenHash) as SessionRow | undefined;
    return r && { tokenHash: r.token_hash, address: r.address, createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at };
  }

  revokeSession(tokenHash: string, now: number): boolean {
    return this.db.prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL").run(now, tokenHash).changes === 1;
  }

  /** Every live session of a wallet, for "sign out everywhere". */
  revokeSessionsOf(address: string, now: number): number {
    return this.db.prepare("UPDATE sessions SET revoked_at = ? WHERE address = ? AND revoked_at IS NULL").run(now, address).changes;
  }

  countLiveSessions(address: string, now: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE address = ? AND revoked_at IS NULL AND expires_at > ?").get(address, now) as { n: number }).n;
  }

  // profile pictures --------------------------------------------------------------------

  putAvatar(account: string, bytes: Buffer, now: number): void {
    this.db.prepare("INSERT INTO avatars (account, bytes, updated_at) VALUES (?, ?, ?) ON CONFLICT (account) DO UPDATE SET bytes = excluded.bytes, updated_at = excluded.updated_at")
      .run(account, bytes, now);
  }

  deleteAvatar(account: string): boolean {
    return this.db.prepare("DELETE FROM avatars WHERE account = ?").run(account).changes === 1;
  }

  getAvatar(account: string): { bytes: Buffer; updatedAt: number } | undefined {
    const r = this.db.prepare("SELECT bytes, updated_at FROM avatars WHERE account = ?").get(account) as { bytes: Buffer; updated_at: number } | undefined;
    return r && { bytes: r.bytes, updatedAt: r.updated_at };
  }

  /** Whether two wallets have dealt with each other: a hiy either way, an ask either way, or a hiyve they are both in. */
  haveDealings(a: string, b: string): boolean {
    const row = this.db.prepare(`
      SELECT 1 FROM prepared_hiys WHERE kind = 'hiy' AND state IN ('pending', 'success') AND ((from_address = @a AND to_address = @b) OR (from_address = @b AND to_address = @a))
      UNION ALL
      SELECT 1 FROM asks WHERE (asker = @a AND payer = @b) OR (asker = @b AND payer = @a)
      UNION ALL
      SELECT 1 FROM hiyve_members x JOIN hiyve_members y ON x.hiyve_id = y.hiyve_id WHERE x.address = @a AND y.address = @b
      LIMIT 1`).get({ a, b });
    return row !== undefined;
  }

  // voice notes -----------------------------------------------------------------------

  insertVoice(v: VoiceMeta, bytes: Buffer): void {
    this.db.prepare("INSERT INTO voice_notes (id, uploader, recipient, duration_ms, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(v.id, v.uploader, v.recipient, v.durationMs, bytes, v.createdAt);
  }

  getVoiceMeta(id: string): VoiceMeta | undefined {
    const r = this.db.prepare("SELECT id, uploader, recipient, duration_ms, length(bytes) AS size, created_at FROM voice_notes WHERE id = ?").get(id) as
      | { id: string; uploader: string; recipient: string; duration_ms: number; size: number; created_at: number }
      | undefined;
    return r && { id: r.id, uploader: r.uploader, recipient: r.recipient, durationMs: r.duration_ms, size: r.size, createdAt: r.created_at };
  }

  getVoiceBytes(id: string): Buffer | undefined {
    return (this.db.prepare("SELECT bytes FROM voice_notes WHERE id = ?").get(id) as { bytes: Buffer } | undefined)?.bytes;
  }

  countVoiceSince(uploader: string, since: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM voice_notes WHERE uploader = ? AND created_at >= ?").get(uploader, since) as { n: number }).n;
  }

  // asks ----------------------------------------------------------------------------

  insertAsk(a: AskRecord): void {
    this.db.prepare(
      `INSERT INTO asks (id, idempotency_key, asker, payer, amount, reason, state, created_at, updated_at, paid_prepared_id, paid_tx_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(a.id, a.idempotencyKey, a.asker, a.payer, a.amount.toString(), a.reason, a.state, a.createdAt, a.updatedAt);
  }

  getAsk(id: string): AskRecord | undefined {
    const r = this.db.prepare("SELECT * FROM asks WHERE id = ?").get(id) as AskRow | undefined;
    return r && toAsk(r);
  }

  getAskByKey(asker: string, idempotencyKey: string): AskRecord | undefined {
    const r = this.db.prepare("SELECT * FROM asks WHERE asker = ? AND idempotency_key = ?").get(asker, idempotencyKey) as AskRow | undefined;
    return r && toAsk(r);
  }

  /** The asks `account` made or was asked, changed at or after `since` (seconds), oldest change first. */
  listAsks(account: string, since: number, limit: number): AskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM asks WHERE (asker = ? OR payer = ?) AND updated_at >= ? ORDER BY updated_at ASC, id ASC LIMIT ?")
      .all(account, account, since, limit) as AskRow[];
    return rows.map(toAsk);
  }

  countOpenAsks(asker: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM asks WHERE asker = ? AND state = 'open'").get(asker) as { n: number }).n;
  }

  /** Moves an ask from one of `from` to `to`. Returns false when it was not in one of those states (so a repeat does nothing). */
  setAskState(id: string, from: readonly AskState[], to: AskState, now: number): boolean {
    const marks = from.map(() => "?").join(",");
    return this.db.prepare(`UPDATE asks SET state = ?, updated_at = ? WHERE id = ? AND state IN (${marks})`).run(to, now, id, ...from).changes === 1;
  }

  /** The ask was paid by a verified hiy. A paid ask stays paid: a second call changes nothing. */
  markAskPaid(id: string, preparedId: string, txHash: string, now: number): boolean {
    return this.db.prepare("UPDATE asks SET state = 'paid', updated_at = ?, paid_prepared_id = ?, paid_tx_hash = ? WHERE id = ? AND state != 'paid'").run(now, preparedId, txHash, id).changes === 1;
  }

  /** True when a hiy other than `exceptPreparedId` that pays this ask is on its way or has landed. */
  askHasOtherHiy(askId: string, exceptPreparedId: string): boolean {
    const r = this.db
      .prepare(
        `SELECT 1 AS found FROM prepared_hiys
         WHERE kind = 'hiy' AND state IN ('pending','success') AND prepared_id != ? AND json_extract(params_json, '$.askId') = ? LIMIT 1`,
      )
      .get(exceptPreparedId, askId);
    return r !== undefined;
  }


  // --- hiyves and bills (D-091) ---------------------------------------------------------------------------------

  insertHiyve(h: Omit<HiyveRecord, "members">, members: string[]): void {
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO hiyves (id, idempotency_key, creator, name, created_at) VALUES (?, ?, ?, ?, ?)").run(h.id, h.idempotencyKey, h.creator, h.name, h.createdAt);
      const add = this.db.prepare("INSERT INTO hiyve_members (hiyve_id, address, joined_at) VALUES (?, ?, ?)");
      for (const address of members) add.run(h.id, address, h.createdAt);
    })();
  }

  private hiyveFrom(r: { id: string; idempotency_key: string; creator: string; name: string; created_at: number } | undefined): HiyveRecord | undefined {
    if (!r) return undefined;
    const members = this.db.prepare("SELECT address, joined_at FROM hiyve_members WHERE hiyve_id = ? ORDER BY joined_at ASC, (address = ?) DESC, address ASC").all(r.id, r.creator) as Array<{ address: string; joined_at: number }>;
    return { id: r.id, idempotencyKey: r.idempotency_key, creator: r.creator, name: r.name, createdAt: r.created_at, members: members.map((m) => ({ address: m.address, joinedAt: m.joined_at })) };
  }

  getHiyve(id: string): HiyveRecord | undefined {
    return this.hiyveFrom(this.db.prepare("SELECT * FROM hiyves WHERE id = ?").get(id) as never);
  }

  getHiyveByKey(creator: string, idempotencyKey: string): HiyveRecord | undefined {
    return this.hiyveFrom(this.db.prepare("SELECT * FROM hiyves WHERE creator = ? AND idempotency_key = ?").get(creator, idempotencyKey) as never);
  }

  listHiyvesOf(address: string, limit: number): HiyveRecord[] {
    const rows = this.db
      .prepare("SELECT h.* FROM hiyves h JOIN hiyve_members m ON m.hiyve_id = h.id WHERE m.address = ? ORDER BY h.created_at DESC, h.id ASC LIMIT ?")
      .all(address, limit) as Array<{ id: string; idempotency_key: string; creator: string; name: string; created_at: number }>;
    return rows.map((r) => this.hiyveFrom(r)!);
  }

  countHiyvesBy(creator: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM hiyves WHERE creator = ?").get(creator) as { n: number }).n;
  }

  insertBill(b: Omit<BillRecord, "shares">, shares: Array<{ address: string; amount: bigint; paid: boolean }>): void {
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO bills (id, hiyve_id, idempotency_key, creator, title, total, state, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL)")
        .run(b.id, b.hiyveId, b.idempotencyKey, b.creator, b.title, b.total.toString(), b.createdAt);
      const add = this.db.prepare("INSERT INTO bill_shares (bill_id, address, amount, state, paid_prepared_id, paid_tx_hash, paid_at) VALUES (?, ?, ?, ?, NULL, NULL, ?)");
      for (const s of shares) add.run(b.id, s.address, s.amount.toString(), s.paid ? "paid" : "unpaid", s.paid ? b.createdAt : null);
    })();
  }

  private billFrom(r: { id: string; hiyve_id: string; idempotency_key: string; creator: string; title: string; total: string; state: string; created_at: number; settled_at: number | null } | undefined): BillRecord | undefined {
    if (!r) return undefined;
    const rows = this.db.prepare("SELECT * FROM bill_shares WHERE bill_id = ? ORDER BY (address = ?) DESC, address ASC").all(r.id, r.creator) as Array<{ address: string; amount: string; state: string; paid_prepared_id: string | null; paid_tx_hash: string | null; paid_at: number | null }>;
    return {
      id: r.id, hiyveId: r.hiyve_id, idempotencyKey: r.idempotency_key, creator: r.creator, title: r.title, total: BigInt(r.total), state: r.state as BillState,
      createdAt: r.created_at, settledAt: r.settled_at,
      shares: rows.map((s) => ({ address: s.address, amount: BigInt(s.amount), state: s.state as ShareState, paidPreparedId: s.paid_prepared_id, paidTxHash: s.paid_tx_hash, paidAt: s.paid_at })),
    };
  }

  getBill(id: string): BillRecord | undefined {
    return this.billFrom(this.db.prepare("SELECT * FROM bills WHERE id = ?").get(id) as never);
  }

  getBillByKey(creator: string, idempotencyKey: string): BillRecord | undefined {
    return this.billFrom(this.db.prepare("SELECT * FROM bills WHERE creator = ? AND idempotency_key = ?").get(creator, idempotencyKey) as never);
  }

  listBills(hiyveId: string, limit: number): BillRecord[] {
    const rows = this.db.prepare("SELECT * FROM bills WHERE hiyve_id = ? ORDER BY created_at DESC, id ASC LIMIT ?").all(hiyveId, limit) as never[];
    return rows.map((r) => this.billFrom(r)!);
  }

  countOpenBills(creator: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM bills WHERE creator = ? AND state = 'open'").get(creator) as { n: number }).n;
  }

  /** Marks one share paid. True only for the call that did it: a share is paid once. */
  markSharePaid(billId: string, address: string, preparedId: string, txHash: string, now: number): boolean {
    return this.db
      .prepare("UPDATE bill_shares SET state = 'paid', paid_prepared_id = ?, paid_tx_hash = ?, paid_at = ? WHERE bill_id = ? AND address = ? AND state = 'unpaid'")
      .run(preparedId, txHash, now, billId, address).changes === 1;
  }

  /**
   * Settles the bill when every share is paid. True only for the one call that settles it, however many shares land at
   * the same moment: the state change and the event row are one transaction, and the event's key is the bill.
   */
  settleBillIfComplete(billId: string, now: number): boolean {
    return this.db.transaction(() => {
      const unpaid = (this.db.prepare("SELECT COUNT(*) AS n FROM bill_shares WHERE bill_id = ? AND state = 'unpaid'").get(billId) as { n: number }).n;
      if (unpaid > 0) return false;
      if (this.db.prepare("UPDATE bills SET state = 'settled', settled_at = ? WHERE id = ? AND state = 'open'").run(now, billId).changes !== 1) return false;
      this.db.prepare("INSERT INTO bill_events (bill_id, kind, at) VALUES (?, 'settled', ?)").run(billId, now);
      return true;
    })();
  }

  settledEventCount(billId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM bill_events WHERE bill_id = ? AND kind = 'settled'").get(billId) as { n: number }).n;
  }

  /** True when a hiy other than `exceptPreparedId` that pays this person's share is on its way or has landed. */
  shareHasOtherHiy(billId: string, payer: string, exceptPreparedId: string): boolean {
    const r = this.db
      .prepare(
        `SELECT 1 AS found FROM prepared_hiys
         WHERE kind = 'hiy' AND state IN ('pending','success') AND prepared_id != ? AND from_address = ? AND json_extract(params_json, '$.billId') = ? LIMIT 1`,
      )
      .get(exceptPreparedId, payer, billId);
    return r !== undefined;
  }

  listSponsored(limit: number): SponsoredRecord[] {
    const rows = this.db.prepare("SELECT * FROM sponsored_txs ORDER BY created_at DESC, tx_hash LIMIT ?").all(limit) as Array<{ tx_hash: string; kind: string; account: string | null; claim_id: string | null; created_at: number }>;
    return rows.map((r) => ({ txHash: r.tx_hash, kind: r.kind, account: r.account, claimId: r.claim_id, createdAt: r.created_at }));
  }
}
