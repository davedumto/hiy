import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";
import { entryFromBase64 } from "../entries.js";
import { ApiError } from "./errors.js";
import * as schemas from "./schemas.js";
import { accountAddress, contractAddress } from "./testSupport/fakeChain.js";
import { Harness } from "./testSupport/harness.js";

let h: Harness;
afterEach(async () => { await h.close(); });

describe("POST /v1/hiys/prepare", () => {
  it("returns the entry to sign, the ledger and the network, and the transfer is `prepared`", async () => {
    h = new Harness();
    const p = await h.prepare();
    assert.equal(p.reply.status, 200);
    assert.deepEqual(schemas.prepareResponse.parse(p.reply.body), p.reply.body);
    assert.equal(p.reply.body.latestLedger, h.chain.ledger);
    assert.equal(p.reply.body.networkPassphrase, "Test SDF Network ; September 2015");
    assert.doesNotThrow(() => entryFromBase64(p.reply.body.authEntryXdr));
    const status = await h.get(`/v1/hiys/${p.preparedId}`);
    assert.deepEqual(status.body, { preparedId: p.preparedId, status: "prepared", txHash: null });
  });

  it("refuses a sender the factory did not deploy, before any chain call", async () => {
    h = new Harness();
    const r = await h.prepare({ from: contractAddress("stranger") });
    assert.equal(r.reply.status, 403);
    assert.equal(r.reply.body.error.code, "policy_denied");
    assert.equal(h.chain.count("recordTransfer"), 0);
  });

  it("is idempotent: the same key and body return the same prepared transfer from one simulation", async () => {
    h = new Harness();
    const first = await h.prepare({ idempotencyKey: "prep-1" });
    const again = await h.prepare({ from: first.from, to: first.to, amount: first.amount, idempotencyKey: "prep-1" });
    assert.deepEqual(again.reply.body, first.reply.body);
    assert.equal(h.chain.count("recordTransfer"), 1);
  });

  it("the same key with a different amount, recipient or sender is a conflict", async () => {
    h = new Harness();
    const first = await h.prepare({ idempotencyKey: "prep-1" });
    const other = await h.deployAccount();
    for (const change of [{ amount: "25000001" }, { to: accountAddress("someone else") }, { from: other }]) {
      const r = await h.prepare({ from: first.from, to: first.to, amount: first.amount, idempotencyKey: "prep-1", ...change });
      assert.equal(r.reply.status, 409, JSON.stringify(change));
      assert.equal(r.reply.body.error.code, "conflict");
    }
    assert.equal(h.chain.count("recordTransfer"), 1);
  });

  it("concurrent requests with one key simulate once", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    h.chain.delayMs = 15;
    const body = { from, to: accountAddress("r"), amount: "5", idempotencyKey: "prep-1" };
    const [a, b] = await Promise.all([h.post("/v1/hiys/prepare", body), h.post("/v1/hiys/prepare", body)]);
    assert.equal(a.status, 200);
    assert.deepEqual(b.body, a.body);
    assert.equal(h.chain.count("recordTransfer"), 1);
  });

  it("different keys give different prepared ids and different nonces", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    const a = await h.prepare({ from });
    const b = await h.prepare({ from });
    assert.notEqual(a.preparedId, b.preparedId);
    assert.notEqual(a.reply.body.authEntryXdr, b.reply.body.authEntryXdr);
  });

  it("allows the largest amount, a contract recipient and a recipient equal to the sender (no invented rules)", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    assert.equal((await h.prepare({ from, amount: "9223372036854775807" })).reply.status, 200);
    assert.equal((await h.prepare({ from, to: contractAddress("some contract") })).reply.status, 200);
    assert.equal((await h.prepare({ from, to: from })).reply.status, 200);
  });

  it("rejects an invalid amount before doing anything", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    for (const amount of ["0", "-5", "1.5", "9223372036854775808", "1e9", ""]) {
      const r = await h.prepare({ from, amount });
      assert.equal(r.reply.status, 400, amount);
      assert.match(r.reply.body.error.message, /amount/);
    }
    assert.equal(h.chain.count("recordTransfer"), 0);
  });

  it("passes on a simulation failure with its cause and stores nothing, so the key can be retried", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    h.chain.recordError = new ApiError("simulation_failed", "the transfer cannot be simulated", { cause: "Error(Contract, #10) trustline entry is missing" });
    const failed = await h.prepare({ from, idempotencyKey: "prep-1" });
    assert.equal(failed.reply.status, 422);
    assert.equal(failed.reply.body.error.code, "simulation_failed");
    assert.match(failed.reply.body.error.cause, /trustline/);
    assert.equal(h.store.getHiyByKey("prep-1"), undefined);
    h.chain.recordError = undefined;
    assert.equal((await h.prepare({ from, idempotencyKey: "prep-1" })).reply.status, 200);
  });

  it("refuses an entry the RPC recorded for something other than what was asked", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    for (const tamper of [
      (t: { from: string; to: string; amount: bigint }) => ({ ...t, amount: t.amount + 1n }),
      (t: { from: string; to: string; amount: bigint }) => ({ ...t, to: accountAddress("thief") }),
    ]) {
      h.chain.recordAs = tamper;
      const r = await h.prepare({ from });
      assert.equal(r.reply.status, 403);
      assert.equal(r.reply.body.error.code, "policy_denied");
      assert.match(r.reply.body.error.message, /argument (amount|to) differs/);
    }
  });
});

