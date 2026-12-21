/**
 * Deploys the account factory and WebAuthn verifier to Stellar MAINNET (D-122, N1) and records
 * `contracts/deployments/mainnet.json`. The claim escrow is NOT deployed (D-123, N7).
 *
 * Safe by default: with no flag it is a dry run that sends nothing. Spending real XLM needs
 * `--confirm-mainnet`, which is only to be used after the founder has funded the deployer and said go.
 *
 * It deploys exactly the wasm already on testnet: each file's SHA-256 must equal the hash in testnet.json.
 *
 * Run (dry): cd relay && npx tsx scripts/deploy-contracts-mainnet.ts
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { MAINNET_DEPLOYMENTS_PATH, RECORDED_WASM_DIR, readDeployments, type Deployments } from "../src/deployments.js";
import { connectMainnet, describeError } from "../src/stellar.js";
import { OZ, deployContract, loadWasmFrom, uploadWasm, type WasmFile } from "./lib/deploy.js";

const STROOPS = 10_000_000n;
/** Deployer needs about this much (budget:mainnet, with margin). Below it the run refuses. */
export const DEPLOYER_MIN_XLM = 96n;

/** The recorded testnet deployment decides which wasm hashes are allowed. */
export function expectedHashes(testnet: Deployments): { account: string; verifier: string; factory: string } {
  return { account: testnet.contracts.smartAccount.wasmHash, verifier: testnet.contracts.webauthnVerifier.wasmHash, factory: testnet.contracts.accountFactory.wasmHash };
}

/** Throws unless the wasm files are byte-identical to what runs on testnet. */
export function assertSameWasm(files: { account: WasmFile; verifier: WasmFile; factory: WasmFile }, expected: ReturnType<typeof expectedHashes>): void {
  for (const k of ["account", "verifier", "factory"] as const) {
    if (files[k].hash !== expected[k]) throw new Error(`${k} wasm ${files[k].hash} differs from the testnet hash ${expected[k]}; refusing`);
  }
}

async function xlmBalance(horizon: { loadAccount(id: string): Promise<{ balances: { asset_type: string; balance: string }[] }> }, id: string): Promise<bigint | undefined> {
  try {
    const a = await horizon.loadAccount(id);
    const native = a.balances.find((b) => b.asset_type === "native")!.balance;
    const [whole, frac = ""] = native.split(".");
    return BigInt(whole!) * STROOPS + BigInt(frac.padEnd(7, "0").slice(0, 7));
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return undefined;
    throw e;
  }
}

async function main(): Promise<void> {
  const confirm = process.argv.includes("--confirm-mainnet");
  const envPath = new URL("../.env.mainnet", import.meta.url);
  if (!existsSync(envPath)) throw new Error("relay/.env.mainnet is missing; run scripts/mainnet-keys.ts first");
  process.loadEnvFile(envPath);
  const secret = process.env.MAINNET_DEPLOYER_SECRET;
  if (!secret) throw new Error("MAINNET_DEPLOYER_SECRET is not set in relay/.env.mainnet");
  const deployer = Keypair.fromSecret(secret);
  const net = connectMainnet();
  if (net.passphrase !== Networks.PUBLIC) throw new Error("not the public network");
  if ((await net.rpc.getNetwork()).passphrase !== Networks.PUBLIC) throw new Error(`${net.rpcUrl} is not Stellar mainnet`);

  const expected = expectedHashes(readDeployments());
  const help = "The recorded copies live in contracts/deployments/wasm/ (named by hash).";
  const files = {
    account: loadWasmFrom(RECORDED_WASM_DIR, `${expected.account}.wasm`, help),
    verifier: loadWasmFrom(RECORDED_WASM_DIR, `${expected.verifier}.wasm`, help),
    factory: loadWasmFrom(RECORDED_WASM_DIR, `${expected.factory}.wasm`, help),
  };
  assertSameWasm(files, expected);

  const balance = await xlmBalance(net.horizon, deployer.publicKey());
  console.log("MAINNET contract deployment");
  console.log(`  deployer        ${deployer.publicKey()}`);
  console.log(`  deployer XLM    ${balance === undefined ? "account does not exist yet (not funded)" : `${balance / STROOPS}.${(balance % STROOPS).toString().padStart(7, "0")}`}`);
  console.log(`  needs at least  ${DEPLOYER_MIN_XLM} XLM`);
  console.log(`  smart account   upload only   ${expected.account}`);
  console.log(`  verifier        upload+create ${expected.verifier}`);
  console.log(`  factory         upload+create ${expected.factory}`);
  console.log("  claim escrow    NOT deployed on mainnet (D-123)");
  console.log(`  writes          ${MAINNET_DEPLOYMENTS_PATH}`);
  if (!confirm) {
    console.log("DRY RUN: nothing was sent. Re-run with --confirm-mainnet once the deployer is funded and you have said go.");
    return;
  }
  if (existsSync(MAINNET_DEPLOYMENTS_PATH)) throw new Error("contracts/deployments/mainnet.json already exists; refusing to deploy twice");
  if (balance === undefined || balance < DEPLOYER_MIN_XLM * STROOPS) throw new Error(`the deployer holds less than ${DEPLOYER_MIN_XLM} XLM; fund it first`);

  const account = await uploadWasm(net, deployer, files.account);
  const verifier = await deployContract(net, deployer, await uploadWasm(net, deployer, files.verifier), [], randomBytes(32));
  const factory = await deployContract(net, deployer, await uploadWasm(net, deployer, files.factory), [xdr.ScVal.scvBytes(Buffer.from(account.wasmHash, "hex"))], randomBytes(32));
  const record: Deployments = {
    network: "mainnet",
    networkPassphrase: net.passphrase,
    deployedAt: new Date().toISOString(),
    deployer: deployer.publicKey(),
    openzeppelin: OZ,
    contracts: { webauthnVerifier: verifier, accountFactory: { ...factory, constructorArgs: { account_wasm_hash: account.wasmHash } }, smartAccount: account },
  };
  mkdirSync(dirname(MAINNET_DEPLOYMENTS_PATH), { recursive: true });
  writeFileSync(MAINNET_DEPLOYMENTS_PATH, JSON.stringify(record, null, 2) + "\n");
  console.log(`wrote ${MAINNET_DEPLOYMENTS_PATH}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error(`[FATAL] ${describeError(e)}`);
    process.exitCode = 1;
  });
}
