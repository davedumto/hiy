/**
 * Live on testnet, through the real relay code (in process, in-memory database, the sender accounts of relay/.env):
 *   1. a hiyve of four wallets; the creator makes a bill of 4 USDC; each of the other three pays a share of 1 USDC
 *      with a hiy that carries the bill id, and the bill settles (once)
 *   2. a wrong amount, a wrong recipient and a second payment of a paid share are refused
 *   3. a hiyve of six wallets: the five members pay their share at the same moment, from five sender accounts,
 *      with no sequence error, and that bill settles too
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET with testnet USDC, and RELAY_SENDER_SECRETS from `npm run setup:senders`).
 * Prints public data only. Run: cd relay && npm run e2e:hiyve
 * Against a hosted relay: HIY_RELAY_URL=https://... npm run e2e:hiyve (the settled-once count is then checked in the unit tests only).
 */
import { randomBytes } from "node:crypto";
import { ONE_USDC } from "../src/usdc.js";
import { runE2E, type E2E, type Wallet } from "./lib/e2e.js";

const key = (p: string): string => `${p}-${randomBytes(8).toString("hex")}`;

await runE2E({}, async (e: E2E) => {
  const { check, log, call, bearer } = e;
  if (!process.env["RELAY_SENDER_SECRETS"]) throw new Error("no RELAY_SENDER_SECRETS: run `npm run setup:senders` first");

  const group = async (n: number, each: bigint): Promise<{ wallets: Wallet[]; tokens: string[] }> => {
    const wallets: Wallet[] = [];
    for (let i = 0; i < n; i += 1) wallets.push(await e.newWallet(i === 0 ? 0n : each));
    const tokens = await Promise.all(wallets.map((w) => e.openSession(w)));
    return { wallets, tokens };
  };
  const pay = async (w: Wallet, to: string, amount: bigint, billId: string): Promise<{ status: number; body: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const prepared = await call("POST", "/v1/hiys/prepare", { from: w.address, to, amount: String(amount), billId, idempotencyKey: key("pay") });
    if (prepared.status !== 200) return prepared;
    return e.signAndSubmit(w, "hiys", prepared.body);
  };
  const bill = async (token: string, hiyveId: string, billId: string): Promise<any> => // eslint-disable-line @typescript-eslint/no-explicit-any
    (await call("GET", `/v1/hiyves/${hiyveId}/bills`, undefined, bearer(token))).body.bills.find((b: { id: string }) => b.id === billId);

  // 1. a bill of four
  const four = await group(4, ONE_USDC);
  const [creator, ...others] = four.wallets as [Wallet, ...Wallet[]];
  log("accounts", { creator: creator.address, members: others.map((w) => w.address) });
  const hiyve = await call("POST", "/v1/hiyves", { name: "Flat 4B", members: others.map((w) => w.address), idempotencyKey: key("hiyve") }, bearer(four.tokens[0]!));
  check(hiyve.status === 200 && hiyve.body.members.length === 4, "1. a hiyve of four is created by one member", hiyve.body);
  const made = await call("POST", `/v1/hiyves/${hiyve.body.id}/bills`, { title: "Dinner", total: String(4n * ONE_USDC), idempotencyKey: key("bill") }, bearer(four.tokens[0]!));
  check(made.status === 200 && made.body.shares.length === 4 && made.body.state === "open", "1. a bill of 4 USDC is shared into four equal shares, the creator's already paid", made.body);

  const wrongAmount = await pay(others[0]!, creator.address, ONE_USDC / 2n, made.body.id);
  check(wrongAmount.status === 403, "2. a payment of the wrong amount is refused", wrongAmount.body);
  const wrongTo = await pay(others[0]!, others[1]!.address, ONE_USDC, made.body.id);
  check(wrongTo.status === 403, "2. a payment to someone other than the creator is refused", wrongTo.body);

  const first = await pay(others[0]!, creator.address, ONE_USDC, made.body.id);
  check(first.status === 200 && first.body.status === "success", "1. the first member pays their share with a hiy", first.body);
  log("first share transaction", first.body?.txHash);
  const again = await pay(others[0]!, creator.address, ONE_USDC, made.body.id);
  check(again.status === 409, "2. paying the same share twice is refused", again.body);
  check((await bill(four.tokens[0]!, hiyve.body.id, made.body.id)).state === "open", "1. the bill stays open while a share is unpaid");

  const rest = await Promise.all(others.slice(1).map((w) => pay(w, creator.address, ONE_USDC, made.body.id)));
  check(rest.every((r) => r.status === 200 && r.body.status === "success"), "1. the other two pay at the same moment", rest.map((r) => r.body));
  log("share transactions", rest.map((r) => r.body?.txHash));
  const settled = await bill(four.tokens[0]!, hiyve.body.id, made.body.id);
  check(settled.state === "settled" && settled.shares.every((s: { state: string }) => s.state === "paid"), "1. the bill is settled and every share is paid", settled);
  check((await e.balance(creator.address)) === 3n * ONE_USDC, "1. the creator holds 3 USDC on testnet (three shares in)");
  if (!process.env["HIY_RELAY_URL"]) check(e.relay.store.settledEventCount(made.body.id) === 1, "1. settled fired exactly once");

  // 3. five at once
  const six = await group(6, ONE_USDC);
  const [host, ...guests] = six.wallets as [Wallet, ...Wallet[]];
  const big = await call("POST", "/v1/hiyves", { members: guests.map((w) => w.address), idempotencyKey: key("hiyve") }, bearer(six.tokens[0]!));
  const bigBill = await call("POST", `/v1/hiyves/${big.body.id}/bills`, { title: "Trip", total: String(6n * ONE_USDC), idempotencyKey: key("bill") }, bearer(six.tokens[0]!));
  check(big.status === 200 && bigBill.status === 200, "3. a hiyve of six with a bill of 6 USDC", [big.body, bigBill.body]);
  const started = Date.now();
  const all = await Promise.all(guests.map((w) => pay(w, host.address, ONE_USDC, bigBill.body.id)));
  log("five payments took ms", Date.now() - started);
  check(all.every((r) => r.status === 200 && r.body.status === "success"), "3. five members pay at the same moment with no sequence error", all.map((r) => r.body));
  log("five share transactions", all.map((r) => r.body?.txHash));
  const done = await bill(six.tokens[0]!, big.body.id, bigBill.body.id);
  check(done.state === "settled", "3. that bill is settled too", done);
  if (!process.env["HIY_RELAY_URL"]) check(e.relay.store.settledEventCount(bigBill.body.id) === 1, "3. settled fired exactly once");
});
