/**
 * Sends testnet USDC from the relay account to a wallet address, so a new Hiy wallet has money to send.
 * Testnet only. Usage:  npm run fund:wallet -- <C... or G... address> <amount in USDC, e.g. 25>
 *
 * Reads the relay account's secret from the gitignored relay/.env and never prints it. A `C...` address can
 * receive before it is deployed (spike A), so a wallet can be funded right after onboarding.
 */
import { Address } from "@stellar/stellar-sdk";
import { circleTestnetUsdc, connect, invokeSoroban, loadEnv, relayKeypair, sacBalance } from "../src/stellar.js";
import { callOperation, i128ScVal } from "../src/server/transfer.js";
import { parseUnits } from "../src/usdc.js";

async function main(): Promise<void> {
  const [to, amountText] = process.argv.slice(2);
  if (!to || !amountText) throw new Error("usage: npm run fund:wallet -- <address> <amount in USDC>");
  loadEnv();
  const net = connect();
  if (net.passphrase !== "Test SDF Network ; September 2015") throw new Error("testnet only");
  const relay = relayKeypair();
  const sac = circleTestnetUsdc().contractId(net.passphrase);
  const amount = parseUnits(amountText);
  if (amount <= 0n) throw new Error("amount must be positive");
  const destination = new Address(to);
  const tx = await invokeSoroban(net, relay, callOperation(sac, "transfer", [new Address(relay.publicKey()).toScVal(), destination.toScVal(), i128ScVal(amount)]));
  const balance = await sacBalance(net, sac, destination, relay);
  console.log(JSON.stringify({ funded: to, amountBaseUnits: amount.toString(), txHash: tx.hash, balanceBaseUnits: balance.toString() }));
}

await main();
