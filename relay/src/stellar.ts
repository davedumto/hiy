/**
 * Network helpers shared by the relay scripts (testnet only).
 *
 * Every helper takes the `Network` explicitly. Money is bigint base units (7 decimals);
 * nothing here uses floating point. Nothing here prints a secret key.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { formatUnits, parseUnits } from "./usdc.js";

/**
 * Circle's testnet USDC issuer, from Circle's published contract-address page
 * (https://developers.circle.com/stablecoins/usdc-contract-addresses), cross-checked live
 * against testnet Horizon in Spike A.
 */
export const CIRCLE_TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
/** The SPEC 4.1 MAINNET issuer. It must never be used on testnet; `connect` and callers assert it. */
export const MAINNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

export interface Network {
  horizonUrl: string;
  rpcUrl: string;
  friendbotUrl: string;
  passphrase: string;
  horizon: Horizon.Server;
  rpc: rpc.Server;
}

/** Load `relay/.env` into `process.env` if it exists. Existing environment variables win. */
export function loadEnv(): void {
  const path = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
}

/** Connect to testnet. Refuses any other network passphrase. */
export function connect(env: NodeJS.ProcessEnv = process.env): Network {
  const horizonUrl = env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
  const rpcUrl = env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const friendbotUrl = env.FRIENDBOT_URL ?? "https://friendbot.stellar.org";
  const passphrase = env.NETWORK_PASSPHRASE ?? Networks.TESTNET;
  if (passphrase !== Networks.TESTNET) {
    throw new Error(`refusing to run: network passphrase is not testnet (${passphrase})`);
  }
  return {
    horizonUrl,
    rpcUrl,
    friendbotUrl,
    passphrase,
    horizon: new Horizon.Server(horizonUrl),
    rpc: new rpc.Server(rpcUrl),
  };
}

/** Stellar mainnet (D-122). Only the gated mainnet scripts call this; there is no faucet. */
export function connectMainnet(env: NodeJS.ProcessEnv = process.env): Network {
  const horizonUrl = env.MAINNET_HORIZON_URL ?? "https://horizon.stellar.org";
  const rpcUrl = env.MAINNET_SOROBAN_RPC_URL ?? "https://mainnet.sorobanrpc.com";
  const net: Network = { horizonUrl, rpcUrl, friendbotUrl: "", passphrase: Networks.PUBLIC, horizon: new Horizon.Server(horizonUrl), rpc: new rpc.Server(rpcUrl) };
  return net;
}

/** The relay's source account. Reads `RELAY_SOURCE_SECRET`; throws without echoing it. */
export function relayKeypair(env: NodeJS.ProcessEnv = process.env): Keypair {
  const secret = env.RELAY_SOURCE_SECRET;
  if (!secret) {
    throw new Error("RELAY_SOURCE_SECRET is not set. Run `npm run setup:relay-account` first.");
  }
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new Error("RELAY_SOURCE_SECRET is set but is not a valid Stellar secret key.");
  }
}

/** JSON.stringify cannot serialize bigint; keep exact base units as strings. */
export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** Exact failure text, including Horizon result codes when present. Plain-object errors (the RPC client throws `{code, message}`) are rendered, not "[object Object]". */
export function describeError(e: unknown): string {
  if (e && typeof e === "object") {
    const resp = (e as { response?: { data?: { extras?: { result_codes?: unknown }; detail?: string } } }).response;
    const codes = resp?.data?.extras?.result_codes;
    if (codes) return `${(e as Error).message} result_codes=${JSON.stringify(codes)}`;
    if (resp?.data?.detail) return `${(e as Error).message} detail=${resp.data.detail}`;
    if (!(e instanceof Error)) {
      const { code, message } = e as { code?: unknown; message?: unknown };
      if (typeof message === "string") return code === undefined ? message : `${message} (code ${String(code)})`;
      return JSON.stringify(e, jsonReplacer);
    }
  }
  return e instanceof Error ? e.message : String(e);
}

