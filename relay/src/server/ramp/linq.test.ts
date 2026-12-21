import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LinqProvider, LINQ_BASE_URL } from "./linq.js";
import { RampError, type VerifiedBank } from "./provider.js";
import { API_KEY, DEPOSIT, INBOX, bank, offrampAnswer, onrampAnswer, onrampStatusAnswer, scripted, statusAnswer, verifyBankAnswer, type Reply } from "./fixtures.js";

function make(replies: Reply[], over: { maxRetries?: number } = {}) {
  const { fetch, calls } = scripted(replies);
  const sleeps: number[] = [];
  const linq = new LinqProvider({ apiKey: API_KEY, fetch, sleep: async (ms) => { sleeps.push(ms); }, ...over });
  return { linq, calls, sleeps };
}

const verified = async (linq: LinqProvider, calls?: unknown): Promise<VerifiedBank> => { void calls; return linq.verifyBank(bank); };
const failure = async (fn: () => Promise<unknown>): Promise<RampError> => {
  try { await fn(); } catch (e) { if (e instanceof RampError) return e; throw e; }
  throw new Error("did not fail");
};

describe("Linq: rates", () => {
  it("reads the display rate without the API key, as text", async () => {
    const { linq, calls } = make([{ json: { rate: 1655.0, currency: "NGN", coin: "USD", appliesTo: ["USDC", "USDT", "USDSUI"] } }]);
    assert.deepEqual(await linq.offrampRate(), { ngnPerUsd: "1655" });
    assert.equal(calls[0]!.url, `${LINQ_BASE_URL}/b2b/rate`);
    assert.equal(calls[0]!.headers["X-API-Key"], undefined, "the rate needs no key, so none is sent");
  });

  it("reads the on-ramp rate, a bare number", async () => {
    const { linq, calls } = make([{ json: 1356.15 }]);
    assert.deepEqual(await linq.onrampRate(), { ngnPerUsd: "1356.15" });
    assert.equal(calls[0]!.url, `${LINQ_BASE_URL}/onramprate`);
  });
});

