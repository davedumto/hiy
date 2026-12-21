/**
 * What deploying to Stellar mainnet costs, worked out without spending anything (D-123, Part C).
 *
 * READ ONLY. It builds transactions with a well-known mainnet account as their source and asks the public RPC to SIMULATE them
 * (a simulation sends nothing and signs nothing; no key is read). It also reads what the same deployment cost on testnet from
 * Horizon, for the steps that cannot be simulated before the contracts exist (creating an instance from an upload that is not
 * there yet). The result is a table in XLM, with a margin, and the amounts are per item so the founder can fund each account.
 *
 *   MAINNET_RPC_URL   the RPC to ask (default: https://mainnet.sorobanrpc.com)
 *   npm run budget:mainnet
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Account, Address, Asset, BASE_FEE, Networks, Operation, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { WASM_DIR, readDeployments } from "../src/deployments.js";
import { MAINNET_USDC_ISSUER } from "../src/stellar.js";

const RPC = process.env["MAINNET_RPC_URL"] ?? "https://mainnet.sorobanrpc.com";
const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
const STROOPS = 10_000_000n;
const xlm = (stroops: bigint): string => `${stroops / STROOPS}.${(stroops % STROOPS).toString().padStart(7, "0")}`;
/** A margin on every measured fee: the network's fees move between a simulation and the real send. */
const margin = (stroops: bigint): bigint => (stroops * 125n + 99n) / 100n;

const server = new rpc.Server(RPC, { allowHttp: false });
if ((await server.getNetwork()).passphrase !== Networks.PUBLIC) throw new Error(`${RPC} is not Stellar mainnet`);

// A source that exists on mainnet, only so a transaction can be built and simulated. Nothing is signed or sent.
const source = await server.getAccount(MAINNET_USDC_ISSUER);
const simulate = async (label: string, operation: ReturnType<typeof Operation.uploadContractWasm>): Promise<{ label: string; fee: bigint }> => {
  const tx = new TransactionBuilder(new Account(source.accountId(), source.sequenceNumber()), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC }).addOperation(operation).setTimeout(60).build();
  const result = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(result)) throw new Error(`simulation of ${label} failed: ${result.error.slice(0, 200)}`);
  return { label, fee: BigInt(result.minResourceFee) + BigInt(BASE_FEE) };
};

const dep = readDeployments();
const wasms: Array<[string, string]> = [
  ["upload the smart-account contract (every wallet is made from it)", dep.contracts.smartAccount.wasmFile],
  ["upload the WebAuthn verifier", dep.contracts.webauthnVerifier.wasmFile],
  ["upload the account factory", dep.contracts.accountFactory.wasmFile],
];
const uploads = [];
for (const [label, file] of wasms) {
  const bytes = readFileSync(join(WASM_DIR, file));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const recorded = Object.values(dep.contracts).find((c) => c.wasmFile === file)!.wasmHash;
  if (hash !== recorded) throw new Error(`${file} is not the wasm testnet deployed (${hash} != ${recorded}): the hashes must be the same`);
  uploads.push({ ...(await simulate(label, Operation.uploadContractWasm({ wasm: bytes }))), bytes: bytes.length, hash });
}

// What the same steps cost on testnet, from the real transactions (fee charged, in stroops).
const testnetFee = async (hash: string): Promise<bigint> => {
  const r = await fetch(`${HORIZON_TESTNET}/transactions/${hash}`);
  if (!r.ok) throw new Error(`testnet transaction ${hash}: ${r.status}`);
  return BigInt(((await r.json()) as { fee_charged: string }).fee_charged);
};
const creates = [
  { label: "create the WebAuthn verifier instance", fee: await testnetFee(dep.contracts.webauthnVerifier.deployTx!) },
  { label: "create the account factory instance", fee: await testnetFee(dep.contracts.accountFactory.deployTx!) },
];

// What it costs to keep an entry alive: the fee to extend a real mainnet entry (the USDC token contract's instance) by two different
// amounts gives the price of one byte for one ledger. It is then applied to the sizes of our own entries.
const LEDGERS_PER_YEAR = 6_307_200; // one ledger about every five seconds
const sacKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: new Address(new Asset("USDC", MAINNET_USDC_ISSUER).contractId(Networks.PUBLIC)).toScAddress(),
  key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent,
}));
const sacEntry = await server.getLedgerEntries(sacKey);
const sacBytes = BigInt(sacEntry.entries[0]!.val.toXDR().length + 48); // the entry and its fixed overhead
const extendFee = async (extendTo: number): Promise<bigint> => {
  const tx = new TransactionBuilder(new Account(source.accountId(), source.sequenceNumber()), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
    .setSorobanData(new SorobanDataBuilder().setFootprint([sacKey], []).build())
    .addOperation(Operation.extendFootprintTtl({ extendTo })).setTimeout(60).build();
  const result = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(result)) throw new Error(`simulation of the extension failed: ${result.error.slice(0, 200)}`);
  return BigInt(result.minResourceFee);
};
const [lowFee, highFee] = [await extendFee(3_000_000), await extendFee(6_000_000)];
const perByteLedgerNumerator = highFee - lowFee; // stroops for sacBytes bytes over 3,000,000 more ledgers
const keepAlive = (bytes: bigint): bigint => (perByteLedgerNumerator * bytes * BigInt(LEDGERS_PER_YEAR) + sacBytes * 3_000_000n - 1n) / (sacBytes * 3_000_000n);