export async function friendbotFund(net: Network, publicKey: string): Promise<void> {
  const res = await fetch(`${net.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`friendbot ${res.status}: ${await res.text()}`);
}

/** Submit a classic (non-Soroban) operation through Horizon. Returns the transaction hash. */
export async function submitClassic(net: Network, source: Keypair, op: xdr.Operation): Promise<string> {
  const account = await net.horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: net.passphrase })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(source);
  const res = await net.horizon.submitTransaction(tx);
  return res.hash;
}

/** Build an unsigned single-operation transaction sourced from `source` (sequence read from RPC). */
export async function buildTx(net: Network, source: Keypair, op: xdr.Operation): Promise<Transaction> {
  const account = await net.rpc.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: net.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
}

export interface SentTransaction {
  hash: string;
  returnValue: xdr.ScVal | undefined;
}

/** Sign (as the only envelope signer), send, and poll a transaction that is ready to submit. */
export async function signSendPoll(net: Network, tx: Transaction, source: Keypair): Promise<SentTransaction> {
  tx.sign(source);
  const sent = await net.rpc.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction ERROR errorResult=${sent.errorResult?.toXDR("base64") ?? "n/a"}`);
  }
  const done = await net.rpc.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${sent.hash} finished with status ${done.status}`);
  }
  return { hash: sent.hash, returnValue: done.returnValue };
}

/** Simulate, assemble, sign, send and poll a Soroban transaction whose auth is the source account's. */
export async function invokeSoroban(net: Network, source: Keypair, op: xdr.Operation): Promise<SentTransaction> {
  const tx = await buildTx(net, source, op);
  const prepared = await net.rpc.prepareTransaction(tx); // throws with the exact simulation error
  return signSendPoll(net, prepared, source);
}

export async function contractInstanceExists(net: Network, contract: Address): Promise<boolean> {
  try {
    await net.rpc.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
    return true;
  } catch {
    return false;
  }
}

/** SAC `balance(id)`, read through simulation. Returns exact base units. */
export async function sacBalance(net: Network, sacId: string, holder: Address, viewer: Keypair): Promise<bigint> {
  const tx = await buildTx(net, viewer, new Contract(sacId).call("balance", holder.toScVal()));
  const sim = await net.rpc.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`balance simulation failed: ${JSON.stringify(sim, jsonReplacer).slice(0, 400)}`);
  }
  const value = scValToNative(sim.result.retval);
  if (typeof value !== "bigint") throw new Error(`balance returned ${typeof value}, expected bigint`);
  return value;
}

/** The canonical testnet USDC asset. Asserts it is not the mainnet issuer. */
export function circleTestnetUsdc(issuer: string = CIRCLE_TESTNET_USDC_ISSUER): Asset {
  if (issuer === MAINNET_USDC_ISSUER) throw new Error("refusing to use the MAINNET USDC issuer on testnet");
  return new Asset("USDC", issuer);
}

/** Give `holder` a trustline to `usdc` if it does not have one. Returns the tx hash, or undefined if it existed. */
export async function ensureTrustline(net: Network, holder: Keypair, usdc: Asset): Promise<string | undefined> {
  const account = await net.horizon.loadAccount(holder.publicKey());
  const has = account.balances.some(
    (b) => "asset_code" in b && b.asset_code === usdc.getCode() && b.asset_issuer === usdc.getIssuer(),
  );
  if (has) return undefined;
  return submitClassic(net, holder, Operation.changeTrust({ asset: usdc }));
}

/** Buy `amount` base units of `usdc` for `holder` with XLM on the testnet DEX (up to `maxXlm` XLM). */
export async function buyUsdcWithXlm(
  net: Network,
  holder: Keypair,
  usdc: Asset,
  amount: bigint,
  maxXlm: string,
): Promise<string> {
  return submitClassic(
    net,
    holder,
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: maxXlm,
      destination: holder.publicKey(),
      destAsset: usdc,
      destAmount: formatUnits(amount),
      path: [],
    }),
  );
}

/** A classic account's USDC balance in base units, read from Horizon (exact: parsed from a 7-decimal string). */
export async function classicUsdcBalance(net: Network, holderPublicKey: string, usdc: Asset): Promise<bigint> {
  const account = await net.horizon.loadAccount(holderPublicKey);
  const line = account.balances.find(
    (b) => "asset_code" in b && b.asset_code === usdc.getCode() && b.asset_issuer === usdc.getIssuer(),
  );
  if (!line) return 0n;
  return parseUnits(line.balance);
}
