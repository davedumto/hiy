import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { MAX_HIYVE_MEMBERS, shareEvenly } from "./hiyves.js";
import { Harness } from "./testSupport/harness.js";
import { TestWallet } from "./testSupport/wallet.js";

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const auth = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

interface Member { wallet: TestWallet; address: string; token: string }

async function member(): Promise<Member> {
  const wallet = await TestWallet.create(h!);
  await h!.deployAccount({ credentialId: wallet.credentialId.toString("hex"), publicKey: wallet.passkey.publicKey65.toString("hex") });
  const r = await h!.post("/v1/session", wallet.fields(h!, "session.open", "session"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { wallet, address: wallet.address, token: r.body.token as string };
}

const people = (n: number): Promise<Member[]> => Promise.all(Array.from({ length: n }, member));

async function hiyve(creator: Member, others: Member[], over: Record<string, unknown> = {}) {
  return h!.post("/v1/hiyves", { name: "Flat 4B", members: others.map((m) => m.address), idempotencyKey: h!.uniqueKey("hiyve"), ...over }, auth(creator.token));
}

async function bill(creator: Member, hiyveId: string, over: Record<string, unknown> = {}) {
  return h!.post(`/v1/hiyves/${hiyveId}/bills`, { title: "Dinner", total: "1000000000", idempotencyKey: h!.uniqueKey("bill"), ...over }, auth(creator.token));
}

/** A hiyve of `n` people with a bill the first of them paid. */
async function billOf(n: number, total = "1000000000", over: Record<string, unknown> = {}) {
  const all = await people(n);
  const [creator, ...others] = all as [Member, ...Member[]];
  const hv = await hiyve(creator, others);
  assert.equal(hv.status, 200, JSON.stringify(hv.body));
  const b = await bill(creator, hv.body.id, { total, ...over });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  return { all, creator, others, hiyveId: hv.body.id as string, bill: b.body };
}

const share = (b: { shares: Array<{ address: string; amount: string }> }, m: Member): string => b.shares.find((s) => s.address === m.address)!.amount;

describe("shareEvenly", () => {
  it("adds up to the total and gives the extra units to the first addresses", () => {
    const got = shareEvenly(10n, ["c", "a", "b"]);
    assert.deepEqual(got, [{ address: "a", amount: 4n }, { address: "b", amount: 3n }, { address: "c", amount: 3n }]);
    for (const total of [1n, 7n, 100n, 1_000_000_007n]) for (let n = 1; n <= 12; n++) {
      const shares = shareEvenly(total, Array.from({ length: n }, (_, i) => `p${i}`));
      assert.equal(shares.reduce((a, s) => a + s.amount, 0n), total);
      const amounts = shares.map((s) => s.amount);
      assert.ok(Math.max(...amounts.map(Number)) - Math.min(...amounts.map(Number)) <= 1, "no two shares differ by more than one unit");
    }
  });

  it("divides the same bill the same way whatever order the people come in", () => {
    assert.deepEqual(shareEvenly(11n, ["b", "a", "c"]), shareEvenly(11n, ["c", "b", "a"]));
  });

  it("refuses to share among nobody", () => {
    assert.throws(() => shareEvenly(10n, []));
  });
});

describe("hiyves", () => {
  it("makes a hiyve of two, with the creator first, and shows it to both and to no one else", async () => {
    h = new Harness();
    const [a, b, stranger] = (await people(3)) as [Member, Member, Member];
    const r = await hiyve(a, [b], { name: undefined });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.members.length, 2);
    assert.equal(r.body.members[0].address, a.address);
    assert.equal(r.body.creator, a.address);
    assert.match(r.body.id, /^[0-9a-f]{32}$/);
    for (const m of [a, b]) {
      assert.equal((await h!.get(`/v1/hiyves/${r.body.id}`, auth(m.token))).status, 200);
      assert.equal((await h!.get("/v1/hiyves", auth(m.token))).body.hiyves.length, 1);
    }
    const missing = await h!.get(`/v1/hiyves/${"f".repeat(32)}`, auth(stranger.token));
    const hidden = await h!.get(`/v1/hiyves/${r.body.id}`, auth(stranger.token));
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.body, missing.body, "a hiyve you are not in looks like one that does not exist");
    assert.equal((await h!.get("/v1/hiyves", auth(stranger.token))).body.hiyves.length, 0);
  });

  it("allows twelve people and refuses thirteen", async () => {
    h = new Harness();
    const all = await people(MAX_HIYVE_MEMBERS);
    const [creator, ...others] = all as [Member, ...Member[]];
    assert.equal((await hiyve(creator, others)).status, 200);
    const extra = await TestWallet.create(h!);
    const tooMany = await h!.post("/v1/hiyves", { members: [...others.map((m) => m.address), extra.address], idempotencyKey: h!.uniqueKey("hiyve") }, auth(creator.token));
    assert.equal(tooMany.status, 400);
  });

  it("needs another person, and counts a repeated or own address once", async () => {
    h = new Harness();
    const [a, b] = (await people(2)) as [Member, Member];
    assert.equal((await hiyve(a, [a])).status, 400, "only yourself");
    const r = await h!.post("/v1/hiyves", { members: [b.address, b.address, a.address], idempotencyKey: h!.uniqueKey("hiyve") }, auth(a.token));
    assert.equal(r.status, 200);
    assert.equal(r.body.members.length, 2);
  });

  it("is idempotent for the same request and refuses the same key for a different one", async () => {
    h = new Harness();
    const [a, b, c] = (await people(3)) as [Member, Member, Member];
    const key = h!.uniqueKey("hiyve");
    const first = await hiyve(a, [b], { idempotencyKey: key });
    const again = await hiyve(a, [b], { idempotencyKey: key });
    assert.equal(again.body.id, first.body.id);
    assert.equal((await hiyve(a, [b, c], { idempotencyKey: key })).status, 409);
    assert.equal((await h!.get("/v1/hiyves", auth(a.token))).body.hiyves.length, 1);
  });

  it("needs a session", async () => {
    h = new Harness();
    const [a, b] = (await people(2)) as [Member, Member];
    assert.equal((await h!.post("/v1/hiyves", { members: [b.address], idempotencyKey: "k1" })).status, 401);
    assert.equal((await h!.get("/v1/hiyves", auth("0".repeat(64)))).status, 401);
    void a;
  });
});

