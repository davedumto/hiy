/**
 * Spike A: can an undeployed Soroban contract address (C...) receive USDC through the
 * Stellar Asset Contract (SAC) `transfer`? (SPEC 3.2 step 6.)
 *
 * Run (testnet only):  cd relay && npm run spike:a
 * Force the self-issued fallback:  SKIP_CIRCLE=1 npm run spike:a
 *
 * What it does:
 *   1. Creates and friendbot-funds a throwaway testnet G account (the "holder").
 *   2. Gets USDC onto it. Tries Circle's testnet USDC first (verifies the candidate issuer live,
 *      then tries to buy on the testnet DEX). If that is not possible, issues our own test
 *      "USDC" and records that it did.
 *   3. Deploys the asset's SAC if it is not on chain yet.
 *   4. Makes a C address from 32 random bytes and confirms no contract exists there.
 *   5. SAC `transfer` G -> C, then reads the balance back with SAC `balance`.
 *
 * Money rule: USDC amounts are bigint base units (7 decimals). No floating point anywhere.
 * The script prints public keys only. It never prints a secret key.
 */
import { randomBytes } from "node:crypto";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { ONE_USDC, formatUnits } from "../src/usdc.js";

const HORIZON_URL = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = process.env.FRIENDBOT_URL ?? "https://friendbot.stellar.org";
const PASSPHRASE = process.env.NETWORK_PASSPHRASE ?? Networks.TESTNET;

/**
 * Candidate Circle testnet USDC issuer. NOT trusted: it came from recollection, not from a
 * primary source. `verifyIssuer` checks it live before we rely on it, and the result is
 * recorded in the spike doc. Override with USDC_ISSUER.
 */
const CIRCLE_TESTNET_ISSUER_CANDIDATE =
  process.env.USDC_ISSUER ?? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
/** The SPEC 4.1 MAINNET issuer. Must never be used here; asserted below. */
const MAINNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const TRANSFER_AMOUNT: bigint = 10n * ONE_USDC; // 10 USDC
const FUND_AMOUNT: bigint = 1000n * ONE_USDC; // for the self-issued path

const horizon = new Horizon.Server(HORIZON_URL);
const sorobanRpc = new rpc.Server(RPC_URL);

type UsdcPath = "circle-testnet-dex" | "self-issued";

interface StepLog {
  step: string;
  ok: boolean;
  detail: Record<string, unknown>;
}

const steps: StepLog[] = [];

function record(step: string, ok: boolean, detail: Record<string, unknown> = {}): void {
  steps.push({ step, ok, detail });
  const mark = ok ? "OK  " : "FAIL";
  console.log(`[${mark}] ${step}${Object.keys(detail).length ? " " + JSON.stringify(detail, jsonReplacer) : ""}`);
}

/** JSON.stringify cannot serialize bigint; keep exact base units as strings. */
function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** Exact failure text, including Horizon result codes when present. */
function describeError(e: unknown): string {
  if (e && typeof e === "object") {
    const resp = (e as { response?: { data?: { extras?: { result_codes?: unknown }; detail?: string } } }).response;
    const codes = resp?.data?.extras?.result_codes;
    if (codes) return `${(e as Error).message} result_codes=${JSON.stringify(codes)}`;
    if (resp?.data?.detail) return `${(e as Error).message} detail=${resp.data.detail}`;
  }
  return e instanceof Error ? e.message : String(e);
}

async function friendbotFund(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`friendbot ${res.status}: ${await res.text()}`);
}

/** Submit a classic (non-Soroban) operation through Horizon. */
async function submitClassic(source: Keypair, op: xdr.Operation): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(source);
  const res = await horizon.submitTransaction(tx);
  return res.hash;
}

/** Simulate, assemble, sign, send and poll a Soroban transaction. */
async function invokeSoroban(source: Keypair, op: xdr.Operation): Promise<{ hash: string }> {
  const account = await sorobanRpc.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const prepared = await sorobanRpc.prepareTransaction(tx); // throws with the exact simulation error
  prepared.sign(source);
  const sent = await sorobanRpc.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction ERROR errorResult=${sent.errorResult?.toXDR("base64") ?? "n/a"}`);
  }
  const done = await sorobanRpc.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${sent.hash} finished with status ${done.status}`);
  }
  return { hash: sent.hash };
}