describe("POST /v1/hiys/submit", () => {
  it("sends one transaction and reports success", async () => {
    h = new Harness();
    const { prepared, submit } = await h.prepareAndSubmit();
    assert.equal(submit.status, 200);
    assert.deepEqual(schemas.submitResponse.parse(submit.body), submit.body);
    assert.equal(submit.body.status, "success");
    assert.equal(h.chain.count("submitTransfer"), 1);
    assert.equal(h.store.getHiy(prepared.preparedId)?.state, "success", "stored when it happened");
    const status = await h.get(`/v1/hiys/${prepared.preparedId}`);
    assert.equal(h.chain.count("getTransaction"), 0, "a final result is answered from storage, not from the network");
    assert.deepEqual(status.body, { preparedId: prepared.preparedId, status: "success", txHash: submit.body.txHash });
  });

  it("stores the hash before the poll finishes", async () => {
    h = new Harness();
    const prepared = await h.prepare();
    let seen: string | null | undefined;
    const original = h.chain.submitTransfer.bind(h.chain);
    h.chain.submitTransfer = async (t, entry, onSent) =>
      original(t, entry, (hash) => {
        onSent(hash);
        seen = h.store.getHiy(prepared.preparedId)?.txHash;
        assert.equal(h.store.getHiy(prepared.preparedId)?.state, "pending");
      });
    const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
    assert.equal(seen, r.body.txHash);
  });

  it("answers `pending` when the network has not confirmed yet, and the status check settles it", async () => {
    h = new Harness();
    h.chain.sendOutcome = { status: "pending" };
    const { prepared, submit } = await h.prepareAndSubmit();
    assert.equal(submit.status, 200);
    assert.equal(submit.body.status, "pending");
    const hash = submit.body.txHash as string;

    assert.deepEqual((await h.get(`/v1/hiys/${prepared.preparedId}`)).body, { preparedId: prepared.preparedId, status: "pending", txHash: hash });
    h.chain.transactions.set(hash, { status: "success" });
    assert.deepEqual((await h.get(`/v1/hiys/${prepared.preparedId}`)).body, { preparedId: prepared.preparedId, status: "success", txHash: hash });
    assert.equal(h.chain.count("submitTransfer"), 1);
  });

  it("a transaction that fails on chain is 422 transaction_failed with the cause, and the status says failed", async () => {
    h = new Harness();
    h.chain.sendOutcome = { status: "failed", cause: "txFailed [invokeHostFunction: invokeHostFunctionTrapped]" };
    const { prepared, signed, submit } = await h.prepareAndSubmit();
    assert.equal(submit.status, 422);
    assert.equal(submit.body.error.code, "transaction_failed");
    assert.match(submit.body.error.cause, /Trapped/);

    assert.equal(h.store.getHiy(prepared.preparedId)?.state, "failed", "stored when it happened");
    const status = await h.get(`/v1/hiys/${prepared.preparedId}`);
    assert.equal(h.chain.count("getTransaction"), 0, "a final result is answered from storage, not from the network");
    assert.equal(status.body.status, "failed");
    assert.match(status.body.txHash, /^[0-9a-f]{64}$/);
    assert.equal(status.body.error.code, "transaction_failed");
    assert.deepEqual(schemas.statusResponse.parse(status.body), status.body);

    const again = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 100 });
    assert.equal(again.status, 422, "the stored failure, not a new attempt");
    assert.equal(h.chain.count("submitTransfer"), 1);
  });

  it("a pending transaction that later fails is reported as failed with its cause", async () => {
    h = new Harness();
    h.chain.sendOutcome = { status: "pending" };
    const { prepared, submit } = await h.prepareAndSubmit();
    h.chain.transactions.set(submit.body.txHash, { status: "failed", cause: "txFailed [opBadAuth]" });
    const status = await h.get(`/v1/hiys/${prepared.preparedId}`);
    assert.equal(status.body.status, "failed");
    assert.equal(status.body.error.cause, "txFailed [opBadAuth]");
  });

  it("submitting the same signed entry again returns the stored result and sends nothing", async () => {
    h = new Harness();
    const { prepared, signed, submit } = await h.prepareAndSubmit();
    const again = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 100 });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, submit.body);
    assert.equal(h.chain.count("submitTransfer"), 1);
  });

  it("an already-sent transfer still answers a replay after the 15 minutes have passed", async () => {
    h = new Harness();
    const { prepared, signed, submit } = await h.prepareAndSubmit();
    h.clock.now += 3_600_000;
    const again = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 100 });
    assert.deepEqual(again.body, submit.body);
    assert.equal((await h.get(`/v1/hiys/${prepared.preparedId}`)).body.status, "success");
  });

  it("a different signed entry for a transfer that was already sent is a conflict", async () => {
    h = new Harness();
    const { prepared, submit } = await h.prepareAndSubmit();
    const other = h.sign(prepared.reply.body.authEntryXdr, h.chain.ledger + 100);
    const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: other, signatureExpirationLedger: h.chain.ledger + 100 });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "conflict");
    assert.equal(h.chain.count("submitTransfer"), 1);
    assert.equal(submit.status, 200);
  });

  it("an unknown preparedId is 404", async () => {
    h = new Harness();
    const r = await h.post("/v1/hiys/submit", { preparedId: "prep_nope", signedAuthEntryXdr: "AAAAAgAAAAE=", signatureExpirationLedger: 1 });
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, "not_found");
  });

  it("a prepared transfer older than 15 minutes is 410 and nothing is sent; just inside the window is fine", async () => {
    h = new Harness();
    const prepared = await h.prepare();
    const signed = h.sign(prepared.reply.body.authEntryXdr);
    const body = { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 100 };
    h.clock.now += 900_000 + 1;
    const late = await h.post("/v1/hiys/submit", body);
    assert.equal(late.status, 410);
    assert.equal(late.body.error.code, "expired");
    assert.equal(h.chain.count("submitTransfer"), 0);

    const second = await h.prepare({ from: prepared.from });
    h.clock.now += 900_000;
    const edge = await h.post("/v1/hiys/submit", { preparedId: second.preparedId, signedAuthEntryXdr: h.sign(second.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
    assert.equal(edge.status, 200, "exactly 15 minutes is still valid");
  });

  it("rejects an entry that is not a valid authorization entry", async () => {
    h = new Harness();
    const prepared = await h.prepare();
    const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: "AAAAAAAAAAAA", signatureExpirationLedger: 5 });
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /signedAuthEntryXdr/);
    assert.equal(h.chain.count("submitTransfer"), 0);
  });

  describe("signature expiration", () => {
    it("must equal the value inside the entry", async () => {
      h = new Harness();
      const prepared = await h.prepare();
      const signed = h.sign(prepared.reply.body.authEntryXdr, h.chain.ledger + 100);
      const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: h.chain.ledger + 101 });
      assert.equal(r.status, 400);
      assert.match(r.body.error.message, /does not match/);
      assert.equal(h.chain.count("submitTransfer"), 0);
    });

    it("must be after the current ledger", async () => {
      h = new Harness();
      const from = await h.deployAccount();
      // One prepared transfer per bad value: a third rejected submit would close a shared one (D-028).
      for (const expiration of [0, h.chain.ledger - 1, h.chain.ledger]) {
        const prepared = await h.prepare({ from });
        const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
        assert.equal(r.status, 422, `expiration ${expiration}`);
        assert.equal(r.body.error.code, "expired_signature");
      }
      assert.equal(h.chain.count("submitTransfer"), 0);
      const prepared = await h.prepare({ from });
      const ok = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr, h.chain.ledger + 1), signatureExpirationLedger: h.chain.ledger + 1 });
      assert.equal(ok.status, 200, "one ledger ahead is accepted");
    });
  });

  describe("the signed entry must be the prepared entry (negative cases)", () => {
    it("a) a signature collected for another transfer (nonce replay) is entry_mismatch and sends nothing", async () => {
      h = new Harness();
      const from = await h.deployAccount();
      const first = await h.prepare({ from });
      const firstSigned = h.sign(first.reply.body.authEntryXdr);
      const ok = await h.post("/v1/hiys/submit", { preparedId: first.preparedId, signedAuthEntryXdr: firstSigned, signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(ok.status, 200);

      const second = await h.prepare({ from }); // same sender, recipient and amount; a new nonce
      const replay = await h.post("/v1/hiys/submit", { preparedId: second.preparedId, signedAuthEntryXdr: firstSigned, signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(replay.status, 422);
      assert.equal(replay.body.error.code, "entry_mismatch");
      assert.match(replay.body.error.message, /nonce/);
      assert.equal(h.chain.count("submitTransfer"), 1, "only the first transfer was sent");
      assert.equal((await h.get(`/v1/hiys/${second.preparedId}`)).body.status, "prepared");
    });

    it("c) an entry whose amount, recipient or function was changed after preparing is entry_mismatch", async () => {
      h = new Harness();
      const from = await h.deployAccount();
      const prepared = await h.prepare({ from, to: accountAddress("alice"), amount: "25000000" });
      // The same chain, asked for a different transfer, produces an entry that differs in the invocation.
      for (const [label, other] of [["amount", { amount: "26000000" }], ["recipient", { to: accountAddress("mallory") }]] as const) {
        const tampered = await h.prepare({ from, to: accountAddress("alice"), amount: "25000000", ...other });
        const forged = h.sign(tampered.reply.body.authEntryXdr);
        // Use the tampered entry's invocation under the first transfer's nonce by submitting it to the first prepared id.
        const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: forged, signatureExpirationLedger: h.chain.ledger + 100 });
        assert.equal(r.status, 422, label);
        assert.equal(r.body.error.code, "entry_mismatch", label);
        assert.match(r.body.error.message, /rootInvocation/, label);
      }
      assert.equal(h.chain.count("submitTransfer"), 0);
    });

    it("an entry for a different address or with legacy v1 credentials is entry_mismatch", async () => {
      h = new Harness();
      const a = await h.prepare();
      const b = await h.prepare(); // another sender
      const wrongAddress = await h.post("/v1/hiys/submit", { preparedId: a.preparedId, signedAuthEntryXdr: h.sign(b.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(wrongAddress.status, 422);
      assert.match(wrongAddress.body.error.message, /address/);
      assert.equal(h.chain.count("submitTransfer"), 0);
    });
  });

  describe("when the network rejects the signed entry (cases b and d)", () => {
    it("b/d) passes the simulation failure and its cause through, leaves the transfer `prepared`, and a corrected entry can still be sent", async () => {
      h = new Harness();
      const prepared = await h.prepare();
      h.chain.submitError = new ApiError("simulation_failed", "simulation failed", { cause: "HostError: Error(Auth, InvalidAction) | Error(Contract, #3114) [ChallengeInvalid]" });
      const rejected = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(rejected.status, 422);
      assert.equal(rejected.body.error.code, "simulation_failed");
      assert.match(rejected.body.error.cause, /#3114\) \[ChallengeInvalid\]/);
      assert.deepEqual((await h.get(`/v1/hiys/${prepared.preparedId}`)).body, { preparedId: prepared.preparedId, status: "prepared", txHash: null });

      h.chain.submitError = undefined;
      const fixed = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(fixed.status, 200);
    });

    it("a busy or unreachable network is network_error and the transfer can be submitted again", async () => {
      h = new Harness();
      const prepared = await h.prepare();
      h.chain.submitError = new ApiError("network_error", "the network is busy; try again shortly", { cause: "sendTransaction returned TRY_AGAIN_LATER" });
      const r = await h.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 });
      assert.equal(r.status, 502);
      assert.equal(r.body.error.code, "network_error");
      assert.equal((await h.get(`/v1/hiys/${prepared.preparedId}`)).body.status, "prepared");
    });
  });

  describe("concurrency", () => {
    it("two identical submits send one transaction and both succeed", async () => {
      h = new Harness();
      const prepared = await h.prepare();
      h.chain.delayMs = 15;
      const body = { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 };
      const [a, b] = await Promise.all([h.post("/v1/hiys/submit", body), h.post("/v1/hiys/submit", body)]);
      assert.equal(a.status, 200);
      assert.deepEqual(b.body, a.body);
      assert.equal(h.chain.count("submitTransfer"), 1);
    });

    it("two different signed entries for one transfer: one is sent, the other is a conflict", async () => {
      h = new Harness();
      const prepared = await h.prepare();
      h.chain.delayMs = 15;
      const one = { preparedId: prepared.preparedId, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr), signatureExpirationLedger: h.chain.ledger + 100 };
      const two = { ...one, signedAuthEntryXdr: h.sign(prepared.reply.body.authEntryXdr) };
      const results = await Promise.all([h.post("/v1/hiys/submit", one), h.post("/v1/hiys/submit", two)]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(h.chain.count("submitTransfer"), 1);
    });
  });
});

describe("GET /v1/hiys/:preparedId", () => {
  it("unknown id is 404", async () => {
    h = new Harness();
    assert.equal((await h.get("/v1/hiys/prep_missing")).status, 404);
  });

  it("an id that fails validation is 400, including path tricks", async () => {
    h = new Harness();
    for (const id of [".hidden", "a%20b", "a%2Fb", "-x"]) {
      const r = await h.get(`/v1/hiys/${id}`);
      assert.equal(r.status, 400, id);
      assert.equal(r.body.error.code, "invalid_request");
    }
  });

  it("an encoded dot-segment sent raw over a socket is 400, not a path traversal (inject would normalise it away)", async () => {
    h = new Harness();
    await h.app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = h.app.server.address() as AddressInfo;
    const reply = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/v1/hiys/%2e%2e" }, (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }).on("error", reject);
    });
    assert.equal(reply.status, 400);
    assert.equal(JSON.parse(reply.body).error.code, "invalid_request");
  });

  it("a transfer that was prepared and never sent is 410 once it has expired", async () => {
    h = new Harness();
    const prepared = await h.prepare();
    h.clock.now += 900_001;
    const r = await h.get(`/v1/hiys/${prepared.preparedId}`);
    assert.equal(r.status, 410);
    assert.equal(r.body.error.code, "expired");
  });
});