describe("bills", () => {
  it("divides a bill among the creator and the others, and the shares add up to the total", async () => {
    h = new Harness();
    const { all, bill: b } = await billOf(4, "1000000003");
    assert.equal(b.shares.length, 4);
    assert.equal(b.shares.reduce((a: bigint, s: { amount: string }) => a + BigInt(s.amount), 0n), 1000000003n);
    assert.equal(b.state, "open");
    assert.equal(b.total, "1000000003");
    assert.equal(b.shares[0].address, all[0]!.address, "the person who paid is listed first");
  });

  it("counts the creator's own share as paid, and the others' as unpaid", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(3);
    assert.equal(b.shares.find((s: { address: string }) => s.address === creator.address).state, "paid");
    for (const o of others) assert.equal(b.shares.find((s: { address: string }) => s.address === o.address).state, "unpaid");
  });

  it("can leave the creator out of the shares, or share with only some members", async () => {
    h = new Harness();
    const { creator, others, hiyveId } = await billOf(4);
    const out = await bill(creator, hiyveId, { includeMe: false });
    assert.equal(out.body.shares.length, 3);
    assert.ok(!out.body.shares.some((s: { address: string }) => s.address === creator.address));
    const some = await bill(creator, hiyveId, { owing: [others[0]!.address] });
    assert.equal(some.body.shares.length, 2);
    assert.equal(some.body.shares.reduce((a: bigint, s: { amount: string }) => a + BigInt(s.amount), 0n), 1000000000n);
  });

  it("refuses people who are not in the hiyve, an empty list of people and an amount too small to share", async () => {
    h = new Harness();
    const { creator, hiyveId } = await billOf(3);
    const outsider = await member();
    assert.equal((await bill(creator, hiyveId, { owing: [outsider.address] })).status, 400);
    assert.equal((await bill(creator, hiyveId, { owing: [creator.address] })).status, 400);
    assert.equal((await bill(creator, hiyveId, { total: "2" })).status, 400, "three shares of 2 units");
    const two = await billOf(2);
    assert.equal((await bill(two.creator, two.hiyveId, { includeMe: false, owing: [] as string[] })).status, 400);
  });

  it("is only for members: others get not found, for creating, listing and paying", async () => {
    h = new Harness();
    const { creator, hiyveId, bill: b } = await billOf(3);
    const outsider = await member();
    assert.equal((await bill(outsider, hiyveId)).status, 404);
    assert.equal((await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(outsider.token))).status, 404);
    const p = await h!.prepare({ from: outsider.address, to: creator.address, amount: "100", billId: b.id });
    assert.equal(p.reply.status, 404);
  });

  it("is idempotent for the same bill and refuses the same key for a different one", async () => {
    h = new Harness();
    const { creator, hiyveId } = await billOf(3);
    const key = h!.uniqueKey("bill");
    const first = await bill(creator, hiyveId, { idempotencyKey: key });
    assert.equal((await bill(creator, hiyveId, { idempotencyKey: key })).body.id, first.body.id);
    assert.equal((await bill(creator, hiyveId, { idempotencyKey: key, total: "1000000001" })).status, 409);
  });

  it("lists the hiyve's bills to its members, newest first", async () => {
    h = new Harness();
    const { creator, others, hiyveId } = await billOf(3);
    h!.clock.now += 5_000;
    await bill(creator, hiyveId, { title: "Taxi" });
    const list = (await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(others[0]!.token))).body.bills;
    assert.deepEqual(list.map((x: { title: string }) => x.title), ["Taxi", "Dinner"]);
  });
});