describe("Linq: verifying a bank, then an off-ramp order", () => {
  it("resolves the account name, and refuses an answer about another account", async () => {
    const { linq, calls } = make([{ json: verifyBankAnswer }, { json: { ...verifyBankAnswer, accountNumber: "0000000000" } }]);
    const ok = await linq.verifyBank(bank);
    assert.equal(ok.accountName, "John Doe");
    assert.deepEqual(calls[0]!.body, { bankCode: "033", accountNumber: "1234567890" });
    assert.equal(calls[0]!.headers["X-API-Key"], API_KEY);
    assert.equal((await failure(() => linq.verifyBank(bank))).failure, "unexpected");
  });

  it("refuses a malformed account number before calling Linq", async () => {
    const { linq, calls } = make([]);
    assert.equal((await failure(() => linq.verifyBank({ bankCode: "033", accountNumber: "123" }))).failure, "invalid");
    assert.equal(calls.length, 0);
  });

  it("creates the order with exactly the documented body, and the deposit details checked", async () => {
    const { linq, calls } = make([{ json: verifyBankAnswer }, { status: 201, json: offrampAnswer() }]);
    const order = await linq.createOfframp({ amountUnits: 10_000_000n, bank: await verified(linq), refundAddress: INBOX, customerRef: "founder", idempotencyKey: "key-1" });
    assert.deepEqual(calls[1]!.body, {
      amountStableCoin: 1, coin: "usdc", chain: "stellar", bankAccount: "1234567890", bankCode: "033", bankName: "United Bank for Africa", accountName: "John Doe",
      currency: "NGN", manualDeposit: true, refundAddress: INBOX, customerRef: "founder", idempotencyKey: "key-1",
    });
    assert.equal(calls[1]!.url, `${LINQ_BASE_URL}/b2b/offramp`);
    assert.equal(order.depositAddress, DEPOSIT);
    assert.equal(order.amountUnits, 10_000_000n);
    assert.equal(order.amountNgn, "1655");
    assert.equal(order.state, "awaiting");
  });

  it("never sends both amountNGN and amountStableCoin", async () => {
    const { linq, calls } = make([{ json: verifyBankAnswer }, { json: offrampAnswer() }]);
    await linq.createOfframp({ amountUnits: 10_000_000n, bank: await verified(linq), refundAddress: INBOX, customerRef: "c", idempotencyKey: "k" });
    const body = calls[1]!.body as Record<string, unknown>;
    assert.equal("amountNGN" in body, false);
  });

  it("an off-ramp needs a verified bank: a plain object does not type-check", async () => {
    const { linq } = make([]);
    // @ts-expect-error a bank that verifyBank did not return is refused by the type
    await linq.createOfframp({ amountUnits: 1n, bank: { bankCode: "033", bankName: "x", accountNumber: "1234567890", accountName: "y" }, refundAddress: INBOX, customerRef: "c", idempotencyKey: "k" }).catch(() => undefined);
  });

  it("the same idempotency key again returns the same order, and a repeat after a 500 sends the identical request", async () => {
    const { linq, calls, sleeps } = make([{ json: verifyBankAnswer }, { status: 500, json: { message: "boom" } }, { json: offrampAnswer() }, { json: offrampAnswer() }]);
    const request = { amountUnits: 10_000_000n, bank: await verified(linq), refundAddress: INBOX, customerRef: "c", idempotencyKey: "key-same" };
    const first = await linq.createOfframp(request);
    const second = await linq.createOfframp(request);
    assert.equal(first.id, second.id);
    assert.deepEqual(calls[1]!.body, calls[2]!.body, "the retry after the 500 is the same request, key included");
    assert.deepEqual(sleeps, [1000]);
  });

  it("refuses to hand back a deposit address Linq made on the wrong chain, in the wrong asset, or as a contract address", async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ chain: "sui" }, /chain other than Stellar/],
      [{ coinType: "USDC:GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" }, /asset other than Circle/],
      [{ coinType: "native" }, /asset other than Circle/],
      [{ walletAddress: "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ" }, /classic Stellar account address/],
      [{ walletAddress: "0xabc" }, /classic Stellar account address/],
      [{ amountStableCoin: 0.5 }, /changed the amount/],
      [{ status: "mystery" }, /not one the reference lists/],
      [{ id: "" }, /order id is missing/],
    ];
    for (const [over, pattern] of cases) {
      const { linq } = make([{ json: verifyBankAnswer }, { json: offrampAnswer(over) }]);
      const e = await failure(async () => linq.createOfframp({ amountUnits: 10_000_000n, bank: await verified(linq), refundAddress: INBOX, customerRef: "c", idempotencyKey: "k" }));
      assert.match(e.message, pattern, JSON.stringify(over));
    }
  });

  it("refuses a bad request before any call: no amount, no key, a refund address that is not a G account", async () => {
    const { linq, calls } = make([{ json: verifyBankAnswer }]);
    const b = await verified(linq);
    const base = { amountUnits: 10_000_000n, bank: b, refundAddress: INBOX, customerRef: "c", idempotencyKey: "k" };
    for (const over of [{ amountUnits: 0n }, { idempotencyKey: " " }, { refundAddress: "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ" }, { refundAddress: "" }]) {
      assert.equal((await failure(() => linq.createOfframp({ ...base, ...over }))).failure, "invalid", Object.keys(over).join());
    }
    assert.equal(calls.length, 1, "only the bank check went out");
  });
});

describe("Linq: off-ramp status", () => {
  it("maps each documented status, keeping Linq's text", async () => {
    const texts: Array<[string, string]> = [
      ["initiated", "awaiting"], ["processing: wallet worker on it..", "processing"], ["processing: in bank queue", "processing"], ["disbursed", "paid_out"],
      ["Settled in treasury", "settled"], ["timeout: no deposit received", "expired"], ["failed", "failed"],
    ];
    for (const [text, state] of texts) {
      const { linq, calls } = make([{ json: statusAnswer(text) }]);
      const status = await linq.offrampStatus("3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456");
      assert.equal(status.state, state, text);
      assert.equal(status.rawStatus, text);
      assert.equal(calls[0]!.url, `${LINQ_BASE_URL}/b2b/status?id=3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456`);
    }
  });

  it("timeout -> expired, and the amounts Linq reports are base units", async () => {
    const { linq } = make([{ json: statusAnswer("timeout: no deposit received", { amountStableCoin: 0 }) }]);
    const s = await linq.offrampStatus("3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456");
    assert.equal(s.state, "expired");
    assert.equal(s.amountUnits, 0n);
  });

  it("an unknown status comes back as null state, for the caller to raise", async () => {
    const { linq } = make([{ json: statusAnswer("reversed") }]);
    assert.equal((await linq.offrampStatus("3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456")).state, null);
  });

  it("refuses an answer about another order", async () => {
    const { linq } = make([{ json: statusAnswer("disbursed", { id: "someone-else" }) }]);
    assert.equal((await failure(() => linq.offrampStatus("3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456"))).failure, "unexpected");
  });
});

