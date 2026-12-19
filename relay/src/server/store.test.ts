import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { MAX_STRIKES, Store, type DropRecord, type TransferRecord } from "./store.js";

const hash = (n: number): string => n.toString(16).padStart(64, "0");

function transfer(over: Partial<TransferRecord> = {}): TransferRecord {
  return {
    preparedId: "prep_1", idempotencyKey: "key-1", requestHash: "h1", from: "CFROM", to: "GTO", amount: 25_000_000n, entryXdr: "AAAA",
    latestLedger: 100, state: "prepared", signedEntryXdr: null, txHash: null, failure: null, strikes: 0, kind: "transfer", params: null, createdAt: 1_000, updatedAt: 1_000, ...over,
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
    s.insertTransfer(transfer({ amount: big }));
    const back = s.getTransfer("prep_1")!;
    assert.equal(back.amount, big);
    assert.deepEqual(back, transfer({ amount: big }));
    assert.deepEqual(s.getTransferByKey("key-1"), back);
    assert.equal(s.getTransfer("nope"), undefined);
  });

  it("enforces a unique idempotency key and a unique prepared id", () => {
    const s = open();
    s.insertTransfer(transfer());
    assert.throws(() => s.insertTransfer(transfer({ preparedId: "prep_2" })), /UNIQUE/);
    assert.throws(() => s.insertTransfer(transfer({ idempotencyKey: "key-2" })), /UNIQUE/);
  });

  it("moves prepared -> pending -> success, and only in that order", () => {
    const s = open();
    s.insertTransfer(transfer());
    s.markPending("prep_1", "SIGNED", hash(7), 2_000);
    const pending = s.getTransfer("prep_1")!;
    assert.deepEqual([pending.state, pending.signedEntryXdr, pending.txHash, pending.updatedAt], ["pending", "SIGNED", hash(7), 2_000]);
    assert.throws(() => s.markPending("prep_1", "OTHER", hash(8), 3_000), /not in state prepared/, "cannot be sent twice");
    assert.equal(s.markFinished("prep_1", "success", null, 4_000), true);
    assert.equal(s.getTransfer("prep_1")!.state, "success");
    assert.equal(s.getTransfer("prep_1")!.signedEntryXdr, "SIGNED");
  });

  it("stores a failure and returns it", () => {
    const s = open();
    s.insertTransfer(transfer());
    s.markPending("prep_1", "SIGNED", hash(7), 2_000);
    s.markFinished("prep_1", "failed", { code: "transaction_failed", message: "m", cause: "c" }, 3_000);
    assert.deepEqual(s.getTransfer("prep_1")!.failure, { code: "transaction_failed", message: "m", cause: "c" });
  });

  it("markFinished is a no-op that reports false when the transfer is not pending", () => {
    const s = open();
    s.insertTransfer(transfer());
    assert.equal(s.markFinished("prep_1", "success", null, 1), false, "still prepared");
    s.markPending("prep_1", "SIGNED", hash(7), 2);
    assert.equal(s.markFinished("prep_1", "success", null, 3), true);
    assert.equal(s.markFinished("prep_1", "failed", { code: "x", message: "y" }, 4), false, "first writer wins");
    assert.equal(s.getTransfer("prep_1")!.state, "success");
    assert.equal(s.markFinished("missing", "success", null, 5), false);
  });

  it("refuses a state outside the allowed set", () => {
    const s = open();
    assert.throws(() => s.insertTransfer(transfer({ state: "weird" as never })), /CHECK/);
  });

  describe("recordStrike (D-028)", () => {
    const reason = { code: "entry_mismatch", message: "the signed entry differs", cause: "nonce" };

    it("counts up and leaves the transfer prepared until the last strike, which stores the reason", () => {
      const s = open();
      s.insertTransfer(transfer());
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
      s.insertTransfer(transfer({ preparedId: "closed", idempotencyKey: "k1", strikes: MAX_STRIKES, state: "rejected" }));
      s.insertTransfer(transfer({ preparedId: "sent", idempotencyKey: "k2" }));
      s.markPending("sent", "SIGNED", hash(1), 5);
      s.insertTransfer(transfer({ preparedId: "done", idempotencyKey: "k3" }));
      s.markPending("done", "SIGNED", hash(2), 5);
      s.markFinished("done", "success", null, 6);
      for (const id of ["closed", "sent", "done", "missing"]) assert.equal(s.recordStrike(id, reason, 9), undefined, id);
      assert.equal(s.getTransfer("closed")?.strikes, MAX_STRIKES, "never past the maximum");
      assert.equal(s.getTransfer("sent")?.strikes, 0);
      assert.equal(s.getTransfer("sent")?.state, "pending");
      assert.equal(s.getTransfer("done")?.state, "success");
    });

    it("cannot be sent after it closed: markPending refuses a rejected transfer", () => {
      const s = open();
      s.insertTransfer(transfer());
      for (let i = 0; i < MAX_STRIKES; i++) s.recordStrike("prep_1", reason, 2_000);
      assert.throws(() => s.markPending("prep_1", "SIGNED", hash(1), 3_000), /not in state prepared/);
      assert.equal(s.getTransfer("prep_1")?.txHash, null);
    });
  });

  describe("on disk", () => {
    const dirs: string[] = [];
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
    const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "relay-store-")); dirs.push(d); return d; };

    it("creates missing directories and keeps data across reopen", () => {
      const path = join(tmp(), "nested", "deeper", "relay.sqlite");
      const a = open(path);
      a.insertTransfer(transfer());
      a.close();
      const b = open(path);
      assert.equal(b.getTransfer("prep_1")?.amount, 25_000_000n);
    });

    it("keeps the strike count and the closed state across a restart", () => {
      const path = join(tmp(), "relay.sqlite");
      const a = open(path);
      a.insertTransfer(transfer());
      a.recordStrike("prep_1", { code: "expired_signature", message: "m" }, 2_000);
      a.recordStrike("prep_1", { code: "expired_signature", message: "m" }, 2_001);
      a.close();
      const b = open(path);
      assert.equal(b.getTransfer("prep_1")?.strikes, 2);
      assert.equal(b.getTransfer("prep_1")?.state, "prepared");
      assert.equal(b.recordStrike("prep_1", { code: "expired_signature", message: "last" }, 2_002)?.state, "rejected");
      b.close();
      const c = open(path);
      assert.equal(c.getTransfer("prep_1")?.state, "rejected");
      assert.equal(c.getTransfer("prep_1")?.failure?.message, "last");
    });

    it("a new database is schema v3 and accepts the rejected state", () => {
      const path = join(tmp(), "fresh.sqlite");
      open(path).close();
      const raw = new Database(path);
      assert.equal(raw.pragma("user_version", { simple: true }), 3);
      raw.close();
      const s = open(path);
      assert.doesNotThrow(() => s.insertTransfer(transfer({ state: "rejected", strikes: MAX_STRIKES })));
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

      it("keeps every row and every column, starts the strike count at 0 and moves to v3", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const s = open(path);

        assert.deepEqual(s.getAccount("C1"), { address: "C1", credentialId: "aa", publicKey: "04", deployTxHash: null, createdAt: 1 });
        assert.equal(s.getDeployRequest("dk")?.address, "C1");
        for (const [id, state] of [["prepared", "prepared"], ["pending", "pending"], ["success", "success"], ["failed", "failed"]] as const) {
          const t = s.getTransfer(`p_${id}`)!;
          assert.equal(t.state, state, id);
          assert.equal(t.strikes, 0, id);
          assert.equal(t.amount, 9_007_199_254_740_993n, `${id}: amount exact beyond 2^53`);
          assert.equal(t.idempotencyKey, `k_${id}`);
          assert.equal(t.createdAt, 1_000);
          assert.equal(t.updatedAt, 1_001);
        }
        assert.equal(s.getTransfer("p_pending")?.txHash, hash(1));
        assert.equal(s.getTransfer("p_pending")?.signedEntryXdr, "SIGNED");
        assert.deepEqual(s.getTransfer("p_failed")?.failure, { code: "transaction_failed", message: "m", cause: "c" });
        s.close();

        const raw = new Database(path);
        assert.equal(raw.pragma("user_version", { simple: true }), 3);
        const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
        assert.deepEqual(tables, ["accounts", "deploy_requests", "drop_calls", "drops", "phone_codes", "prepared_transfers", "sponsored_txs"], "no leftover temporary table");
        raw.close();
      });

      it("the migrated table accepts strikes and `rejected`, and still enforces both unique keys", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const s = open(path);
        for (let i = 0; i < MAX_STRIKES; i++) s.recordStrike("p_prepared", { code: "expired_signature", message: "m" }, 5_000);
        assert.equal(s.getTransfer("p_prepared")?.state, "rejected");
        assert.throws(() => s.insertTransfer(transfer({ preparedId: "new", idempotencyKey: "k_prepared" })), /UNIQUE/);
        assert.throws(() => s.insertTransfer(transfer({ preparedId: "p_pending", idempotencyKey: "other" })), /UNIQUE/);
        assert.throws(() => s.insertTransfer(transfer({ preparedId: "bad", idempotencyKey: "kb", state: "weird" as never })), /CHECK/);
        assert.doesNotThrow(() => s.insertTransfer(transfer({ preparedId: "ok", idempotencyKey: "kok" })));
      });

      it("migrating twice is a no-op: a v2 file reopens with its data and strikes", () => {
        const path = join(tmp(), "v1.sqlite");
        writeV1(path);
        const first = open(path);
        first.recordStrike("p_prepared", { code: "expired_signature", message: "m" }, 5_000);
        first.close();
        const again = open(path);
        assert.equal(again.getTransfer("p_prepared")?.strikes, 1);
        assert.equal(again.getTransfer("p_success")?.state, "success");
      });
    });

    it("migrates a v2 file to v3: existing transfers become kind transfer, and the drop tables appear", () => {
      const path = join(tmp(), "v2.sqlite");
      const first = open(path);
      first.insertTransfer(transfer({ preparedId: "old", idempotencyKey: "old-key" }));
      first.close();
      // Put the file back to exactly what a v2 relay left: no kind/params columns, no drop tables, user_version 2.
      const raw = new Database(path);
      raw.exec("DROP TABLE drops; DROP TABLE phone_codes; DROP TABLE sponsored_txs; ALTER TABLE prepared_transfers DROP COLUMN kind; ALTER TABLE prepared_transfers DROP COLUMN params_json;");
      raw.pragma("user_version = 2");
      raw.close();

      const s = open(path);
      const old = s.getTransfer("old")!;
      assert.equal(old.kind, "transfer");
      assert.equal(old.params, null);
      assert.equal(s.listDrops("C1", 10).length, 0);
    });

    it("refuses a database written by a newer schema", () => {
      const path = join(tmp(), "future.sqlite");
      const raw = new Database(path);
      raw.pragma("user_version = 99");
      raw.close();
      assert.throws(() => new Store(path), /newer than this relay understands/);
    });
  });

  describe("drops", () => {
    const drop = (over: Partial<DropRecord> = {}): DropRecord => ({
      dropId: "d1".padEnd(64, "0"), sender: "CSENDER", recipient: "CRECIPIENT", phone: null, amount: 9_223_372_036_854_775_807n, reason: "Taxi",
      createdAt: 1_000, expiresAt: 87_400, state: "open", createTxHash: hash(1), settleTxHash: null, refundTxHash: null, ...over,
    });

    it("round-trips a drop with an exact amount and lists it for the sender and for the recipient, newest first", () => {
      const s = open();
      s.insertDrop(drop());
      s.insertDrop(drop({ dropId: "d2".padEnd(64, "0"), createdAt: 2_000, recipient: null, phone: "+2348012345678" }));
      assert.deepEqual(s.getDrop("d1".padEnd(64, "0")), drop());
      assert.deepEqual(s.listDrops("CSENDER", 10).map((d) => d.createdAt), [2_000, 1_000]);
      assert.deepEqual(s.listDrops("CRECIPIENT", 10).map((d) => d.createdAt), [1_000]);
      assert.equal(s.listDrops("CNOBODY", 10).length, 0);
      assert.equal(s.listDrops("CSENDER", 1).length, 1, "the limit applies");
    });

    it("keeps the first record when the same drop id is inserted again", () => {
      const s = open();
      s.insertDrop(drop());
      s.insertDrop(drop({ reason: "changed" }));
      assert.equal(s.getDrop("d1".padEnd(64, "0"))?.reason, "Taxi");
    });

    it("lists only open drops that have expired, oldest expiry first, and settles one once", () => {
      const s = open();
      s.insertDrop(drop({ dropId: "a".repeat(64), expiresAt: 500 }));
      s.insertDrop(drop({ dropId: "b".repeat(64), expiresAt: 300 }));
      s.insertDrop(drop({ dropId: "c".repeat(64), expiresAt: 9_999 }));
      s.insertDrop(drop({ dropId: "d".repeat(64), expiresAt: 100, state: "claimed" }));
      assert.deepEqual(s.openDropsExpiredBy(600, 10).map((d) => d.dropId[0]), ["b", "a"]);
      assert.equal(s.settleDrop("a".repeat(64), "refunded", hash(7)), true);
      assert.equal(s.settleDrop("a".repeat(64), "refunded", hash(8)), false, "first writer wins");
      assert.equal(s.getDrop("a".repeat(64))?.refundTxHash, hash(7));
      assert.deepEqual(s.openDropsExpiredBy(600, 10).map((d) => d.dropId[0]), ["b"]);
    });

    it("keeps a claim's hash apart from a refund's", () => {
      const s = open();
      s.insertDrop(drop());
      assert.equal(s.settleDrop("d1".padEnd(64, "0"), "claimed", hash(3)), true);
      const back = s.getDrop("d1".padEnd(64, "0"))!;
      assert.equal(back.settleTxHash, hash(3));
      assert.equal(back.refundTxHash, null);
    });

    it("remembers the refund that was sent; a resend after a failed one replaces it, and a settled drop is left alone", () => {
      const s = open();
      s.insertDrop(drop());
      s.markRefundSent("d1".padEnd(64, "0"), hash(1));
      s.markRefundSent("d1".padEnd(64, "0"), hash(2));
      assert.equal(s.getDrop("d1".padEnd(64, "0"))?.refundTxHash, hash(2));
      s.settleDrop("d1".padEnd(64, "0"), "refunded", hash(2));
      s.markRefundSent("d1".padEnd(64, "0"), hash(3));
      assert.equal(s.getDrop("d1".padEnd(64, "0"))?.refundTxHash, hash(2));
    });

    it("rejects a state outside the four", () => {
      assert.throws(() => open().insertDrop(drop({ state: "weird" as never })), /CHECK/);
    });
  });

  describe("phone codes and the sponsorship log", () => {
    it("counts codes in a window, tracks attempts, and uses a code up once", () => {
      const s = open();
      s.insertPhoneCode("drop", "h1", 5_000, 1_000);
      s.insertPhoneCode("drop", "h2", 6_000, 2_000);
      assert.equal(s.countPhoneCodesSince("drop", 1_500), 1);
      assert.equal(s.countPhoneCodesSince("drop", 0), 2);
      const latest = s.latestOpenPhoneCode("drop")!;
      assert.equal(latest.codeHash, "h2");
      assert.equal(s.bumpPhoneAttempts(latest.id), 1);
      assert.equal(s.bumpPhoneAttempts(latest.id), 2);
      assert.equal(s.usePhoneCode(latest.id), true);
      assert.equal(s.usePhoneCode(latest.id), false);
      assert.equal(s.latestOpenPhoneCode("drop")?.codeHash, "h1", "the used code is skipped");
    });

    it("logs a sponsored transaction once and lists newest first", () => {
      const s = open();
      s.recordSponsored({ txHash: hash(1), kind: "create", account: "C1", dropId: "d", createdAt: 10 });
      s.recordSponsored({ txHash: hash(1), kind: "create", account: "C1", dropId: "d", createdAt: 11 });
      s.recordSponsored({ txHash: hash(2), kind: "refund", account: null, dropId: "d", createdAt: 20 });
      assert.deepEqual(s.listSponsored(10).map((r) => r.kind), ["refund", "create"]);
    });
  });
});
