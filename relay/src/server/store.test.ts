import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { MAX_STRIKES, Store, type ClaimRecord, type HiyRecord } from "./store.js";

const hash = (n: number): string => n.toString(16).padStart(64, "0");

function transfer(over: Partial<HiyRecord> = {}): HiyRecord {
  return {
    preparedId: "prep_1", idempotencyKey: "key-1", requestHash: "h1", from: "CFROM", to: "GTO", amount: 25_000_000n, entryXdr: "AAAA",
    latestLedger: 100, state: "prepared", signedEntryXdr: null, txHash: null, failure: null, strikes: 0, kind: "hiy", params: null, createdAt: 1_000, updatedAt: 1_000, ...over,
  };
}

function claimRecord(over: Partial<ClaimRecord> = {}): ClaimRecord {
  return {
    claimId: "d1".padEnd(64, "0"), sender: "CSENDER", recipient: "CRECIPIENT", phone: null, amount: 1n, reason: "Taxi", createdAt: 1_000, expiresAt: 87_400,
    state: "open", createTxHash: null, settleTxHash: null, refundTxHash: null, escrowId: "CESCROW", ...over,
  };
}

describe("Store", () => {
  const stores: Store[] = [];
  const open = (path = ":memory:"): Store => {
    const s = new Store(path);
    stores.push(s);
    return s;
  };
  afterEach(() => {
    for (const s of stores.splice(0)) try { s.close(); } catch { /* already closed */ }
  });

  it("round-trips an account and keeps the first row, so a known deploy hash is never replaced by null", () => {
    const s = open();
    s.putAccount({ address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: hash(1), createdAt: 1 });
    const again = s.putAccount({ address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: null, createdAt: 2 });
    assert.equal(again.deployTxHash, hash(1));
    assert.equal(again.createdAt, 1);
    assert.equal(s.getAccount("C2"), undefined);
  });

  it("round-trips a deploy request and enforces a unique key", () => {
    const s = open();
    s.putDeployRequest({ idempotencyKey: "k", requestHash: "h", address: "C1", txHash: null, createdAt: 5 });
    assert.deepEqual(s.getDeployRequest("k"), { idempotencyKey: "k", requestHash: "h", address: "C1", txHash: null, createdAt: 5 });
    assert.throws(() => s.putDeployRequest({ idempotencyKey: "k", requestHash: "h2", address: "C2", txHash: null, createdAt: 6 }));
  });

  it("round-trips a transfer, keeping the amount exact beyond 2^53", () => {
    const s = open();
    const big = 9_223_372_036_854_775_807n;
    s.insertHiy(transfer({ amount: big }));
    const back = s.getHiy("prep_1")!;
    assert.equal(back.amount, big);
    assert.deepEqual(back, transfer({ amount: big }));
    assert.deepEqual(s.getHiyByKey("key-1"), back);
    assert.equal(s.getHiy("nope"), undefined);
  });

  it("enforces a unique idempotency key and a unique prepared id", () => {
    const s = open();
    s.insertHiy(transfer());
    assert.throws(() => s.insertHiy(transfer({ preparedId: "prep_2" })), /UNIQUE/);
    assert.throws(() => s.insertHiy(transfer({ idempotencyKey: "key-2" })), /UNIQUE/);
  });

  it("moves prepared -> pending -> success, and only in that order", () => {
    const s = open();
    s.insertHiy(transfer());
    s.markPending("prep_1", "SIGNED", hash(7), 2_000);
    const pending = s.getHiy("prep_1")!;
    assert.deepEqual([pending.state, pending.signedEntryXdr, pending.txHash, pending.updatedAt], ["pending", "SIGNED", hash(7), 2_000]);
    assert.throws(() => s.markPending("prep_1", "OTHER", hash(8), 3_000), /not in state prepared/, "cannot be sent twice");
    assert.equal(s.markFinished("prep_1", "success", null, 4_000), true);
    assert.equal(s.getHiy("prep_1")!.state, "success");
    assert.equal(s.getHiy("prep_1")!.signedEntryXdr, "SIGNED");
  });

  it("stores a failure and returns it", () => {
    const s = open();
    s.insertHiy(transfer());
    s.markPending("prep_1", "SIGNED", hash(7), 2_000);
    s.markFinished("prep_1", "failed", { code: "transaction_failed", message: "m", cause: "c" }, 3_000);
    assert.deepEqual(s.getHiy("prep_1")!.failure, { code: "transaction_failed", message: "m", cause: "c" });
  });

  it("markFinished is a no-op that reports false when the transfer is not pending", () => {
    const s = open();
    s.insertHiy(transfer());
    assert.equal(s.markFinished("prep_1", "success", null, 1), false, "still prepared");
    s.markPending("prep_1", "SIGNED", hash(7), 2);
    assert.equal(s.markFinished("prep_1", "success", null, 3), true);
    assert.equal(s.markFinished("prep_1", "failed", { code: "x", message: "y" }, 4), false, "first writer wins");
    assert.equal(s.getHiy("prep_1")!.state, "success");
    assert.equal(s.markFinished("missing", "success", null, 5), false);
  });

  it("refuses a state outside the allowed set", () => {
    const s = open();
    assert.throws(() => s.insertHiy(transfer({ state: "weird" as never })), /CHECK/);
  });

  describe("recordStrike (D-028)", () => {
    const reason = { code: "entry_mismatch", message: "the signed entry differs", cause: "nonce" };

    it("counts up and leaves the transfer prepared until the last strike, which stores the reason", () => {
      const s = open();
      s.insertHiy(transfer());
      for (let strike = 1; strike < MAX_STRIKES; strike++) {
        const t = s.recordStrike("prep_1", reason, 2_000 + strike)!;
        assert.equal(t.strikes, strike);
        assert.equal(t.state, "prepared");
        assert.equal(t.failure, null, "the reason is kept only when the transfer closes");
        assert.equal(t.updatedAt, 2_000 + strike);
      }
      const closed = s.recordStrike("prep_1", reason, 3_000)!;
      assert.equal(closed.strikes, MAX_STRIKES);
      assert.equal(closed.state, "rejected");
      assert.deepEqual(closed.failure, reason);
    });

    it("counts nothing once the transfer is closed, sent or finished, or when it does not exist", () => {
      const s = open();
      s.insertHiy(transfer({ preparedId: "closed", idempotencyKey: "k1", strikes: MAX_STRIKES, state: "rejected" }));
      s.insertHiy(transfer({ preparedId: "sent", idempotencyKey: "k2" }));
      s.markPending("sent", "SIGNED", hash(1), 5);
      s.insertHiy(transfer({ preparedId: "done", idempotencyKey: "k3" }));
      s.markPending("done", "SIGNED", hash(2), 5);
      s.markFinished("done", "success", null, 6);
      for (const id of ["closed", "sent", "done", "missing"]) assert.equal(s.recordStrike(id, reason, 9), undefined, id);
      assert.equal(s.getHiy("closed")?.strikes, MAX_STRIKES, "never past the maximum");
      assert.equal(s.getHiy("sent")?.strikes, 0);
      assert.equal(s.getHiy("sent")?.state, "pending");
      assert.equal(s.getHiy("done")?.state, "success");
    });

    it("cannot be sent after it closed: markPending refuses a rejected transfer", () => {
      const s = open();
      s.insertHiy(transfer());
      for (let i = 0; i < MAX_STRIKES; i++) s.recordStrike("prep_1", reason, 2_000);
      assert.throws(() => s.markPending("prep_1", "SIGNED", hash(1), 3_000), /not in state prepared/);
      assert.equal(s.getHiy("prep_1")?.txHash, null);
    });
  });

  describe("on disk", () => {
    const dirs: string[] = [];
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
    const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "relay-store-")); dirs.push(d); return d; };

    it("creates missing directories and keeps data across reopen", () => {
      const path = join(tmp(), "nested", "deeper", "relay.sqlite");
      const a = open(path);
      a.insertHiy(transfer());
      a.close();
      const b = open(path);
      assert.equal(b.getHiy("prep_1")?.amount, 25_000_000n);
    });

    it("keeps the strike count and the closed state across a restart", () => {
      const path = join(tmp(), "relay.sqlite");
      const a = open(path);
      a.insertHiy(transfer());
      a.recordStrike("prep_1", { code: "expired_signature", message: "m" }, 2_000);
      a.recordStrike("prep_1", { code: "expired_signature", message: "m" }, 2_001);
      a.close();
      const b = open(path);
      assert.equal(b.getHiy("prep_1")?.strikes, 2);
      assert.equal(b.getHiy("prep_1")?.state, "prepared");
      assert.equal(b.recordStrike("prep_1", { code: "expired_signature", message: "last" }, 2_002)?.state, "rejected");
      b.close();
      const c = open(path);
      assert.equal(c.getHiy("prep_1")?.state, "rejected");
      assert.equal(c.getHiy("prep_1")?.failure?.message, "last");
    });

    it("a new database is the current schema and accepts the rejected state", () => {
      const path = join(tmp(), "fresh.sqlite");
      open(path).close();
      const raw = new Database(path);
      assert.equal(raw.pragma("user_version", { simple: true }), 11);
      raw.close();
      const s = open(path);
      assert.doesNotThrow(() => s.insertHiy(transfer({ state: "rejected", strikes: MAX_STRIKES })));
    });

    describe("migration from schema v1", () => {
      /** A database exactly as the v1 relay left it: the v1 tables, user_version 1, rows in every state. */
      const writeV1 = (path: string): void => {
        const raw = new Database(path);
        raw.exec(`
          CREATE TABLE accounts (address TEXT PRIMARY KEY, credential_id TEXT NOT NULL, public_key TEXT NOT NULL, deploy_tx_hash TEXT, created_at INTEGER NOT NULL);
          CREATE TABLE deploy_requests (idempotency_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, address TEXT NOT NULL, tx_hash TEXT, created_at INTEGER NOT NULL);
          CREATE TABLE prepared_transfers (
            prepared_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, from_address TEXT NOT NULL,
            to_address TEXT NOT NULL, amount TEXT NOT NULL, entry_xdr TEXT NOT NULL, latest_ledger INTEGER NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('prepared','pending','success','failed')), signed_entry_xdr TEXT, tx_hash TEXT,
            failure_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
          INSERT INTO accounts VALUES ('C1', 'aa', '04', NULL, 1);
          INSERT INTO deploy_requests VALUES ('dk', 'dh', 'C1', NULL, 2);
        `);
        const insert = raw.prepare("INSERT INTO prepared_transfers VALUES (?, ?, 'h', 'CFROM', 'GTO', '9007199254740993', 'AAAA', 100, ?, ?, ?, ?, 1000, 1001)");
        insert.run("p_prepared", "k_prepared", "prepared", null, null, null);
        insert.run("p_pending", "k_pending", "pending", "SIGNED", hash(1), null);
        insert.run("p_success", "k_success", "success", "SIGNED", hash(2), null);
        insert.run("p_failed", "k_failed", "failed", "SIGNED", hash(3), JSON.stringify({ code: "transaction_failed", message: "m", cause: "c" }));
        raw.pragma("user_version = 1");
        raw.close();
      };

      it("keeps every row and every column, starts the strike count at 0 and moves to v5", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const s = open(path);

        assert.deepEqual(s.getAccount("C1"), { address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: null, createdAt: 1 });
        assert.equal(s.getDeployRequest("dk")?.address, "C1");
        for (const [id, state] of [["prepared", "prepared"], ["pending", "pending"], ["success", "success"], ["failed", "failed"]] as const) {
          const t = s.getHiy(`p_${id}`)!;
          assert.equal(t.state, state, id);
          assert.equal(t.strikes, 0, id);
          assert.equal(t.amount, 9_007_199_254_740_993n, `${id}: amount exact beyond 2^53`);
          assert.equal(t.idempotencyKey, `k_${id}`);
          assert.equal(t.createdAt, 1_000);
          assert.equal(t.updatedAt, 1_001);
        }
        assert.equal(s.getHiy("p_pending")?.txHash, hash(1));
        assert.equal(s.getHiy("p_pending")?.signedEntryXdr, "SIGNED");
        assert.deepEqual(s.getHiy("p_failed")?.failure, { code: "transaction_failed", message: "m", cause: "c" });
        s.close();

        const raw = new Database(path);
        assert.equal(raw.pragma("user_version", { simple: true }), 11);
        const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
        assert.deepEqual(tables, ["accounts", "asks", "avatars", "bill_events", "bill_shares", "bills", "claim_calls", "claims", "deploy_requests", "faucet_grants", "hiyve_members", "hiyves", "phone_codes", "prepared_hiys", "ramp_hops", "ramp_inbox_watch", "ramp_orders", "released_tags", "sessions", "signed_nonces", "sponsored_txs", "tags", "voice_notes"], "no leftover temporary table");
        raw.close();
      });

      it("the migrated table accepts strikes and `rejected`, and still enforces both unique keys", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const s = open(path);
        for (let i = 0; i < MAX_STRIKES; i++) s.recordStrike("p_prepared", { code: "expired_signature", message: "m" }, 5_000);
        assert.equal(s.getHiy("p_prepared")?.state, "rejected");
        assert.throws(() => s.insertHiy(transfer({ preparedId: "new", idempotencyKey: "k_prepared" })), /UNIQUE/);
        assert.throws(() => s.insertHiy(transfer({ preparedId: "p_pending", idempotencyKey: "other" })), /UNIQUE/);
        assert.throws(() => s.insertHiy(transfer({ preparedId: "bad", idempotencyKey: "kb", state: "weird" as never })), /CHECK/);
        assert.doesNotThrow(() => s.insertHiy(transfer({ preparedId: "ok", idempotencyKey: "kok" })));
      });

      it("migrating twice is a no-op: a v2 file reopens with its data and strikes", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const first = open(path);
        first.recordStrike("p_prepared", { code: "expired_signature", message: "m" }, 5_000);
        first.close();
        const again = open(path);
        assert.equal(again.getHiy("p_prepared")?.strikes, 1);
        assert.equal(again.getHiy("p_success")?.state, "success");
      });
    });

    it("migrates a v2 file to v4: existing hiys get kind hiy, and the claim tables appear", () => {
      const path = join(tmp(), "v2.sqlite");
      const first = open(path);
      first.insertHiy(transfer({ preparedId: "old", idempotencyKey: "old-key" }));
      first.close();
      // Put the file back to exactly what a v2 relay left: no kind/params columns, no claim tables, user_version 2.
      const raw = new Database(path);
      raw.exec("DROP TABLE claims; DROP TABLE claim_calls; DROP TABLE phone_codes; DROP TABLE sponsored_txs; ALTER TABLE prepared_hiys RENAME TO prepared_transfers; ALTER TABLE prepared_transfers DROP COLUMN kind; ALTER TABLE prepared_transfers DROP COLUMN params_json;");
      raw.pragma("user_version = 2");
      raw.close();

      const s = open(path);
      const old = s.getHiy("old")!;
      assert.equal(old.kind, "hiy");
      assert.equal(old.params, null);
      assert.equal(s.listClaims("C1", 10).length, 0);
    });

    // legacy-names:begin (the old databases these tests build keep the old names on purpose)
    it("migrates a v3 file to v4 (drop -> claim, transfer -> hiy) and keeps every row", () => {
      const path = join(tmp(), "v3.sqlite");
      const id = "ab".repeat(32);
      const raw = new Database(path);
      // Exactly what a v3 relay wrote: the retired names, on purpose.
      raw.exec(`
        CREATE TABLE accounts (address TEXT PRIMARY KEY, credential_id TEXT NOT NULL, public_key TEXT NOT NULL, deploy_tx_hash TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE deploy_requests (idempotency_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, address TEXT NOT NULL, tx_hash TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE prepared_transfers (
          prepared_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, from_address TEXT NOT NULL,
          to_address TEXT NOT NULL, amount TEXT NOT NULL, entry_xdr TEXT NOT NULL, latest_ledger INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('prepared','pending','success','failed','rejected')), signed_entry_xdr TEXT, tx_hash TEXT,
          failure_json TEXT, strikes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          kind TEXT NOT NULL DEFAULT 'transfer', params_json TEXT);
        CREATE TABLE drops (
          drop_id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT, phone TEXT, amount TEXT NOT NULL, reason TEXT NOT NULL,
          created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('open','claimed','declined','refunded')),
          create_tx_hash TEXT, settle_tx_hash TEXT, refund_tx_hash TEXT);
        CREATE INDEX drops_sender ON drops (sender);
        CREATE INDEX drops_recipient ON drops (recipient);
        CREATE INDEX drops_open_expiry ON drops (state, expires_at);
        CREATE TABLE phone_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, drop_id TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
        CREATE INDEX phone_codes_drop ON phone_codes (drop_id, created_at);
        CREATE TABLE drop_calls (idempotency_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('success','pending')), created_at INTEGER NOT NULL);
        CREATE TABLE sponsored_txs (tx_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, account TEXT, drop_id TEXT, created_at INTEGER NOT NULL);
        INSERT INTO accounts VALUES ('C1', 'aa', '04', NULL, 1);
        INSERT INTO deploy_requests VALUES ('dk', 'dh', 'C1', NULL, 2);
        INSERT INTO drops VALUES ('${id}', 'CSENDER', NULL, '+2348012345678', '9007199254740993', 'Taxi', 1000, 87400, 'open', '${hash(1)}', NULL, NULL);
        INSERT INTO phone_codes (drop_id, code_hash, expires_at, attempts, used, created_at) VALUES ('${id}', 'ch', 5000, 2, 0, 1100);
        INSERT INTO drop_calls VALUES ('call-key', 'rh', '${hash(2)}', 'success', 1200);
        INSERT INTO sponsored_txs VALUES ('${hash(1)}', 'create', 'C1', '${id}', 1000);
        INSERT INTO sponsored_txs VALUES ('${hash(3)}', 'transfer', 'C1', NULL, 1300);
      `);
      const insert = raw.prepare("INSERT INTO prepared_transfers VALUES (?, ?, 'h', 'CFROM', 'GTO', '5', 'AAAA', 100, 'prepared', NULL, NULL, NULL, 0, 1000, 1001, ?, ?)");
      insert.run("p_plain", "k_plain", "transfer", null);
      insert.run("p_create", "k_create", "drop-create", JSON.stringify({ kind: "create", dropId: id, recipient: null, phone: "+2348012345678", reason: "Taxi" }));
      insert.run("p_claim", "k_claim", "drop-claim", JSON.stringify({ kind: "claim", dropId: id }));
      raw.pragma("user_version = 3");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getDeployRequest("dk")?.address, "C1");
      const claim = s.getClaim(id)!;
      assert.equal(claim.claimId, id);
      assert.equal(claim.phone, "+2348012345678");
      assert.equal(claim.amount, 9_007_199_254_740_993n);
      assert.equal(claim.state, "open");
      assert.equal(claim.escrowId, "CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO", "claims made before v5 sit on the first escrow");
      assert.equal(s.listClaims("CSENDER", 10).length, 1);
      assert.equal(s.openClaimsExpiredBy(90_000, 10).length, 1, "the open-expiry index still works");
      assert.equal(s.latestOpenPhoneCode(id)?.attempts, 2);
      assert.equal(s.getClaimCall("call-key")?.txHash, hash(2));
      assert.deepEqual(s.listSponsored(10).map((r) => [r.kind, r.claimId]).sort(), [["create", id], ["hiy", null]]);
      assert.equal(s.getHiy("p_plain")?.kind, "hiy");
      assert.equal(s.getHiy("p_create")?.kind, "claim-create");
      assert.equal(s.getHiy("p_claim")?.kind, "claim-accept");
      assert.deepEqual(JSON.parse(s.getHiy("p_create")!.params!), { kind: "create", claimId: id, recipient: null, phone: "+2348012345678", reason: "Taxi" });
      s.close();

      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      const names = (after.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
      assert.deepEqual(names.filter((n) => /drop|transfer/.test(n)), [], "no retired name is left in the schema");
      after.close();
    });

    // legacy-names:end

    it("migrates a v4 file to v5 (claim -> accept, escrow id stored) and keeps every row", () => {
      const path = join(tmp(), "v4.sqlite");
      const id = "cd".repeat(32);
      const raw = new Database(path);
      raw.exec(`
        CREATE TABLE accounts (address TEXT PRIMARY KEY, credential_id TEXT NOT NULL, public_key TEXT NOT NULL, deploy_tx_hash TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE deploy_requests (idempotency_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, address TEXT NOT NULL, tx_hash TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE prepared_hiys (
          prepared_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, from_address TEXT NOT NULL,
          to_address TEXT NOT NULL, amount TEXT NOT NULL, entry_xdr TEXT NOT NULL, latest_ledger INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('prepared','pending','success','failed','rejected')), signed_entry_xdr TEXT, tx_hash TEXT,
          failure_json TEXT, strikes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          kind TEXT NOT NULL DEFAULT 'hiy', params_json TEXT);
        CREATE TABLE claims (
          claim_id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT, phone TEXT, amount TEXT NOT NULL, reason TEXT NOT NULL,
          created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('open','claimed','declined','refunded')),
          create_tx_hash TEXT, settle_tx_hash TEXT, refund_tx_hash TEXT);
        CREATE INDEX claims_sender ON claims (sender);
        CREATE INDEX claims_recipient ON claims (recipient);
        CREATE INDEX claims_open_expiry ON claims (state, expires_at);
        CREATE TABLE phone_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, claim_id TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
        CREATE INDEX phone_codes_claim ON phone_codes (claim_id, created_at);
        CREATE TABLE claim_calls (idempotency_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('success','pending')), created_at INTEGER NOT NULL);
        CREATE TABLE sponsored_txs (tx_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, account TEXT, claim_id TEXT, created_at INTEGER NOT NULL);
        INSERT INTO accounts VALUES ('C1', 'aa', '04', NULL, 1);
        INSERT INTO claims VALUES ('${id}', 'CSENDER', NULL, '+2348012345678', '5', 'Taxi', 1000, 87400, 'claimed', '${hash(1)}', '${hash(2)}', NULL);
        INSERT INTO claims VALUES ('${"ef".repeat(32)}', 'CSENDER', NULL, '+2348012345678', '7', 'Lunch', 1100, 87500, 'open', '${hash(3)}', NULL, NULL);
        INSERT INTO sponsored_txs VALUES ('${hash(2)}', 'claim', 'C2', '${id}', 1200);
        INSERT INTO sponsored_txs VALUES ('${hash(1)}', 'create', 'C1', '${id}', 1000);
      `);
      const insert = raw.prepare("INSERT INTO prepared_hiys VALUES (?, ?, 'h', 'CFROM', 'GTO', '5', 'AAAA', 100, 'prepared', NULL, NULL, NULL, 0, 1000, 1001, ?, ?)");
      insert.run("p_accept", "k_accept", "claim-claim", JSON.stringify({ kind: "claim", claimId: id }));
      insert.run("p_decline", "k_decline", "claim-decline", JSON.stringify({ kind: "decline", claimId: id }));
      raw.pragma("user_version = 4");
      raw.close();

      const s = open(path);
      const first = s.getClaim(id)!;
      assert.equal(first.state, "accepted");
      assert.equal(first.amount, 5n);
      assert.equal(first.settleTxHash, hash(2));
      assert.equal(first.escrowId, "CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO");
      assert.equal(s.getClaim("ef".repeat(32))?.state, "open");
      assert.equal(s.openClaimsExpiredBy(90_000, 10).length, 1, "the rebuilt table keeps its open-expiry index working");
      assert.equal(s.listClaims("CSENDER", 10).length, 2);
      assert.equal(s.getHiy("p_accept")?.kind, "claim-accept");
      assert.deepEqual(JSON.parse(s.getHiy("p_accept")!.params!), { kind: "accept", claimId: id });
      assert.equal(s.getHiy("p_decline")?.kind, "claim-decline");
      assert.deepEqual(s.listSponsored(10).map((r) => r.kind).sort(), ["accept", "create"]);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.throws(() => s.insertClaim(claimRecord({ claimId: "g".repeat(64), state: "claimed" as never })), /CHECK/);
      s.close();
    });

    it("migrates a v5 file to v6 (tags, nonces, faucet) and keeps every row", () => {
      const path = join(tmp(), "v5.sqlite");
      const id = "cd".repeat(32);
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: null, createdAt: 1 });
      first.insertClaim(claimRecord({ claimId: id, state: "open" }));
      first.insertHiy({
        preparedId: "p1", idempotencyKey: "k1", requestHash: "h", from: "CFROM", to: "CTO", amount: 5n, entryXdr: "AAAA", latestLedger: 1, state: "prepared",
        signedEntryXdr: null, txHash: null, failure: null, strikes: 0, createdAt: 1, updatedAt: 1,
      });
      first.close();
      // Make the file what a v5 relay wrote: none of the v6 tables, and the old version number.
      const raw = new Database(path);
      raw.exec("DROP TABLE tags; DROP TABLE released_tags; DROP TABLE signed_nonces; DROP TABLE faucet_grants;");
      raw.pragma("user_version = 5");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getClaim(id)?.state, "open");
      assert.equal(s.getHiy("p1")?.amount, 5n);
      s.insertTag("kemi", "C1", 100);
      assert.equal(s.getTagOf("C1")?.tag, "kemi");
      assert.equal(s.useNonce("n1", "C1", 500, 100), true);
      assert.equal(s.useNonce("n1", "C1", 500, 100), false, "a nonce is single use");
      assert.equal(s.useNonce("n1", "C1", 900, 600), true, "an expired nonce is forgotten");
      assert.equal(s.beginFaucetGrant("C1", 5n, 100), true);
      assert.equal(s.beginFaucetGrant("C1", 5n, 100), false);
      s.close();
      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      after.close();
      open(path).close();
    });

    it("migrates a v6 file to v7 (sessions, asks) and keeps every row, tags and nonces included", () => {
      const path = join(tmp(), "v6.sqlite");
      const id = "ef".repeat(32);
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: null, createdAt: 1 });
      first.insertClaim(claimRecord({ claimId: id, state: "open" }));
      first.insertTag("kemi", "C1", 100);
      first.useNonce("n1", "C1", 9_999_999_999, 100);
      first.beginFaucetGrant("C1", 5n, 100);
      first.close();
      const raw = new Database(path);
      raw.exec("DROP TABLE bill_events; DROP TABLE bill_shares; DROP TABLE bills; DROP TABLE hiyve_members; DROP TABLE hiyves; DROP TABLE sessions; DROP TABLE asks; DROP TABLE voice_notes;");
      raw.pragma("user_version = 6");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getClaim(id)?.state, "open");
      assert.equal(s.getTagOf("C1")?.tag, "kemi");
      assert.equal(s.useNonce("n1", "C1", 9_999_999_999, 100), false, "the nonce written under v6 is still remembered");
      assert.equal(s.getFaucetGrant("C1")?.amount, 5n);
      s.insertAsk({ id: "a".repeat(32), idempotencyKey: "k", asker: "C1", payer: "C2", amount: 7n, reason: "", state: "open", createdAt: 1, updatedAt: 1, paidPreparedId: null, paidTxHash: null });
      assert.equal(s.getAsk("a".repeat(32))?.amount, 7n);
      s.insertSession("h1", "C1", 1, 100);
      assert.equal(s.getSession("h1")?.address, "C1");
      s.close();
      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      after.close();
      open(path).close();
    });

    it("migrates a v7 file to v8 (voice notes) and keeps every row, asks and sessions included", () => {
      const path = join(tmp(), "v7.sqlite");
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "c", publicKey: "p", deployTxHash: null, createdAt: 1 });
      first.insertAsk({ id: "a".repeat(32), idempotencyKey: "k", asker: "C1", payer: "C2", amount: 7n, reason: "", state: "open", createdAt: 1, updatedAt: 1, paidPreparedId: null, paidTxHash: null });
      first.insertSession("h1", "C1", 1, 100);
      first.close();
      const raw = new Database(path);
      raw.exec("DROP TABLE bill_events; DROP TABLE bill_shares; DROP TABLE bills; DROP TABLE hiyve_members; DROP TABLE hiyves; DROP TABLE voice_notes;");
      raw.pragma("user_version = 7");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getAsk("a".repeat(32))?.amount, 7n);
      assert.equal(s.getSession("h1")?.address, "C1");
      const bytes = Buffer.from([1, 2, 3, 4]);
      s.insertVoice({ id: "b".repeat(32), uploader: "C1", recipient: "C2", durationMs: 1500, size: 4, createdAt: 50 }, bytes);
      assert.deepEqual(s.getVoiceMeta("b".repeat(32)), { id: "b".repeat(32), uploader: "C1", recipient: "C2", durationMs: 1500, size: 4, createdAt: 50 });
      assert.deepEqual(s.getVoiceBytes("b".repeat(32)), bytes);
      assert.equal(s.getVoiceMeta("c".repeat(32)), undefined);
      assert.equal(s.countVoiceSince("C1", 50), 1);
      assert.equal(s.countVoiceSince("C1", 51), 0);
      s.close();
      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      after.close();
      open(path).close();
    });

    it("migrates a v8 file to v9 (hiyves, bills) and keeps every row, voice notes included", () => {
      const path = join(tmp(), "v8.sqlite");
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "c", publicKey: "p", deployTxHash: null, createdAt: 1 });
      first.insertVoice({ id: "b".repeat(32), uploader: "C1", recipient: "C2", durationMs: 1500, size: 4, createdAt: 50 }, Buffer.from([1, 2, 3, 4]));
      first.close();
      const raw = new Database(path);
      raw.exec("DROP TABLE bill_events; DROP TABLE bill_shares; DROP TABLE bills; DROP TABLE hiyve_members; DROP TABLE hiyves");
      raw.pragma("user_version = 8");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getVoiceMeta("b".repeat(32))?.durationMs, 1500);
      s.insertHiyve({ id: "h".repeat(32), idempotencyKey: "k", creator: "C1", name: "Flat", createdAt: 5 }, ["C1", "C2"]);
      s.insertBill({ id: "d".repeat(32), hiyveId: "h".repeat(32), idempotencyKey: "bk", creator: "C1", title: "Dinner", total: 10n, state: "open", createdAt: 6, settledAt: null }, [
        { address: "C1", amount: 5n, paid: true }, { address: "C2", amount: 5n, paid: false },
      ]);
      assert.equal(s.getHiyve("h".repeat(32))?.members.length, 2);
      assert.equal(s.getBill("d".repeat(32))?.shares.length, 2);
      assert.equal(s.markSharePaid("d".repeat(32), "C2", "p1", "tx", 7), true);
      assert.equal(s.markSharePaid("d".repeat(32), "C2", "p2", "tx2", 8), false, "a share is paid once");
      assert.equal(s.settleBillIfComplete("d".repeat(32), 9), true);
      assert.equal(s.settleBillIfComplete("d".repeat(32), 10), false, "and a bill settles once");
      assert.equal(s.settledEventCount("d".repeat(32)), 1);
      s.close();
      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      after.close();
      open(path).close();
    });

    it("migrates a v9 file to v10 (profile pictures) and keeps every row, hiyves included", () => {
      const path = join(tmp(), "v9.sqlite");
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "c", publicKey: "p", deployTxHash: null, createdAt: 1 });
      first.insertHiyve({ id: "h".repeat(32), idempotencyKey: "k", creator: "C1", name: "Flat", createdAt: 5 }, ["C1", "C2"]);
      first.close();
      const raw = new Database(path);
      raw.exec("DROP TABLE avatars");
      raw.pragma("user_version = 9");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.equal(s.getHiyve("h".repeat(32))?.members.length, 2);
      assert.equal(s.getAvatar("C1"), undefined);
      s.putAvatar("C1", Buffer.from([9, 9]), 3);
      assert.deepEqual(s.getAvatar("C1")?.bytes, Buffer.from([9, 9]));
      s.close();
      const after = new Database(path);
      assert.equal(after.pragma("user_version", { simple: true }), 11);
      after.close();
    });

    it("migrates a v10 file to v11 (ramp orders) and keeps every row, pictures included", () => {
      const path = join(tmp(), "v10.sqlite");
      const first = open(path);
      first.putAccount({ address: "C1", credentialId: "c", publicKey: "p", deployTxHash: null, createdAt: 1 });
      first.putAvatar("C1", Buffer.from([7]), 2);
      first.close();
      const raw = new Database(path);
      raw.exec("DROP TABLE ramp_hops; DROP TABLE ramp_orders; DROP TABLE ramp_inbox_watch");
      raw.pragma("user_version = 10");
      raw.close();

      const s = open(path);
      assert.equal(s.getAccount("C1")?.address, "C1");
      assert.deepEqual(s.getAvatar("C1")?.bytes, Buffer.from([7]));
      assert.deepEqual(s.ramp().inStates(["awaiting"]), []);
      s.close();
    });

    it("refuses a database written by a newer schema", () => {
      const path = join(tmp(), "future.sqlite");
      const raw = new Database(path);
      raw.pragma("user_version = 99");
      raw.close();
      assert.throws(() => new Store(path), /newer than this relay understands/);
    });
  });

  describe("claims", () => {
    const claim = (over: Partial<ClaimRecord> = {}): ClaimRecord => ({
      claimId: "d1".padEnd(64, "0"), sender: "CSENDER", recipient: "CRECIPIENT", phone: null, amount: 9_223_372_036_854_775_807n, reason: "Taxi",
      createdAt: 1_000, expiresAt: 87_400, state: "open", createTxHash: hash(1), settleTxHash: null, refundTxHash: null, escrowId: "CESCROW", ...over,
    });

    it("round-trips a claim with an exact amount and lists it for the sender and for the recipient, newest first", () => {
      const s = open();
      s.insertClaim(claim());
      s.insertClaim(claim({ claimId: "d2".padEnd(64, "0"), createdAt: 2_000, recipient: null, phone: "+2348012345678" }));
      assert.deepEqual(s.getClaim("d1".padEnd(64, "0")), claim());
      assert.deepEqual(s.listClaims("CSENDER", 10).map((d) => d.createdAt), [2_000, 1_000]);
      assert.deepEqual(s.listClaims("CRECIPIENT", 10).map((d) => d.createdAt), [1_000]);
      assert.equal(s.listClaims("CNOBODY", 10).length, 0);
      assert.equal(s.listClaims("CSENDER", 1).length, 1, "the limit applies");
    });

    it("keeps the first record when the same claim id is inserted again", () => {
      const s = open();
      s.insertClaim(claim());
      s.insertClaim(claim({ reason: "changed" }));
      assert.equal(s.getClaim("d1".padEnd(64, "0"))?.reason, "Taxi");
    });

    it("lists only open claims that have expired, oldest expiry first, and settles one once", () => {
      const s = open();
      s.insertClaim(claim({ claimId: "a".repeat(64), expiresAt: 500 }));
      s.insertClaim(claim({ claimId: "b".repeat(64), expiresAt: 300 }));
      s.insertClaim(claim({ claimId: "c".repeat(64), expiresAt: 9_999 }));
      s.insertClaim(claim({ claimId: "d".repeat(64), expiresAt: 100, state: "accepted" }));
      assert.deepEqual(s.openClaimsExpiredBy(600, 10).map((d) => d.claimId[0]), ["b", "a"]);
      assert.equal(s.settleClaim("a".repeat(64), "refunded", hash(7)), true);
      assert.equal(s.settleClaim("a".repeat(64), "refunded", hash(8)), false, "first writer wins");
      assert.equal(s.getClaim("a".repeat(64))?.refundTxHash, hash(7));
      assert.deepEqual(s.openClaimsExpiredBy(600, 10).map((d) => d.claimId[0]), ["b"]);
    });

    it("keeps a claim's hash apart from a refund's", () => {
      const s = open();
      s.insertClaim(claim());
      assert.equal(s.settleClaim("d1".padEnd(64, "0"), "accepted", hash(3)), true);
      const back = s.getClaim("d1".padEnd(64, "0"))!;
      assert.equal(back.settleTxHash, hash(3));
      assert.equal(back.refundTxHash, null);
    });

    it("remembers the refund that was sent; a resend after a failed one replaces it, and a settled claim is left alone", () => {
      const s = open();
      s.insertClaim(claim());
      s.markRefundSent("d1".padEnd(64, "0"), hash(1));
      s.markRefundSent("d1".padEnd(64, "0"), hash(2));
      assert.equal(s.getClaim("d1".padEnd(64, "0"))?.refundTxHash, hash(2));
      s.settleClaim("d1".padEnd(64, "0"), "refunded", hash(2));
      s.markRefundSent("d1".padEnd(64, "0"), hash(3));
      assert.equal(s.getClaim("d1".padEnd(64, "0"))?.refundTxHash, hash(2));
    });

    it("rejects a state outside the four", () => {
      assert.throws(() => open().insertClaim(claim({ state: "weird" as never })), /CHECK/);
    });
  });

  describe("phone codes and the sponsorship log", () => {
    it("counts codes in a window, tracks attempts, and uses a code up once", () => {
      const s = open();
      s.insertPhoneCode("accept", "h1", 5_000, 1_000);
      s.insertPhoneCode("accept", "h2", 6_000, 2_000);
      assert.equal(s.countPhoneCodesSince("accept", 1_500), 1);
      assert.equal(s.countPhoneCodesSince("accept", 0), 2);
      const latest = s.latestOpenPhoneCode("accept")!;
      assert.equal(latest.codeHash, "h2");
      assert.equal(s.bumpPhoneAttempts(latest.id), 1);
      assert.equal(s.bumpPhoneAttempts(latest.id), 2);
      assert.equal(s.usePhoneCode(latest.id), true);
      assert.equal(s.usePhoneCode(latest.id), false);
      assert.equal(s.latestOpenPhoneCode("accept")?.codeHash, "h1", "the used code is skipped");
    });

    it("logs a sponsored transaction once and lists newest first", () => {
      const s = open();
      s.recordSponsored({ txHash: hash(1), kind: "create", account: "C1", claimId: "d", createdAt: 10 });
      s.recordSponsored({ txHash: hash(1), kind: "create", account: "C1", claimId: "d", createdAt: 11 });
      s.recordSponsored({ txHash: hash(2), kind: "refund", account: null, claimId: "d", createdAt: 20 });
      assert.deepEqual(s.listSponsored(10).map((r) => r.kind), ["refund", "create"]);
    });
  });
});