async function contractInstanceExists(contract: Address): Promise<boolean> {
  try {
    await sorobanRpc.getContractData(
      contract,
      xdr.ScVal.scvLedgerKeyContractInstance(),
      rpc.Durability.Persistent,
    );
    return true;
  } catch {
    return false;
  }
}

/** SAC `balance(id)`, read through simulation. Returns exact base units. */
async function sacBalance(sacId: string, holder: Address, viewer: Keypair): Promise<bigint> {
  const account = await sorobanRpc.getAccount(viewer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(sacId).call("balance", holder.toScVal()))
    .setTimeout(60)
    .build();
  const sim = await sorobanRpc.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`balance simulation failed: ${JSON.stringify(sim, jsonReplacer).slice(0, 400)}`);
  }
  const value = scValToNative(sim.result.retval);
  if (typeof value !== "bigint") throw new Error(`balance returned ${typeof value}, expected bigint`);
  return value;
}

interface IssuerCheck {
  issuer: string;
  accountExists: boolean;
  homeDomain?: string;
  tomlListsIssuer?: boolean;
  holders?: string;
}

/** Check the candidate issuer against live testnet Horizon and its own stellar.toml. */
async function verifyIssuer(issuer: string): Promise<IssuerCheck> {
  const check: IssuerCheck = { issuer, accountExists: false };
  try {
    const acct = await horizon.accounts().accountId(issuer).call();
    check.accountExists = true;
    check.homeDomain = acct.home_domain;
  } catch (e) {
    record("verify issuer account on Horizon testnet", false, { issuer, error: describeError(e) });
    return check;
  }
  if (check.homeDomain) {
    try {
      const res = await fetch(`https://${check.homeDomain}/.well-known/stellar.toml`);
      const text = res.ok ? await res.text() : "";
      check.tomlListsIssuer = text.includes(issuer);
    } catch {
      check.tomlListsIssuer = false;
    }
  }
  try {
    const assets = await horizon.assets().forCode("USDC").forIssuer(issuer).call();
    const rec = assets.records[0];
    check.holders = rec ? JSON.stringify(rec.accounts) : "asset not found";
  } catch (e) {
    check.holders = `asset query failed: ${describeError(e)}`;
  }
  record("verify issuer account on Horizon testnet", true, { ...check });
  return check;
}

/** Try to get Circle testnet USDC onto the holder by buying on the testnet DEX. */
async function tryCircleUsdc(holder: Keypair): Promise<Asset | undefined> {
  const check = await verifyIssuer(CIRCLE_TESTNET_ISSUER_CANDIDATE);
  if (!check.accountExists) return undefined;
  const usdc = new Asset("USDC", CIRCLE_TESTNET_ISSUER_CANDIDATE);
  try {
    const trustHash = await submitClassic(holder, Operation.changeTrust({ asset: usdc }));
    record("holder trustline to candidate Circle testnet USDC", true, { tx: trustHash });
    const buyHash = await submitClassic(
      holder,
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "5000.0000000",
        destination: holder.publicKey(),
        destAsset: usdc,
        destAmount: formatUnits(FUND_AMOUNT),
        path: [],
      }),
    );
    record("buy Circle testnet USDC with XLM on the DEX", true, { tx: buyHash });
    return usdc;
  } catch (e) {
    record("get Circle testnet USDC (trustline + DEX buy)", false, { error: describeError(e) });
    return undefined;
  }
}

/** Fallback: issue our own test token named USDC and fund the holder. */
async function selfIssueUsdc(holder: Keypair): Promise<Asset> {
  const issuer = Keypair.random();
  await friendbotFund(issuer.publicKey());
  record("friendbot-fund self-issue issuer", true, { issuer: issuer.publicKey() });
  const usdc = new Asset("USDC", issuer.publicKey());
  const trustHash = await submitClassic(holder, Operation.changeTrust({ asset: usdc }));
  record("holder trustline to self-issued USDC", true, { tx: trustHash });
  const payHash = await submitClassic(
    issuer,
    Operation.payment({ destination: holder.publicKey(), asset: usdc, amount: formatUnits(FUND_AMOUNT) }),
  );
  record("issue self-issued USDC to holder", true, { tx: payHash, amountBaseUnits: FUND_AMOUNT });
  return usdc;
}

