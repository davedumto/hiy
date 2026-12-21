/**
 * The record of what is deployed on testnet: `contracts/deployments/testnet.json`.
 * Written by `scripts/deploy-contracts.ts`, read by the e2e script. It holds public data only.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEPLOYMENTS_PATH = fileURLToPath(new URL("../../contracts/deployments/testnet.json", import.meta.url));
export const MAINNET_DEPLOYMENTS_PATH = fileURLToPath(new URL("../../contracts/deployments/mainnet.json", import.meta.url));
/** The content-addressed wasm copies that were deployed, named by hash (what mainnet is deployed from). */
export const RECORDED_WASM_DIR = fileURLToPath(new URL("../../contracts/deployments/wasm/", import.meta.url));
export const WASM_DIR = fileURLToPath(new URL("../../contracts/target/wasm32v1-none/release/", import.meta.url));

export interface DeployedWasm {
  /** SHA-256 of the wasm file, as 64 lowercase hex characters. */
  wasmHash: string;
  wasmFile: string;
  wasmBytes: number;
  uploadTx: string;
}

export interface DeployedContract extends DeployedWasm {
  /** `C...` contract address. */
  id: string;
  deployTx: string;
}

export interface Deployments {
  network: "testnet" | "mainnet";
  networkPassphrase: string;
  deployedAt: string;
  /** Public key of the relay account that uploaded and deployed everything. */
  deployer: string;
  openzeppelin: { repository: string; tag: string; commit: string };
  contracts: {
    webauthnVerifier: DeployedContract;
    accountFactory: DeployedContract & { constructorArgs: { account_wasm_hash: string } };
    /** The account wasm is uploaded once; each user's account is deployed from it by the factory. */
    smartAccount: DeployedWasm;
    /** The claimable escrow (D-041). Absent until deployed. */
    escrow?: DeployedContract & { constructorArgs: { usdc: string; attester: string } };
  };
}

const HEX64 = /^[0-9a-f]{64}$/;
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;

/** Reads and validates the deployments file. Throws a specific message for anything malformed. */
export function readDeployments(path: string = DEPLOYMENTS_PATH, network: Deployments["network"] = "testnet"): Deployments {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`cannot read ${path}: ${(e as Error).message}. Run \`npm run deploy:contracts\`.`);
  }
  return validateDeployments(parsed, network);
}

export function validateDeployments(value: unknown, network: Deployments["network"] = "testnet"): Deployments {
  const d = value as Partial<Deployments> | null;
  if (!d || typeof d !== "object" || d.network !== network) throw new Error(`deployments: network must be ${network}`);
  if (network === "mainnet" && d.contracts?.escrow !== undefined) throw new Error("deployments: mainnet has no claim escrow (D-123)");
  const c = d.contracts;
  if (!c) throw new Error("deployments: missing contracts");
  for (const [name, contract] of [
    ["webauthnVerifier", c.webauthnVerifier],
    ["accountFactory", c.accountFactory],
  ] as const) {
    if (!contract || !CONTRACT_ID.test(contract.id)) throw new Error(`deployments: ${name}.id is not a C address`);
  }
  for (const [name, wasm] of [
    ["webauthnVerifier", c.webauthnVerifier],
    ["accountFactory", c.accountFactory],
    ["smartAccount", c.smartAccount],
  ] as const) {
    if (!wasm || !HEX64.test(wasm.wasmHash)) throw new Error(`deployments: ${name}.wasmHash is not 64 hex characters`);
  }
  if (c.accountFactory?.constructorArgs?.account_wasm_hash !== c.smartAccount?.wasmHash) {
    throw new Error("deployments: factory constructor account_wasm_hash does not match smartAccount.wasmHash");
  }
  if (c.escrow !== undefined) {
    const e = c.escrow;
    if (!CONTRACT_ID.test(e.id ?? "")) throw new Error("deployments: escrow.id is not a C address");
    if (!HEX64.test(e.wasmHash ?? "")) throw new Error("deployments: escrow.wasmHash is not 64 hex characters");
    if (!CONTRACT_ID.test(e.constructorArgs?.usdc ?? "")) throw new Error("deployments: escrow.constructorArgs.usdc is not a C address");
    if (!HEX64.test(e.constructorArgs?.attester ?? "")) throw new Error("deployments: escrow.constructorArgs.attester is not 32 bytes of hex");
  }
  return d as Deployments;
}
