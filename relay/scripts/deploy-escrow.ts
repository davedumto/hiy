/**
 * Uploads and deploys the Hiy escrow (D-041) to testnet and records it in `contracts/deployments/testnet.json`.
 *
 * The escrow's constructor takes the canonical testnet USDC contract and the attester's ed25519 public key
 * (D-039). The attester key is created here if `RELAY_ATTESTER_SECRET` is not in `relay/.env`, and written there with
 * mode 0600. The secret is never printed; only the public key is.
 *
 * Build the wasm first: cd contracts && cargo build -p hiy-escrow --target wasm32v1-none --release
 * Run:  cd relay && npm run deploy:escrow
 * Redo: npm run deploy:escrow -- --force   (a new contract; the attester stays unless you remove it from .env)
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, Keypair, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import { DEPLOYMENTS_PATH, WASM_DIR, readDeployments, type Deployments } from "../src/deployments.js";
import { circleTestnetUsdc, connect, contractInstanceExists, describeError, invokeSoroban, loadEnv, relayKeypair } from "../src/stellar.js";

const ENV_PATH = fileURLToPath(new URL("../.env", import.meta.url));
const WASM_FILE = "hiy_escrow.wasm";

/** The attester key from `.env`, creating and saving one when there is none. Returns the key; prints nothing secret. */
function attesterKeypair(): { key: Keypair; created: boolean } {
  const existing = process.env["RELAY_ATTESTER_SECRET"];
  if (existing) return { key: Keypair.fromSecret(existing), created: false };
  const key = Keypair.random();
  const line = `RELAY_ATTESTER_SECRET=${key.secret()}\n`;
  const text = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
  if (text.length > 0 && !text.endsWith("\n")) appendFileSync(ENV_PATH, "\n");
  appendFileSync(ENV_PATH, line, { mode: 0o600 });
  chmodSync(ENV_PATH, 0o600);
  process.env["RELAY_ATTESTER_SECRET"] = key.secret();
  return { key, created: true };
}

async function main(): Promise<void> {
  loadEnv();
  const net = connect();
  const relay = relayKeypair();
  const force = process.argv.includes("--force");

  const wasmPath = join(WASM_DIR, WASM_FILE);
  if (!existsSync(wasmPath)) throw new Error(`missing ${wasmPath}. Build first: cd contracts && cargo build -p hiy-escrow --target wasm32v1-none --release`);
  const bytes = readFileSync(wasmPath);
  const hash = createHash("sha256").update(bytes).digest("hex");

  const deployments: Deployments = readDeployments();
  const { key: attester, created } = attesterKeypair();
  const attesterHex = Buffer.from(attester.rawPublicKey()).toString("hex");
  const usdc = circleTestnetUsdc().contractId(net.passphrase);
  console.log(`attester public key: ${attester.publicKey()}${created ? " (new; secret saved to relay/.env)" : " (from relay/.env)"}`);

  const recorded = deployments.contracts.escrow;
  if (!force && recorded && recorded.wasmHash === hash && recorded.constructorArgs.attester === attesterHex && recorded.constructorArgs.usdc === usdc) {
    if (await contractInstanceExists(net, Address.fromString(recorded.id))) {
      console.log(`escrow is intact at ${recorded.id}; nothing to do. Use --force to deploy a new one.`);
      return;
    }
  }

  const uploaded = await invokeSoroban(net, relay, Operation.uploadContractWasm({ wasm: bytes }));
  const returned = uploaded.returnValue ? Buffer.from(scValToNative(uploaded.returnValue) as Uint8Array).toString("hex") : undefined;
  if (returned !== hash) throw new Error(`upload returned hash ${returned}, expected local sha256 ${hash}`);
  console.log(`uploaded ${WASM_FILE} hash=${hash} tx=${uploaded.hash}`);

  const deployed = await invokeSoroban(
    net,
    relay,
    Operation.createCustomContract({
      address: new Address(relay.publicKey()),
      wasmHash: Buffer.from(hash, "hex"),
      salt: randomBytes(32),
      constructorArgs: [Address.fromString(usdc).toScVal(), xdr.ScVal.scvBytes(Buffer.from(attester.rawPublicKey()))],
    }),
  );
  if (!deployed.returnValue) throw new Error("deploy returned no value");
  const id = Address.fromScVal(deployed.returnValue).toString();
  console.log(`deployed ${WASM_FILE} id=${id} tx=${deployed.hash}`);

  deployments.contracts.escrow = {
    wasmHash: hash, wasmFile: WASM_FILE, wasmBytes: bytes.length, uploadTx: uploaded.hash, id, deployTx: deployed.hash,
    constructorArgs: { usdc, attester: attesterHex },
  };
  writeFileSync(DEPLOYMENTS_PATH, JSON.stringify(deployments, null, 2) + "\n");
  console.log(`wrote ${DEPLOYMENTS_PATH}`);
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  process.exitCode = 1;
});
