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
import { Address, Asset, Contract, Keypair, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import {
  CIRCLE_TESTNET_USDC_ISSUER,
  MAINNET_USDC_ISSUER,
  buyUsdcWithXlm,
  connect,
  contractInstanceExists,
  describeError,
  ensureTrustline,
  friendbotFund,
  invokeSoroban,
  jsonReplacer,
  loadEnv,
  sacBalance,
  submitClassic,
  type Network,
} from "../src/stellar.js";
import { ONE_USDC, formatUnits } from "../src/usdc.js";

loadEnv();
const net: Network = connect();

/** Circle's testnet USDC issuer. Override with USDC_ISSUER. `verifyIssuer` re-checks it live. */
const CIRCLE_TESTNET_ISSUER = process.env.USDC_ISSUER ?? CIRCLE_TESTNET_USDC_ISSUER;

const TRANSFER_AMOUNT: bigint = 10n * ONE_USDC; // 10 USDC
const FUND_AMOUNT: bigint = 1000n * ONE_USDC; // for the self-issued path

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
    const acct = await net.horizon.accounts().accountId(issuer).call();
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
    const assets = await net.horizon.assets().forCode("USDC").forIssuer(issuer).call();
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
  const check = await verifyIssuer(CIRCLE_TESTNET_ISSUER);
  if (!check.accountExists) return undefined;
  const usdc = new Asset("USDC", CIRCLE_TESTNET_ISSUER);
  try {
    const trustHash = await ensureTrustline(net, holder, usdc);
    record("holder trustline to candidate Circle testnet USDC", true, { tx: trustHash });
    const buyHash = await buyUsdcWithXlm(net, holder, usdc, FUND_AMOUNT, "5000.0000000");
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
  await friendbotFund(net, issuer.publicKey());
  record("friendbot-fund self-issue issuer", true, { issuer: issuer.publicKey() });
  const usdc = new Asset("USDC", issuer.publicKey());
  const trustHash = await submitClassic(net, holder, Operation.changeTrust({ asset: usdc }));
  record("holder trustline to self-issued USDC", true, { tx: trustHash });
  const payHash = await submitClassic(
    net,
    issuer,
    Operation.payment({ destination: holder.publicKey(), asset: usdc, amount: formatUnits(FUND_AMOUNT) }),
  );
  record("issue self-issued USDC to holder", true, { tx: payHash, amountBaseUnits: FUND_AMOUNT });
  return usdc;
}

async function main(): Promise<void> {
  if (CIRCLE_TESTNET_ISSUER === MAINNET_USDC_ISSUER) {
    throw new Error("refusing to run: configured issuer is the MAINNET USDC issuer");
  }

  // 1. holder
  const holder = Keypair.random();
  await friendbotFund(net, holder.publicKey());
  record("create and friendbot-fund holder G account", true, { holder: holder.publicKey() });

  // 2. USDC
  let usdcPath: UsdcPath = "circle-testnet-dex";
  // SKIP_CIRCLE=1 forces the self-issued path so the fallback stays exercised.
  let usdc = process.env.SKIP_CIRCLE === "1" ? undefined : await tryCircleUsdc(holder);
  if (!usdc) {
    usdcPath = "self-issued";
    usdc = await selfIssueUsdc(holder);
  }
  const sacId = usdc.contractId(net.passphrase);
  record("USDC asset chosen", true, { path: usdcPath, code: usdc.getCode(), issuer: usdc.getIssuer(), sacId });

  // 3. SAC on chain
  if (await contractInstanceExists(net, Address.fromString(sacId))) {
    record("SAC already deployed", true, { sacId });
  } else {
    const deployed = await invokeSoroban(net, holder, Operation.createStellarAssetContract({ asset: usdc }));
    record("deploy SAC", true, { sacId, tx: deployed.hash });
  }

  // 4. undeployed C address
  const target = Address.contract(randomBytes(32));
  const targetExistsBefore = await contractInstanceExists(net, target);
  record("random C address has no contract", !targetExistsBefore, { target: target.toString() });
  if (targetExistsBefore) throw new Error("random C address unexpectedly has a contract");

  const holderBefore = await sacBalance(net, sacId, new Address(holder.publicKey()), holder);
  const targetBefore = await sacBalance(net, sacId, target, holder);
  record("balances before", true, { holder: holderBefore, target: targetBefore });

  // 5. transfer G -> C, then read back
  let transferOk = false;
  try {
    const transfer = await invokeSoroban(
      net,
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
    const targetAfter = await sacBalance(net, sacId, target, holder);
    const holderAfter = await sacBalance(net, sacId, new Address(holder.publicKey()), holder);
    const stillUndeployed = !(await contractInstanceExists(net, target));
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
        network: net.passphrase,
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