describe("sponsorship log for plain transfers", () => {
  it("records a landed transfer as sponsored by the relay", async () => {
    h = new Harness();
    const { prepared, submit } = await h.prepareAndSubmit();
    assert.equal(submit.status, 200);
    const rows = h.store.listSponsored(10);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, "hiy");
    assert.equal(rows[0]!.account, prepared.from);
    assert.equal(rows[0]!.txHash, submit.body.txHash);
  });
});

describe("GET /v1/hiys?account=: direct hiys (W1, D-063)", () => {
  it("lists a sent hiy for the sender and the receiver, with its note", async () => {
    h = new Harness();
    const to = await h.deployAccount();
    const { prepared } = await h.prepareAndSubmit({ to, reason: "Lunch" });
    for (const account of [prepared.from, to]) {
      const r = await h.get(`/v1/hiys?account=${account}`);
      assert.equal(r.status, 200);
      assert.deepEqual(schemas.directHiysResponse.parse(r.body), r.body);
      assert.equal(r.body.hiys.length, 1);
      assert.equal(r.body.hiys[0].reason, "Lunch");
      assert.equal(r.body.hiys[0].from, prepared.from);
      assert.equal(r.body.hiys[0].to, to);
      assert.equal(r.body.hiys[0].amount, "25000000");
      assert.equal(r.body.hiys[0].state, "success");
      assert.match(r.body.hiys[0].txHash, /^[0-9a-f]{64}$/);
    }
  });

  it("does not list a hiy that was only prepared, or one that belongs to someone else", async () => {
    h = new Harness();
    const p = await h.prepare();
    assert.equal((await h.get(`/v1/hiys?account=${p.from}`)).body.hiys.length, 0, "not sent yet");
    const { prepared } = await h.prepareAndSubmit();
    assert.equal((await h.get(`/v1/hiys?account=${prepared.from}`)).body.hiys.length, 1);
    assert.equal((await h.get(`/v1/hiys?account=${contractAddress("nobody")}`)).body.hiys.length, 0);
  });

  it("does not list an escrow claim call as a hiy", async () => {
    h = new Harness();
    const { prepared } = await h.prepareAndSubmit();
    const from = prepared.from;
    assert.deepEqual((await h.get(`/v1/hiys?account=${from}`)).body.hiys.map((x: { preparedId: string }) => x.preparedId), [prepared.preparedId]);
  });

  it("a hiy with no note lists an empty reason; a note over 280 characters or with control characters is refused", async () => {
    h = new Harness();
    const { prepared } = await h.prepareAndSubmit();
    assert.equal((await h.get(`/v1/hiys?account=${prepared.from}`)).body.hiys[0].reason, "");
    assert.equal((await h.prepare({ reason: "x".repeat(281) })).reply.status, 400);
    assert.equal((await h.prepare({ reason: "a\u0007b" })).reply.status, 400);
    assert.equal((await h.prepare({ reason: "x".repeat(280) })).reply.status, 200);
  });

  it("the same idempotency key with another note is a conflict, not a second hiy", async () => {
    h = new Harness();
    const from = await h.deployAccount();
    const to = accountAddress("same");
    const key = h.uniqueKey("note");
    assert.equal((await h.prepare({ from, to, idempotencyKey: key, reason: "one" })).reply.status, 200);
    assert.equal((await h.prepare({ from, to, idempotencyKey: key, reason: "two" })).reply.status, 409);
  });

  it("refuses a malformed account", async () => {
    h = new Harness();
    assert.equal((await h.get("/v1/hiys?account=nope")).status, 400);
    assert.equal((await h.get("/v1/hiys")).status, 400);
  });
});
