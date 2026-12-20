/**
 * What the chain and a relay say about one wallet: `npm run wallet:status -- C... [relay url]`.
 * Prints the USDC balance read from the chain (the app reads the same number) and the tag the relay has for the wallet.
 * Reads only. Needs relay/.env for a funded account to run the balance simulation from; no key is printed.
 */
import { Address } from "@stellar/stellar-sdk";
import { circleTestnetUsdc, connect, loadEnv, relayKeypair, sacBalance } from "../src/stellar.js";

loadEnv();
const [address, url = process.env["HIY_RELAY_URL"]] = process.argv.slice(2);
if (!address || !/^C[A-Z2-7]{55}$/.test(address)) throw new Error("usage: npm run wallet:status -- C... [relay url]");
const net = connect();
const base = await sacBalance(net, circleTestnetUsdc().contractId(net.passphrase), Address.fromString(address), relayKeypair());
const whole = base / 10_000_000n;
const frac = (base % 10_000_000n).toString().padStart(7, "0");
console.log(`balance  ${whole}.${frac} USDC (${base} base units)`);
if (url) {
  const r = await fetch(`${url}/v1/tags?address=${address}`);
  const body = (await r.json()) as { tag?: string | null };
  console.log(`relay    ${url}`);
  console.log(`tag      ${r.status === 200 ? (body.tag ?? "none") : `HTTP ${r.status}`}`);
}