describe("paying a share with a hiy", () => {
  it("marks the share paid once the hiy is on chain, with its transaction, and leaves the bill open until the rest pay", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(3);
    const r = await h!.prepareAndSubmit({ from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id });
    assert.equal(r.submit.status, 200, JSON.stringify(r.submit.body));
    const got = (await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0];
    const mine = got.shares.find((s: { address: string }) => s.address === others[0]!.address);
    assert.equal(mine.state, "paid");
    assert.match(mine.paidTxHash, /^[0-9a-f]{64}$/);
    assert.equal(got.state, "open");
    assert.equal(h!.store.settledEventCount(b.id), 0);
  });

  it("keeps the share unpaid while the hiy is only prepared", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(2);
    const p = await h!.prepare({ from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id });
    assert.equal(p.reply.status, 200, JSON.stringify(p.reply.body));
    assert.equal((await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0].shares[1].state, "unpaid");
  });

  it("rejects any amount but the share", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(3);
    const exact = BigInt(share(b, others[0]!));
    for (const amount of [exact - 1n, exact + 1n, 1n, BigInt(b.total)]) {
      const p = await h!.prepare({ from: others[0]!.address, to: creator.address, amount: amount.toString(), billId: b.id });
      assert.equal(p.reply.status, 403, `amount ${amount}: status ${p.reply.status}`);
    }
  });

  it("rejects paying anyone but the person who paid the bill", async () => {
    h = new Harness();
    const { others, bill: b } = await billOf(3);
    const p = await h!.prepare({ from: others[0]!.address, to: others[1]!.address, amount: share(b, others[0]!), billId: b.id });
    assert.equal(p.reply.status, 403);
  });

  it("does not let the person who paid pay themselves a share", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(3);
    const p = await h!.prepare({ from: creator.address, to: others[0]!.address, amount: share(b, creator), billId: b.id });
    assert.ok(p.reply.status === 403 || p.reply.status === 409, `status ${p.reply.status}`);
  });

  it("refuses a bill that does not exist", async () => {
    h = new Harness();
    const { creator, others } = await billOf(2);
    const p = await h!.prepare({ from: others[0]!.address, to: creator.address, billId: "f".repeat(32) });
    assert.equal(p.reply.status, 404);
  });

  it("does not let a share be paid twice", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(3);
    const args = { from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id };
    assert.equal((await h!.prepareAndSubmit(args)).submit.status, 200);
    assert.equal((await h!.prepare(args)).reply.status, 409);
    const paid = (await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0].shares.filter((s: { state: string }) => s.state === "paid");
    assert.equal(paid.length, 2, "the creator's and the one share");
  });

  it("does not let a second hiy pay a share that one is already paying", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(3);
    const args = { from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id };
    const first = await h!.prepare(args);
    const second = await h!.prepare({ ...args, idempotencyKey: h!.uniqueKey("second") });
    assert.equal(first.reply.status, 200);
    assert.equal(second.reply.status, 200, "preparing is harmless");
    const expiration = h!.chain.ledger + 100;
    const submitted = await h!.post("/v1/hiys/submit", { preparedId: first.preparedId, signedAuthEntryXdr: h!.sign(first.reply.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
    assert.equal(submitted.status, 200);
    const late = await h!.post("/v1/hiys/submit", { preparedId: second.preparedId, signedAuthEntryXdr: h!.sign(second.reply.body.authEntryXdr, expiration), signatureExpirationLedger: expiration });
    assert.equal(late.status, 409);
  });

  it("does not mark a share paid when the hiy failed on chain", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(2);
    h!.chain.sendOutcome = { status: "failed", cause: "insufficient balance" };
    const r = await h!.prepareAndSubmit({ from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id });
    assert.notEqual(r.submit.body?.status, "success");
    assert.equal((await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0].shares[1].state, "unpaid");
  });

  it("settles the bill, once, when the last share is paid", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(4);
    for (const o of others) {
      const r = await h!.prepareAndSubmit({ from: o.address, to: creator.address, amount: share(b, o), billId: b.id });
      assert.equal(r.submit.status, 200, JSON.stringify(r.submit.body));
    }
    const got = (await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0];
    assert.equal(got.state, "settled");
    assert.equal(got.settledAt, Math.floor(h!.clock.now / 1000));
    assert.ok(got.shares.every((s: { state: string }) => s.state === "paid"));
    assert.equal(h!.store.settledEventCount(b.id), 1);
    assert.equal(h!.store.settleBillIfComplete(b.id, 1), false, "asking again settles nothing and fires nothing");
    assert.equal(h!.store.settledEventCount(b.id), 1);
  });

  it("settles exactly once when every share lands at the same moment", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(5);
    const results = await Promise.all(others.map((o) => h!.prepareAndSubmit({ from: o.address, to: creator.address, amount: share(b, o), billId: b.id })));
    for (const r of results) assert.equal(r.submit.status, 200, JSON.stringify(r.submit.body));
    const got = (await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0];
    assert.equal(got.state, "settled");
    assert.equal(h!.store.settledEventCount(b.id), 1);
  });

  it("works for a bill of two: one share, settled by one hiy", async () => {
    h = new Harness();
    const { creator, others, hiyveId, bill: b } = await billOf(2, "5000000");
    assert.equal(share(b, others[0]!), "2500000");
    assert.equal((await h!.prepareAndSubmit({ from: others[0]!.address, to: creator.address, amount: "2500000", billId: b.id })).submit.status, 200);
    assert.equal((await h!.get(`/v1/hiyves/${hiyveId}/bills`, auth(creator.token))).body.bills[0].state, "settled");
  });

  it("refuses to pay into a bill that is settled", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(2);
    const args = { from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id };
    await h!.prepareAndSubmit(args);
    assert.equal((await h!.prepare({ ...args, idempotencyKey: h!.uniqueKey("late") })).reply.status, 409);
  });

  it("will not carry an ask and a bill at once", async () => {
    h = new Harness();
    const { creator, others, bill: b } = await billOf(2);
    const p = await h!.prepare({ from: others[0]!.address, to: creator.address, amount: share(b, others[0]!), billId: b.id, askId: "a".repeat(32) });
    assert.equal(p.reply.status, 400);
  });
});