describe("profile pictures: who has dealt with whom", () => {
  it("a sent or pending hiy counts, either way round; one that is only prepared, failed or rejected does not", () => {
    const s = new Store(":memory:");
    s.insertHiy(transfer({ preparedId: "p1", idempotencyKey: "k1", from: "CA", to: "CB", state: "success" }));
    assert.equal(s.haveDealings("CA", "CB"), true);
    assert.equal(s.haveDealings("CB", "CA"), true);
    assert.equal(s.haveDealings("CA", "CC"), false);
    s.insertHiy(transfer({ preparedId: "p2", idempotencyKey: "k2", from: "CC", to: "CD", state: "pending" }));
    assert.equal(s.haveDealings("CD", "CC"), true);
    for (const [i, state] of (["prepared", "failed", "rejected"] as const).entries()) {
      s.insertHiy(transfer({ preparedId: `q${i}`, idempotencyKey: `kq${i}`, from: "CE", to: "CF", state }));
    }
    assert.equal(s.haveDealings("CE", "CF"), false, "money that did not move is no dealing");
  });

  it("keeps one picture per wallet, replaces it, and deletes it", () => {
    const s = new Store(":memory:");
    assert.equal(s.getAvatar("CA"), undefined);
    s.putAvatar("CA", Buffer.from([1, 2, 3]), 10);
    s.putAvatar("CA", Buffer.from([4, 5]), 20);
    assert.deepEqual(s.getAvatar("CA"), { bytes: Buffer.from([4, 5]), updatedAt: 20 });
    assert.equal(s.deleteAvatar("CA"), true);
    assert.equal(s.deleteAvatar("CA"), false);
    assert.equal(s.getAvatar("CA"), undefined);
  });
});
