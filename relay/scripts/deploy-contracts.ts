/**
 * Uploads and deploys the OZ smart-account contracts to testnet and records the result in
 * `contracts/deployments/testnet.json`.
 *
 *   1. uploads the smart-account wasm (each user's account is deployed from it by the factory)
 *   2. deploys the WebAuthn verifier (no constructor)
 *   3. deploys the account factory, pinning the smart-account wasm hash in its constructor
 *
 * The relay account is the transaction source and the deployer. Build the wasm first:
 *   cd contracts && stellar contract build
 *
 * Run:    cd relay && npm run deploy:contracts
 * Redo:   npm run deploy:contracts -- --force   (otherwise an intact deployment is left alone)
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Address, xdr } from "@stellar/stellar-sdk";
import { DEPLOYMENTS_PATH, WASM_DIR, readDeployments, type Deployments } from "../src/deployments.js";
import { connect, contractInstanceExists, describeError, loadEnv, relayKeypair, type Network } from "../src/stellar.js";
import { OZ, deployContract as deploy, loadWasmFrom, uploadWasm as upload, type WasmFile } from "./lib/deploy.js";

const loadWasm = (file: string): WasmFile => loadWasmFrom(WASM_DIR, file, "Build first: cd contracts && stellar contract build");

/** True if the recorded deployment still matches the local wasm and both contracts are live. */
async function deploymentIsIntact(net: Network, wasm: Record<string, WasmFile>): Promise<boolean> {
  let recorded: Deployments;
  try {
    recorded = readDeployments();
  } catch {
    return false;
  }
  const c = recorded.contracts;
  const hashesMatch =
    c.smartAccount.wasmHash === wasm.account!.hash &&
    c.webauthnVerifier.wasmHash === wasm.verifier!.hash &&
    c.accountFactory.wasmHash === wasm.factory!.hash;
  if (!hashesMatch) return false;
  const live = await Promise.all([
    contractInstanceExists(net, Address.fromString(c.webauthnVerifier.id)),
    contractInstanceExists(net, Address.fromString(c.accountFactory.id)),
  ]);
  return live.every(Boolean);
}

async function main(): Promise<void> {
  loadEnv();
  const net = connect();
  const relay = relayKeypair();
  const force = process.argv.includes("--force");

  const wasm = {
    account: loadWasm("hiy_smart_account.wasm"),
    verifier: loadWasm("hiy_webauthn_verifier.wasm"),
    factory: loadWasm("hiy_account_factory.wasm"),
  };

  if (!force && (await deploymentIsIntact(net, wasm))) {
    console.log(`deployment is intact; nothing to do (${DEPLOYMENTS_PATH}). Use --force to redeploy.`);
    return;
  }

  console.log(`deployer (relay): ${relay.publicKey()}`);
  const account = await upload(net, relay, wasm.account);
  const verifier = await deploy(net, relay, await upload(net, relay, wasm.verifier), [], randomBytes(32));
  const factory = await deploy(net, relay, await upload(net, relay, wasm.factory), [xdr.ScVal.scvBytes(Buffer.from(account.wasmHash, "hex"))], randomBytes(32));

  // A forced redeploy of the account contracts leaves a deployed escrow alone (it is independent of them).
  let escrow: Deployments["contracts"]["escrow"];
  try {
    escrow = readDeployments().contracts.escrow;
  } catch {
    escrow = undefined;
  }
  const deployments: Deployments = {
    network: "testnet",
    networkPassphrase: net.passphrase,
    deployedAt: new Date().toISOString(),
    deployer: relay.publicKey(),
    openzeppelin: OZ,
    contracts: {
      webauthnVerifier: verifier,
      accountFactory: { ...factory, constructorArgs: { account_wasm_hash: account.wasmHash } },
      smartAccount: account,
      ...(escrow ? { escrow } : {}),
    },
  };
  mkdirSync(dirname(DEPLOYMENTS_PATH), { recursive: true });
  writeFileSync(DEPLOYMENTS_PATH, JSON.stringify(deployments, null, 2) + "\n");
  console.log(`wrote ${DEPLOYMENTS_PATH}`);
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  process.exitCode = 1;
});
