/**
 * Live on testnet, through the real relay code (in process, in-memory database): an ask, paid.
 *   1. A (funded) and B (empty) each open a session with one signature from their own passkey
 *   2. B asks A for 3 test USDC; both see it open; a wrong amount and a wrong recipient are refused
 *   3. A pays it: one USDC transfer carrying the ask's id, signed with A's passkey; the ask turns paid with the transaction
 *   4. it cannot be paid twice; a revoked session is refused
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET) and a relay account that holds testnet USDC. Prints public data only.
 * Run: cd relay && npm run e2e:asks
 */
import { randomBytes } from "node:crypto";
import { ONE_USDC } from "../src/usdc.js";
import { runE2E, type Wallet, type E2E } from "./lib/e2e.js";

const ASK_AMOUNT = 3n * ONE_USDC;

await runE2E({}, async (e: E2E) => {
  const { check, log, call, bearer } = e;
  const prepareHiy = (from: Wallet, to: string, amount: bigint, askId: string) =>
    call("POST", "/v1/hiys/prepare", { from: from.address, to, amount: amount.toString(), askId, reason: "paying your ask", idempotencyKey: `d-${randomBytes(8).toString("hex")}` });

  const a = await e.newWallet(5n * ONE_USDC);
  const b = await e.newWallet(0n);
  log("accounts", { payerA: a.address, askerB: b.address });
  const tokenA = await e.openSession(a);
  const tokenB = await e.openSession(b);
  check(tokenA.length === 64 && tokenB.length === 64, "1. both wallets opened a session with one passkey signature each");
  check((await call("GET", "/v1/asks")).status === 401, "1. without a session the asks are closed");

  const made = await call("POST", "/v1/asks", { to: a.address, amount: ASK_AMOUNT.toString(), reason: "dinner", idempotencyKey: `ask-${randomBytes(6).toString("hex")}` }, bearer(tokenB));
  check(made.status === 200 && made.body.state === "open", "2. B asks A for 3 test USDC", made.body);
  const askId = made.body.id as string;
  log("ask", askId);
  check((await call("GET", "/v1/asks", undefined, bearer(tokenA))).body.asks[0]?.id === askId, "2. A sees the ask");
  check((await prepareHiy(a, b.address, ONE_USDC, askId)).status >= 400, "2. a hiy of another amount is refused for this ask");
  const elsewhere = await e.newWallet(0n);
  check((await prepareHiy(a, elsewhere.address, ASK_AMOUNT, askId)).status >= 400, "2. a hiy to anyone but B is refused for this ask");

  const prepared = await prepareHiy(a, b.address, ASK_AMOUNT, askId);
  if (prepared.status !== 200) throw new Error(`prepare failed: ${JSON.stringify(prepared.body)}`);
  const sent = await e.signAndSubmit(a, "hiys", prepared.body);
  check(sent.status === 200 && sent.body.status === "success", "3. A pays the ask with one transfer signed with A's passkey", sent.body);
  log("ask payment transaction", sent.body?.txHash);
  const after = await call("GET", "/v1/asks", undefined, bearer(tokenB));
  check(after.body.asks[0]?.state === "paid" && after.body.asks[0]?.paidTxHash === sent.body?.txHash, "3. the ask turned paid, with that transaction", after.body);
  check((await e.balance(b.address)) === ASK_AMOUNT, "3. B holds 3 USDC on testnet");

  check((await prepareHiy(a, b.address, ASK_AMOUNT, askId)).status === 409, "4. a paid ask cannot be paid twice");
  check((await call("DELETE", "/v1/session", undefined, bearer(tokenB))).status === 200, "4. B signs out");
  check((await call("GET", "/v1/asks", undefined, bearer(tokenB))).status === 401, "4. the old token is refused");
});
