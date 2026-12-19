/**
 * One-time setup of the relay's source account (testnet only).
 *
 * The relay account is the source and fee payer of every transaction (D-002). This script:
 *   1. Creates a keypair and writes `RELAY_SOURCE_SECRET` to the gitignored `relay/.env`
 *      if it is not set yet. The secret is never printed.
 *   2. Funds the account with friendbot if it does not exist on chain.
 *   3. Adds a trustline to Circle's testnet USDC and buys USDC on the testnet DEX until the
 *      account holds at least `MIN_USDC`, so the e2e script can fund smart accounts from it.
 *
 * Safe to run again: it only does the steps that are still needed.
 *
 * Run:  cd relay && npm run setup:relay-account
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import {
  buyUsdcWithXlm,
  circleTestnetUsdc,
  classicUsdcBalance,
  connect,
  describeError,
  ensureTrustline,
  friendbotFund,
  jsonReplacer,
  loadEnv,
} from "../src/stellar.js";
import { ONE_USDC } from "../src/usdc.js";

const ENV_PATH = fileURLToPath(new URL("../.env", import.meta.url));
const MIN_USDC: bigint = 500n * ONE_USDC;
const BUY_USDC: bigint = 1000n * ONE_USDC;
const MAX_XLM_FOR_BUY = "5000.0000000";

/** Make sure `.env` has a RELAY_SOURCE_SECRET. Returns the keypair; never logs the secret. */
function ensureRelaySecret(): { keypair: Keypair; created: boolean } {
  const existing = process.env.RELAY_SOURCE_SECRET;
  if (existing) return { keypair: Keypair.fromSecret(existing), created: false };

  const keypair = Keypair.random();
  const line = `RELAY_SOURCE_SECRET=${keypair.secret()}\n`;
  if (!existsSync(ENV_PATH)) {
    writeFileSync(ENV_PATH, line, { mode: 0o600 });
  } else {
    const current = readFileSync(ENV_PATH, "utf8");
    if (/^RELAY_SOURCE_SECRET=\S/m.test(current)) {
      throw new Error(".env already has RELAY_SOURCE_SECRET but it is not loaded; refusing to overwrite it");
    }
    // Replace an empty `RELAY_SOURCE_SECRET=` placeholder if present, else append.
    if (/^RELAY_SOURCE_SECRET=\s*$/m.test(current)) {
      writeFileSync(ENV_PATH, current.replace(/^RELAY_SOURCE_SECRET=\s*$/m, line.trimEnd()), { mode: 0o600 });
    } else {
      appendFileSync(ENV_PATH, (current.endsWith("\n") ? "" : "\n") + line);
    }
  }
  return { keypair, created: true };
}

async function main(): Promise<void> {
  loadEnv();
  const net = connect();
  const { keypair, created } = ensureRelaySecret();
  console.log(`relay source account: ${keypair.publicKey()} (${created ? "created, secret saved to relay/.env" : "already configured"})`);

  let funded = true;
  try {
    await net.horizon.loadAccount(keypair.publicKey());
  } catch {
    funded = false;
  }
  if (!funded) {
    await friendbotFund(net, keypair.publicKey());
    console.log("funded with friendbot");
  }

  const usdc = circleTestnetUsdc();
  const trustTx = await ensureTrustline(net, keypair, usdc);
  console.log(trustTx ? `added USDC trustline (tx ${trustTx})` : "USDC trustline already present");

  const before = await classicUsdcBalance(net, keypair.publicKey(), usdc);
  if (before < MIN_USDC) {
    const tx = await buyUsdcWithXlm(net, keypair, usdc, BUY_USDC, MAX_XLM_FOR_BUY);
    console.log(`bought USDC on the testnet DEX (tx ${tx})`);
  }
  const after = await classicUsdcBalance(net, keypair.publicKey(), usdc);
  console.log(JSON.stringify({ relay: keypair.publicKey(), usdcIssuer: usdc.getIssuer(), usdcBaseUnits: after }, jsonReplacer));
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  process.exitCode = 1;
});
