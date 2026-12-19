import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { Store, type TransferRecord } from "./store.js";

const hash = (n: number): string => n.toString(16).padStart(64, "0");

function transfer(over: Partial<TransferRecord> = {}): TransferRecord {
  return {
    preparedId: "prep_1", idempotencyKey: "key-1", requestHash: "h1", from: "CFROM", to: "GTO", amount: 25_000_000n, entryXdr: "AAAA",
    latestLedger: 100, state: "prepared", signedEntryXdr: null, txHash: null, failure: null, createdAt: 1_000, updatedAt: 1_000, ...over,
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

    it("refuses a database written by a newer schema", () => {
      const path = join(tmp(), "future.sqlite");
      const raw = new Database(path);
      raw.pragma("user_version = 99");
      raw.close();
      assert.throws(() => new Store(path), /newer than this relay understands/);
    });
  });
});
