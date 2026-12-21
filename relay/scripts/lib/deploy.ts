/** The steps shared by the testnet and the mainnet contract deployments: read a wasm, upload it, create an instance. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Address, Keypair, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { DeployedContract, DeployedWasm } from "../../src/deployments.js";
import { invokeSoroban, type Network } from "../../src/stellar.js";

export const OZ = {
  repository: "https://github.com/OpenZeppelin/stellar-contracts",
  tag: "v0.8.0",
  commit: "ddc327eb92d63709436da3a8455f641c2d5476c5",
} as const;

export interface WasmFile {
  file: string;
  bytes: Buffer;
  hash: string;
}

/** A wasm file from a directory, with the SHA-256 of its bytes. */
export function loadWasmFrom(dir: string, file: string, missingHelp: string): WasmFile {
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`missing ${path}. ${missingHelp}`);
  const bytes = readFileSync(path);
  return { file, bytes, hash: createHash("sha256").update(bytes).digest("hex") };
}

export async function uploadWasm(net: Network, source: Keypair, wasm: WasmFile): Promise<DeployedWasm> {
  const sent = await invokeSoroban(net, source, Operation.uploadContractWasm({ wasm: wasm.bytes }));
  const returned = sent.returnValue ? Buffer.from(scValToNative(sent.returnValue) as Uint8Array).toString("hex") : undefined;
  if (returned !== wasm.hash) throw new Error(`upload of ${wasm.file} returned hash ${returned}, expected local sha256 ${wasm.hash}`);
  console.log(`uploaded ${wasm.file} hash=${wasm.hash} tx=${sent.hash}`);
  return { wasmHash: wasm.hash, wasmFile: wasm.file, wasmBytes: wasm.bytes.length, uploadTx: sent.hash };
}

export async function deployContract(net: Network, source: Keypair, uploaded: DeployedWasm, constructorArgs: xdr.ScVal[], salt: Buffer): Promise<DeployedContract> {
  const sent = await invokeSoroban(net, source, Operation.createCustomContract({ address: new Address(source.publicKey()), wasmHash: Buffer.from(uploaded.wasmHash, "hex"), salt, constructorArgs }));
  if (!sent.returnValue) throw new Error("deploy returned no value");
  const id = Address.fromScVal(sent.returnValue).toString();
  console.log(`deployed ${uploaded.wasmFile} id=${id} tx=${sent.hash}`);
  return { ...uploaded, id, deployTx: sent.hash };
}
