/**
 * Creates the three mainnet accounts (deployer, relay source, ramp inbox) in `relay/.env.mainnet` (gitignored,
 * mode 600). Prints PUBLIC addresses and variable NAMES only; secrets are never printed. Refuses to overwrite.
 *
 * Run: cd relay && npx tsx scripts/mainnet-keys.ts
 */
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const path = fileURLToPath(new URL("../.env.mainnet", import.meta.url));
if (existsSync(path)) {
  console.error(`${path} already exists; not overwriting. Delete it yourself if you really want new keys (anything funded there is lost).`);
  process.exit(1);
}
const accounts = [
  ["MAINNET_DEPLOYER_SECRET", "deployer"],
  ["MAINNET_RELAY_SOURCE_SECRET", "relay source"],
  ["MAINNET_INBOX_SECRET", "ramp inbox"],
] as const;
const lines: string[] = [];
for (const [name, label] of accounts) {
  const kp = Keypair.random();
  lines.push(`${name}=${kp.secret()}`);
  console.log(`${label.padEnd(13)} ${kp.publicKey()}   (${name})`);
}
writeFileSync(path, lines.join("\n") + "\n", { mode: 0o600 });
chmodSync(path, 0o600);
console.log(`wrote ${path} (mode 600, gitignored). Back it up somewhere safe: it is the only copy.`);