// A hiy and a wallet's first-send deployment, from what the testnet relay account paid for its recent transactions.
const recent = (await (await fetch(`${HORIZON_TESTNET}/accounts/${dep.deployer}/transactions?order=desc&limit=200`)).json()) as { _embedded: { records: Array<{ fee_charged: string; operation_count: number; successful: boolean }> } };
const fees = recent._embedded.records.filter((t) => t.successful).map((t) => BigInt(t.fee_charged)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const median = fees[Math.floor(fees.length / 2)] ?? 0n;
const p95 = fees[Math.floor(fees.length * 0.95)] ?? 0n;
const max = fees.at(-1) ?? 0n;

const BASE_RESERVE = 5_000_000n; // 0.5 XLM
const accountReserve = 2n * BASE_RESERVE; // an account with no entries holds 1 XLM
const trustline = BASE_RESERVE;
const deployTotal = [...uploads, ...creates].reduce((s, x) => s + x.fee, 0n);
// The sizes of what must be kept alive: three wasm files, and two instances (taken as 1 KB each, which is more than they are).
const keepAliveBytes = uploads.reduce((s, u) => s + BigInt(u.bytes), 0n) + 2n * 1024n;
// A sponsored hiy and a wallet's first deployment cost what the testnet relay paid for them (measured by hand from the same Horizon records:
// 0.0753 XLM for a hiy, 0.0663 XLM for a wallet deployment), each with the margin.
const perHiy = margin(752_855n);
const perWalletDeploy = margin(663_110n);
const rows: Array<[string, bigint]> = [
  ["Deployer account: reserve (this account is only needed for the deployment)", accountReserve],
  ["Deployer account: 3 uploads and 2 instances (measured), with a 25% margin", margin(deployTotal)],
  ["Relay source account: reserve (it pays the fee of every sponsored transaction)", accountReserve],
  ["Relay source account: 2 wallet deployments (the founder's two wallets) at the testnet cost, with a 25% margin", 2n * perWalletDeploy],
  ["Relay source account: float for 300 hiys at the testnet cost, with a 25% margin", 300n * perHiy],
  ["Relay source account: keeping the contracts alive for a year (priced from a real mainnet entry), with a 25% margin", margin(keepAlive(keepAliveBytes))],
  ["Ramp inbox account: reserve", accountReserve],
  ["Ramp inbox: the USDC trustline reserve", trustline],
  ["Ramp inbox: float for 40 sends from the inbox to a wallet (a payment to Linq costs 0.00001)", 40n * perHiy],
];
const total = rows.reduce((s, [, v]) => s + v, 0n);

console.log(JSON.stringify({ rpc: RPC, network: "mainnet", sourceForSimulation: MAINNET_USDC_ISSUER, note: "nothing was signed or sent" }));
console.log("\nMeasured on mainnet by simulation (stroops, includes the 100-stroop inclusion fee):");
for (const u of uploads) console.log(`  ${u.label}: ${u.fee} (${xlm(u.fee)} XLM), wasm ${u.bytes} bytes, sha256 ${u.hash}`);
console.log("\nMeasured on testnet from the real transactions (the instance can only be simulated once its upload exists on mainnet):");
for (const c of creates) console.log(`  ${c.label}: ${c.fee} (${xlm(c.fee)} XLM)`);
console.log(`\nTestnet relay account, ${fees.length} recent transactions: median ${xlm(median)} XLM, 95th percentile ${xlm(p95)} XLM, largest ${xlm(max)} XLM`);
console.log(`\nKeeping an entry alive: ${xlm(perByteLedgerNumerator)} XLM buys ${sacBytes} bytes for 3,000,000 more ledgers (from two simulations); for the contracts (${keepAliveBytes} bytes) a year costs ${xlm(keepAlive(keepAliveBytes))} XLM before the margin.`);
console.log("\nBudget (XLM):");
for (const [label, value] of rows) console.log(`  ${xlm(value).padStart(14)}  ${label}`);
console.log(`  ${"-".repeat(14)}\n  ${xlm(total).padStart(14)}  TOTAL (fund the accounts below with their own lines)`);
