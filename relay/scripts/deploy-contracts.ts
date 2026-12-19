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
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Address, Keypair, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  DEPLOYMENTS_PATH,
  WASM_DIR,
  readDeployments,
  type DeployedContract,
  type DeployedWasm,
  type Deployments,
} from "../src/deployments.js";
import {
  connect,
  contractInstanceExists,
  describeError,
  invokeSoroban,
  loadEnv,
  relayKeypair,
  type Network,
} from "../src/stellar.js";

const OZ = {
  repository: "https://github.com/OpenZeppelin/stellar-contracts",
  tag: "v0.8.0",
  commit: "ddc327eb92d63709436da3a8455f641c2d5476c5",
} as const;

interface WasmFile {
  file: string;
  bytes: Buffer;
  hash: string;
}

function loadWasm(file: string): WasmFile {
  const path = join(WASM_DIR, file);
  if (!existsSync(path)) throw new Error(`missing ${path}. Build first: cd contracts && stellar contract build`);
  const bytes = readFileSync(path);
  return { file, bytes, hash: createHash("sha256").update(bytes).digest("hex") };
}

async function uploadWasm(net: Network, relay: Keypair, wasm: WasmFile): Promise<DeployedWasm> {
  const sent = await invokeSoroban(net, relay, Operation.uploadContractWasm({ wasm: wasm.bytes }));
  const returned = sent.returnValue ? Buffer.from(scValToNative(sent.returnValue) as Uint8Array).toString("hex") : undefined;
  if (returned !== wasm.hash) {
    throw new Error(`upload of ${wasm.file} returned hash ${returned}, expected local sha256 ${wasm.hash}`);
  }
  console.log(`uploaded ${wasm.file} hash=${wasm.hash} tx=${sent.hash}`);
  return { wasmHash: wasm.hash, wasmFile: wasm.file, wasmBytes: wasm.bytes.length, uploadTx: sent.hash };
}

async function deployContract(
  net: Network,
  relay: Keypair,
  uploaded: DeployedWasm,
  constructorArgs: xdr.ScVal[],
): Promise<DeployedContract> {
  const sent = await invokeSoroban(
    net,
    relay,
    Operation.createCustomContract({
      address: new Address(relay.publicKey()),
      wasmHash: Buffer.from(uploaded.wasmHash, "hex"),
      salt: randomBytes(32),
      constructorArgs,
    }),
  );
  if (!sent.returnValue) throw new Error("deploy returned no value");
  const id = Address.fromScVal(sent.returnValue).toString();
  console.log(`deployed ${uploaded.wasmFile} id=${id} tx=${sent.hash}`);
  return { ...uploaded, id, deployTx: sent.hash };
}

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
  const account = await uploadWasm(net, relay, wasm.account);
  const verifier = await deployContract(net, relay, await uploadWasm(net, relay, wasm.verifier), []);
  const factory = await deployContract(net, relay, await uploadWasm(net, relay, wasm.factory), [
    xdr.ScVal.scvBytes(Buffer.from(account.wasmHash, "hex")),
  ]);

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