describe("Linq: trustline", () => {
  it("reads whether an address holds USDC", async () => {
    const { linq, calls } = make([{ json: { address: INBOX, valid: true, trustsUSDC: true } }, { json: { address: INBOX, valid: true, trustsUSDC: false } }]);
    assert.deepEqual(await linq.trustline(INBOX), { valid: true, trustsUsdc: true });
    assert.deepEqual(await linq.trustline(INBOX), { valid: true, trustsUsdc: false });
    assert.equal(calls[0]!.url, `${LINQ_BASE_URL}/b2b/stellar/trustline?address=${INBOX}`);
  });
  it("a 400 means it is not a Stellar address; a 503 means unknown, which must not reject the address", async () => {
    const { linq } = make([{ status: 400, json: { address: "x", valid: false } }, { status: 503, json: { message: "horizon down" } }, { status: 503, json: { message: "horizon down" } }, { status: 503, json: { message: "down" } }, { status: 503, json: { message: "down" } }]);
    assert.deepEqual(await linq.trustline("x"), { valid: false, trustsUsdc: false });
    assert.deepEqual(await linq.trustline(INBOX), { valid: true, trustsUsdc: null });
  });
});

describe("Linq: customers and KYC", () => {
  it("provisions a customer, safely repeatable", async () => {
    const { linq, calls } = make([{ json: { customerRef: "user_789", verified: false, created: true } }]);
    const c = await linq.provisionCustomer({ customerRef: "user_789", firstName: "Ada", lastName: "Obi", email: "ada@example.com", phone: "08012345678" });
    assert.deepEqual(c, { customerRef: "user_789", verified: false });
    assert.deepEqual(calls[0]!.body, { customerRef: "user_789", firstName: "Ada", lastName: "Obi", email: "ada@example.com", phone: "08012345678" });
  });

  it("submits the NIN once, returns only the status, and never echoes it", async () => {
    const { linq, calls } = make([{ json: { customerRef: "user_789", verified: true, status: "verified" } }]);
    const c = await linq.submitKyc({ customerRef: "user_789", nin: "12345678901" });
    assert.deepEqual(c, { customerRef: "user_789", verified: true });
    assert.deepEqual(calls[0]!.body, { customerRef: "user_789", nin: "12345678901" });
    assert.equal(JSON.stringify(c).includes("12345678901"), false);
  });

  it("KYC is not sent again after a failure it may have reached, but is after a 429", async () => {
    const down = make([{ status: 502, json: {} }]);
    const e = await failure(() => down.linq.submitKyc({ customerRef: "u", nin: "12345678901" }));
    assert.equal(e.failure, "unavailable");
    assert.equal(e.maybeDelivered, true);
    assert.equal(down.calls.length, 1);
    const limited = make([{ status: 429, json: { message: "slow" } }, { json: { customerRef: "u", verified: true, status: "verified" } }]);
    assert.equal((await limited.linq.submitKyc({ customerRef: "u", nin: "12345678901" })).verified, true);
    assert.equal(limited.calls.length, 2);
  });

  it("refuses an answer about another customer", async () => {
    const { linq } = make([{ json: { customerRef: "other", verified: true } }]);
    assert.equal((await failure(() => linq.provisionCustomer({ customerRef: "u", firstName: "A", lastName: "B", email: "a@b.co", phone: "0" }))).failure, "unexpected");
  });
});

