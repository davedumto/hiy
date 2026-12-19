/**
 * One-time setup of the relay's sender accounts (testnet only, D-092).
 *
 * Creates `COUNT` keypairs, writes them as `RELAY_SENDER_SECRETS` (comma separated) to the gitignored `relay/.env`
 * if it has none yet, and funds each with friendbot if it does not exist on chain. Secrets are never printed.
 * Safe to run again: it keeps the ones already in `.env` and only funds what is missing.
 *
 * Run:  cd relay && npm run setup:senders
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { connect, describeError, friendbotFund, loadEnv } from "../src/stellar.js";

const ENV_PATH = fileURLToPath(new URL("../.env", import.meta.url));
const COUNT = 5;

async function main(): Promise<void> {
  loadEnv();
  let secrets = (process.env["RELAY_SENDER_SECRETS"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (secrets.length === 0) {
    secrets = Array.from({ length: COUNT }, () => Keypair.random().secret());
    const line = `RELAY_SENDER_SECRETS=${secrets.join(",")}\n`;
    if (!existsSync(ENV_PATH)) writeFileSync(ENV_PATH, line, { mode: 0o600 });
    else {
      const current = readFileSync(ENV_PATH, "utf8");
      appendFileSync(ENV_PATH, (current.endsWith("\n") ? "" : "\n") + line);
    }
    console.log(`wrote ${secrets.length} sender secrets to relay/.env (not printed)`);
  }
  const net = connect();
  for (const [i, secret] of secrets.entries()) {
    const pub = Keypair.fromSecret(secret).publicKey();
    try {
      await net.horizon.loadAccount(pub);
      console.log(`sender ${i + 1}: ${pub} already funded`);
    } catch {
      await friendbotFund(net, pub);
      console.log(`sender ${i + 1}: ${pub} funded`);
    }
  }
}

main().catch((e) => {
  console.error(describeError(e));
  process.exit(1);
});