async function main(): Promise<void> {
  if (CIRCLE_TESTNET_ISSUER_CANDIDATE === MAINNET_USDC_ISSUER) {
    throw new Error("refusing to run: configured issuer is the MAINNET USDC issuer");
  }
  if (PASSPHRASE !== Networks.TESTNET) {
    throw new Error(`refusing to run: network passphrase is not testnet (${PASSPHRASE})`);
  }

  // 1. holder
  const holder = Keypair.random();
  await friendbotFund(holder.publicKey());
  record("create and friendbot-fund holder G account", true, { holder: holder.publicKey() });

  // 2. USDC
  let usdcPath: UsdcPath = "circle-testnet-dex";
  // SKIP_CIRCLE=1 forces the self-issued path so the fallback stays exercised.
  let usdc = process.env.SKIP_CIRCLE === "1" ? undefined : await tryCircleUsdc(holder);
  if (!usdc) {
    usdcPath = "self-issued";
    usdc = await selfIssueUsdc(holder);
  }
  const sacId = usdc.contractId(PASSPHRASE);
  record("USDC asset chosen", true, { path: usdcPath, code: usdc.getCode(), issuer: usdc.getIssuer(), sacId });

  // 3. SAC on chain
  if (await contractInstanceExists(Address.fromString(sacId))) {
    record("SAC already deployed", true, { sacId });
  } else {
    const deployed = await invokeSoroban(holder, Operation.createStellarAssetContract({ asset: usdc }));
    record("deploy SAC", true, { sacId, tx: deployed.hash });
  }

  // 4. undeployed C address
  const target = Address.contract(randomBytes(32));
  const targetExistsBefore = await contractInstanceExists(target);
  record("random C address has no contract", !targetExistsBefore, { target: target.toString() });
  if (targetExistsBefore) throw new Error("random C address unexpectedly has a contract");

  const holderBefore = await sacBalance(sacId, new Address(holder.publicKey()), holder);
  const targetBefore = await sacBalance(sacId, target, holder);
  record("balances before", true, { holder: holderBefore, target: targetBefore });

  // 5. transfer G -> C, then read back
  let transferOk = false;
  try {
    const transfer = await invokeSoroban(
      holder,
      new Contract(sacId).call(
        "transfer",
        new Address(holder.publicKey()).toScVal(),
        target.toScVal(),
        nativeToScVal(TRANSFER_AMOUNT, { type: "i128" }),
      ),
    );
    transferOk = true;
    record("SAC transfer G -> undeployed C", true, { tx: transfer.hash, amountBaseUnits: TRANSFER_AMOUNT });
  } catch (e) {
    record("SAC transfer G -> undeployed C", false, { error: describeError(e) });
  }

  if (transferOk) {
    const targetAfter = await sacBalance(sacId, target, holder);
    const holderAfter = await sacBalance(sacId, new Address(holder.publicKey()), holder);
    const stillUndeployed = !(await contractInstanceExists(target));
    record("balance(C) equals amount sent", targetAfter - targetBefore === TRANSFER_AMOUNT, {
      targetAfter,
      expected: TRANSFER_AMOUNT,
    });
    record("holder balance dropped by exactly the amount", holderBefore - holderAfter === TRANSFER_AMOUNT, {
      holderAfter,
    });
    record("C address still has no deployed contract", stillUndeployed, { target: target.toString() });
  }

  const allOk = steps.every((s) => s.ok);
  console.log("\n=== SUMMARY ===");
  console.log(
    JSON.stringify(
      {
        network: PASSPHRASE,
        usdcPath,
        usdcIssuer: usdc.getIssuer(),
        sacId,
        holder: holder.publicKey(),
        targetC: target.toString(),
        undeployedCReceivedUsdc: transferOk && allOk,
        steps,
      },
      jsonReplacer,
      2,
    ),
  );
  process.exitCode = allOk ? 0 : 1;
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify({ fatal: describeError(e), steps }, jsonReplacer, 2));
  process.exitCode = 1;
});