describe("Linq: on-ramp", () => {
  const request = { customerRef: "user_789", amountUnits: 10_000_000n, walletAddress: INBOX, rate: "1356.15" };

  it("creates the order for USDC on Stellar, delivered to the inbox, and reads where the person pays", async () => {
    const { linq, calls } = make([{ json: onrampAnswer() }]);
    const order = await linq.createOnramp(request);
    assert.deepEqual(calls[0]!.body, { customerRef: "user_789", amountStableCoin: 1, currency: "NGN", walletAddress: INBOX, rate: 1356.15, coin: { stellar: true } });
    assert.equal(order.accountNumber, "9876543210");
    assert.equal(order.bankName, "Wema Bank");
    assert.equal(order.amountNgn, "1596.08");
    assert.equal(order.fee, "50");
    assert.equal(order.state, "awaiting");
    assert.equal(order.expiresAt, Date.parse("2026-10-01T02:38:40Z") / 1000);
  });

  it("is not sent again after a doubt (no idempotency key is documented), but is after a 429", async () => {
    const timeout = make([new Error("timed out")]);
    const e = await failure(() => timeout.linq.createOnramp(request));
    assert.equal(e.failure, "unavailable");
    assert.equal(e.maybeDelivered, true);
    assert.equal(timeout.calls.length, 1);
    const five = make([{ status: 500, json: {} }]);
    await failure(() => five.linq.createOnramp(request));
    assert.equal(five.calls.length, 1);
    const limited = make([{ status: 429, json: {} }, { json: onrampAnswer() }]);
    assert.equal((await limited.linq.createOnramp(request)).state, "awaiting");
    assert.equal(limited.calls.length, 2);
  });

  it("refuses a delivery address that is not a G account, and an order for another amount", async () => {
    const { linq, calls } = make([{ json: onrampAnswer({ amountStableCoin: 2 }) }]);
    assert.equal((await failure(() => linq.createOnramp({ ...request, walletAddress: "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ" }))).failure, "invalid");
    assert.equal(calls.length, 0);
    assert.match((await failure(() => linq.createOnramp(request))).message, /changed the amount/);
  });

  it("reads the status values, and `completed` is the one success", async () => {
    const texts: Array<[string, string]> = [["awaiting payment", "awaiting"], ["fiat received", "processing"], ["crypto confirmed", "processing"], ["completed", "completed"], ["expired", "expired"], ["failed", "failed"], ["processing: in fiat refund queue", "refunding"], ["fiat refunded", "refunded"]];
    for (const [text, state] of texts) {
      const { linq, calls } = make([{ json: onrampStatusAnswer(text) }]);
      const s = await linq.onrampStatus("user_789", "47ca0421-1111-2222-3333-444455556666");
      assert.equal(s.state, state, text);
      assert.equal(calls[0]!.url, `${LINQ_BASE_URL}/b2b/onramp/status?customerRef=user_789&orderId=47ca0421-1111-2222-3333-444455556666`);
    }
    const { linq } = make([{ json: onrampStatusAnswer("complete") }]);
    assert.equal((await linq.onrampStatus("user_789", "47ca0421-1111-2222-3333-444455556666")).state, null, "'complete' is not 'completed'");
  });
});

describe("Linq: failures and backoff", () => {
  it("backs off on a 429 with growing waits, then succeeds", async () => {
    const { linq, sleeps, calls } = make([{ status: 429, json: { message: "slow down" } }, { status: 429, json: {} }, { status: 429, json: {} }, { json: { rate: 1655 } }]);
    assert.deepEqual(await linq.offrampRate(), { ngnPerUsd: "1655" });
    assert.deepEqual(sleeps, [1000, 2000, 4000]);
    assert.equal(calls.length, 4);
  });

  it("gives up after the retries and says the rate limit is in the way", async () => {
    const { linq, sleeps } = make([{ status: 429, json: {} }, { status: 429, json: {} }, { status: 429, json: {} }, { status: 429, json: {} }]);
    const e = await failure(() => linq.offrampRate());
    assert.equal(e.failure, "rate_limited");
    assert.equal(e.status, 429);
    assert.equal(sleeps.length, 3);
  });

  it("caps the wait", async () => {
    const replies: Reply[] = [...Array.from({ length: 8 }, () => ({ status: 429, json: {} }) as Reply), { json: { rate: 1 } }];
    const { linq, sleeps } = make(replies, { maxRetries: 8 });
    await linq.offrampRate();
    assert.equal(Math.max(...sleeps), 30_000);
  });

  it("maps 401, 403, 404 and 400 to what they mean, without ever putting the key in a message", async () => {
    for (const [status, failureName] of [[401, "unauthorized"], [403, "inactive"], [404, "not_found"], [400, "invalid"]] as const) {
      const { linq } = make([{ status, json: { message: `bad ${API_KEY}` } }]);
      const e = await failure(() => linq.offrampStatus("x"));
      assert.equal(e.failure, failureName);
      assert.equal(e.status, status);
      if (status === 401 || status === 403) assert.equal(e.message.includes(API_KEY), false, "no echo of the key");
    }
  });

  it("an answer that is not JSON, or not an object, is unexpected", async () => {
    const { linq } = make([{ text: "<html>" }, { json: [1, 2] }]);
    assert.equal((await failure(() => linq.offrampStatus("x"))).failure, "unexpected");
    assert.equal((await failure(() => linq.offrampStatus("x"))).failure, "unexpected");
  });

  it("refuses an empty API key", () => {
    assert.throws(() => new LinqProvider({ apiKey: " " }), /LINQ_API_KEY is empty/);
  });

  it("a safe read is tried again after a network failure and gives up after the retries", async () => {
    const e1 = make([new Error("reset"), { json: { rate: 1655 } }]);
    assert.deepEqual(await e1.linq.offrampRate(), { ngnPerUsd: "1655" });
    const e2 = make([new Error("a"), new Error("b"), new Error("c"), new Error("d")]);
    assert.equal((await failure(() => e2.linq.offrampRate())).failure, "unavailable");
  });
});
