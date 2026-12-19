/**
 * End to end proof of SPEC 4.1 on testnet, with a SOFTWARE P-256 key standing in for the passkey.
 *
 *   1. software P-256 key + random 16-byte credential id
 *   2. the account's predicted C address, from the factory (simulation)
 *   3. send 10 USDC to that address BEFORE it exists
 *   4. deploy the smart account through the factory (relay is the only envelope signer)
 *   5. build a 2.5 USDC transfer from the account to a fresh G account, take the auth entry
 *   6. host payload -> AuthDigestPreimage digest -> challenge -> assertion -> AuthPayload in the entry
 *   7. re-simulate in enforcing mode, submit, poll, check balances
 *   8. negative cases a-d (and extras) must FAIL; probes record what the verifier does and does not check
 *   9. write docs/vectors/auth-digest.json for the Swift client
 *
 * Run:  cd relay && npm run e2e
 * Needs: `npm run setup:relay-account` and `npm run deploy:contracts` done once.
 *
 * Money is bigint base units (7 decimals). Public data only is printed or written.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Contract,
  Keypair,
  Operation,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { readDeployments, type Deployments } from "../src/deployments.js";
import {
  buildTx,
  circleTestnetUsdc,
  connect,
  contractInstanceExists,
  describeError,
  ensureTrustline,
  friendbotFund,
  invokeSoroban,
  jsonReplacer,
  loadEnv,
  relayKeypair,
  sacBalance,
  signSendPoll,
  type Network,
} from "../src/stellar.js";
import {
  DEFAULT_CONTEXT_RULE_ID,
  FLAG_UP,
  FLAG_UV,
  externalSignerScVal,
  flipS,
  base64UrlNoPad,
  generateSoftwarePasskey,
  hostSignaturePayload,
  inspectEntry,
  sha256,
  signAuthEntry,
  webAuthnKeyData,
  withExpirationAndSignature,
  type AssertionOptions,
  type SignedEntry,
} from "../src/smartAccount.js";
import { ONE_USDC } from "../src/usdc.js";

const VECTORS_PATH = fileURLToPath(new URL("../../docs/vectors/auth-digest.json", import.meta.url));

/** Placeholder relying party until D-007 is resolved. `.invalid` is reserved and never resolves. */
const RP_ID = process.env.RP_ID ?? "rp.hiy.invalid";
const ORIGIN = `https://${RP_ID}`;
const BASE_ASSERTION: AssertionOptions = { rpId: RP_ID, origin: ORIGIN };

const FUND_AMOUNT: bigint = 10n * ONE_USDC;
const TRANSFER_AMOUNT: bigint = 25_000_000n; // 2.5 USDC
const TAMPERED_AMOUNT: bigint = 26_000_000n; // 2.6 USDC
/** ~17 minutes at 5 s per ledger. The host allows far longer; this only needs to outlive the run. */
const EXPIRY_LEDGERS_AHEAD = 200;

/** OZ stellar-contracts v0.8.0 error codes (verifiers/webauthn.rs, smart_account/mod.rs). */
const OZ_ERRORS: Record<number, string> = {
  3000: "ContextRuleNotFound",
  3002: "UnvalidatedContext",
  3003: "ExternalVerificationFailed",
  3016: "UnauthorizedSigner",
  3110: "SignaturePayloadInvalid",
  3111: "ClientDataTooLong",
  3112: "JsonParseError",
  3113: "TypeFieldInvalid",
  3114: "ChallengeInvalid",
  3115: "AuthDataFormatInvalid",
  3116: "PresentBitNotSet",
  3117: "VerifiedBitNotSet",
  3118: "BackupEligibilityAndStateNotSet",
  3119: "KeyDataInvalid",
};

interface CaseResult {
  id: string;
  description: string;
  expectation: "must fail" | "must pass" | "informational";
  outcome: "failed" | "passed";
  where: "simulation" | "chain";
  error?: string;
  /** For "must fail": whether the error text matched what the source says should happen. */
  errorMatchesSource?: boolean;
  meetsExpectation: boolean;
}

const results: CaseResult[] = [];
const log = (msg: string, detail?: unknown): void =>
  console.log(detail === undefined ? msg : `${msg} ${JSON.stringify(detail, jsonReplacer)}`);

/** Replace `Error(Contract, #N)` with the OZ error name. The full text is kept for matching and the JSON summary. */
function annotate(error: string): string {
  return error.replace(/Error\(Contract, #(\d+)\)/g, (m, n: string) => {
    const name = OZ_ERRORS[Number(n)];
    return name ? `${m} [${name}]` : m;
  });
}

/** A readable form of an ScVal from a diagnostic event. Errors become `Error(Contract, #N)`. */
function describeScVal(v: xdr.ScVal): string {
  try {
    const native = scValToNative(v) as unknown;
    if (v.type === "scvError" && native && typeof native === "object") {
      const e = native as { type: string; code: number | string };
      return e.type === "contract" ? `Error(Contract, #${e.code})` : `Error(${e.type}, ${e.code})`;
    }
    return JSON.stringify(native, jsonReplacer);
  } catch {
    return `<${v.type}>`;
  }
}

/**
 * Diagnostic events of a simulation, one compact line each. Calls and returns show the function name
 * only (their arguments are large); error events show everything.
 */
function describeEvents(events: xdr.DiagnosticEvent[] | undefined): string {
  const lines: string[] = [];
  for (const ev of events ?? []) {
    const body = ev.event.body;
    if (body.type !== "v0") continue;
    const { topics, data } = body.v0;
    const kind = topics[0] ? String(scValToNative(topics[0])) : "";
    const fnName = topics[2] ? String(scValToNative(topics[2])) : "";
    if (kind === "fn_call") lines.push(`call ${fnName}`);
    else if (kind === "fn_return") lines.push(`return ${fnName}`);
    else lines.push(`${topics.map(describeScVal).join(", ")} => ${describeScVal(data)}`.slice(0, 400));
  }
  return lines.join("\n");
}

/** One line for the console: the headline, plus every contract error and trap message found anywhere in the text. */
function shorten(error: string): string {
  const headline = error.split("\n")[0] ?? error;
  const contractErrors = [...new Set(error.match(/Error\(Contract, #\d+\)(?: \[\w+\])?/g) ?? [])];
  const hostMessages = [...new Set(error.match(/(?:not normalized to low form|signature verification failed|invalid ECDSA[^"\]]*)/gi) ?? [])];
  return [headline, ...contractErrors, ...hostMessages].join(" | ").slice(0, 500);
}

// ---------------------------------------------------------------------------
// Transaction helpers
// ---------------------------------------------------------------------------

interface Ctx {
  net: Network;
  relay: Keypair;
  dep: Deployments;
  sacId: string;
  usdcIssuer: string;
}

const i128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });

function transferOp(ctx: Ctx, from: Address, to: Address, amount: bigint, auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: ctx.sacId,
    function: "transfer",
    args: [from.toScVal(), to.toScVal(), i128(amount)],
    ...(auth ? { auth } : {}),
  });
}

/** Recording-mode simulation of a transfer from the smart account. Returns its single auth entry. */
async function recordTransfer(
  ctx: Ctx,
  from: Address,
  to: Address,
  amount: bigint,
  /** false asks the RPC for legacy v1 address credentials instead of CAP-71 v2. */
  useUpgradedAuth = true,
): Promise<xdr.SorobanAuthorizationEntry> {
  const tx = await buildTx(ctx.net, ctx.relay, transferOp(ctx, from, to, amount));
  const sim = await ctx.net.rpc.simulateTransaction(tx, undefined, undefined, useUpgradedAuth);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`recording simulation failed: ${annotate(rpc.Api.isSimulationError(sim) ? sim.error : "unknown")}`);
  }
  const auth = sim.result?.auth ?? [];
  if (auth.length !== 1) throw new Error(`expected exactly one auth entry, got ${auth.length}`);
  return auth[0]!;
}

type Enforced =
  | { ok: true; tx: Transaction; sim: rpc.Api.SimulateTransactionSuccessResponse }
  | { ok: false; error: string };

/** Enforcing-mode simulation of a transfer carrying `signedEntry`. This runs the account's __check_auth. */
async function enforce(ctx: Ctx, from: Address, to: Address, amount: bigint, signedEntry: xdr.SorobanAuthorizationEntry): Promise<Enforced> {
  const tx = await buildTx(ctx.net, ctx.relay, transferOp(ctx, from, to, amount, [signedEntry]));
  const sim = await ctx.net.rpc.simulateTransaction(tx, undefined, "enforce");
  if (rpc.Api.isSimulationSuccess(sim)) return { ok: true, tx, sim };
  const raw = rpc.Api.isSimulationError(sim) ? sim.error : JSON.stringify(sim, jsonReplacer);
  return { ok: false, error: annotate(`${raw}\n${describeEvents(sim.events)}`) };
}

async function expiryLedger(ctx: Ctx): Promise<number> {
  return (await ctx.net.rpc.getLatestLedger()).sequence + EXPIRY_LEDGERS_AHEAD;
}

/** Send without throwing, so a transaction that is expected to fail can be classified. */
async function sendAndClassify(ctx: Ctx, tx: Transaction): Promise<{ status: string; hash: string; detail: string }> {
  tx.sign(ctx.relay);
  const sent = await ctx.net.rpc.sendTransaction(tx);
  if (sent.status === "ERROR") {
    return { status: "REJECTED_ON_SUBMIT", hash: sent.hash, detail: sent.errorResult?.toXDR("base64") ?? "n/a" };
  }
  const done = await ctx.net.rpc.pollTransaction(sent.hash, { attempts: 60 });
  const detail =
    done.status === rpc.Api.GetTransactionStatus.SUCCESS
      ? "success"
      : JSON.stringify((done as { resultXdr?: unknown }).resultXdr ?? {}, jsonReplacer).slice(0, 400);
  return { status: done.status, hash: sent.hash, detail };
}

function record(result: CaseResult): void {
  results.push(result);
  log(`[${result.meetsExpectation ? "OK  " : "FAIL"}] ${result.id}: ${result.description}`, {
    outcome: result.outcome,
    where: result.where,
    ...(result.error ? { error: shorten(result.error) } : {}),
    ...(result.errorMatchesSource === undefined ? {} : { errorMatchesSource: result.errorMatchesSource }),
  });
}

/** A signed entry for a fresh recorded transfer. Each call uses a new nonce. */
async function freshSignedEntry(
  ctx: Ctx,
  account: Address,
  to: Address,
  amount: bigint,
  signer: xdr.ScVal,
  privateKey: import("node:crypto").KeyObject,
  assertion: AssertionOptions,
): Promise<{ recorded: xdr.SorobanAuthorizationEntry; signed: SignedEntry }> {
  const recorded = await recordTransfer(ctx, account, to, amount);
  const signed = signAuthEntry({
    entry: recorded,
    networkPassphrase: ctx.net.passphrase,
    signatureExpirationLedger: await expiryLedger(ctx),
    signer,
    privateKey,
    assertion,
  });
  return { recorded, signed };
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  loadEnv();
  const net = connect();
  const relay = relayKeypair();
  const dep = readDeployments();
  const usdc = circleTestnetUsdc();
  const usdcIssuer = usdc.getIssuer();
  if (!usdcIssuer) throw new Error("USDC asset has no issuer");
  const ctx: Ctx = { net, relay, dep, sacId: usdc.contractId(net.passphrase), usdcIssuer };
  const verifierId = dep.contracts.webauthnVerifier.id;
  const factoryId = dep.contracts.accountFactory.id;

  for (const [name, id] of [["verifier", verifierId], ["factory", factoryId]] as const) {
    if (!(await contractInstanceExists(net, Address.fromString(id)))) {
      throw new Error(`${name} ${id} is not on chain. Run: npm run deploy:contracts -- --force`);
    }
  }
  log("network", { passphrase: net.passphrase, relay: relay.publicKey(), verifier: verifierId, factory: factoryId, usdcSac: ctx.sacId, rpId: RP_ID });

  // 1. software passkey + credential id
  const passkey = generateSoftwarePasskey();
  const credentialId = randomBytes(16);
  const keyData = webAuthnKeyData(passkey.publicKey65, credentialId);
  const signer = externalSignerScVal(verifierId, keyData);
  const salt = randomBytes(4).readUInt32BE();
  const factoryArgs = [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([]), xdr.ScVal.scvU32(salt)];
  log("1. software passkey", { publicKey65: passkey.publicKey65.toString("hex"), credentialId: credentialId.toString("hex"), salt });

  // 2. predicted address
  const predictTx = await buildTx(net, relay, new Contract(factoryId).call("predict_address", ...factoryArgs));
  const predictSim = await net.rpc.simulateTransaction(predictTx);
  if (!rpc.Api.isSimulationSuccess(predictSim) || !predictSim.result) {
    throw new Error(`predict_address simulation failed: ${rpc.Api.isSimulationError(predictSim) ? annotate(predictSim.error) : "?"}`);
  }
  const account = Address.fromScVal(predictSim.result.retval);
  if (await contractInstanceExists(net, account)) throw new Error("predicted address already has a contract");
  log("2. predicted smart account address", { account: account.toString(), deployedYet: false });

  // 3. fund BEFORE deployment (relay is the transfer source and `from`)
  const relayAddress = new Address(relay.publicKey());
  const relayBefore = await sacBalance(net, ctx.sacId, relayAddress, relay);
  if (relayBefore < FUND_AMOUNT) throw new Error(`relay holds ${relayBefore} base units; needs ${FUND_AMOUNT}. Run setup:relay-account`);
  const fundTx = await invokeSoroban(net, relay, transferOp(ctx, relayAddress, account, FUND_AMOUNT));
  const preDeployBalance = await sacBalance(net, ctx.sacId, account, relay);
  log("3. funded before deployment", { tx: fundTx.hash, balanceBaseUnits: preDeployBalance, deployedYet: await contractInstanceExists(net, account) });
  if (preDeployBalance !== FUND_AMOUNT) throw new Error(`pre-deployment balance ${preDeployBalance} != ${FUND_AMOUNT}`);

  // 4. deploy through the factory
  const deployTx = await invokeSoroban(net, relay, new Contract(factoryId).call("deploy", ...factoryArgs));
  if (!deployTx.returnValue || Address.fromScVal(deployTx.returnValue).toString() !== account.toString()) {
    throw new Error("factory deploy returned an address different from predict_address");
  }
  const postDeployBalance = await sacBalance(net, ctx.sacId, account, relay);
  log("4. deployed via factory", { tx: deployTx.hash, account: account.toString(), balanceBaseUnits: postDeployBalance, deployed: await contractInstanceExists(net, account) });
  if (postDeployBalance !== FUND_AMOUNT) throw new Error("balance changed across deployment");

  const ruleTx = await buildTx(net, relay, new Contract(account.toString()).call("get_context_rule", xdr.ScVal.scvU32(DEFAULT_CONTEXT_RULE_ID)));
  const ruleSim = await net.rpc.simulateTransaction(ruleTx);
  if (!rpc.Api.isSimulationSuccess(ruleSim) || !ruleSim.result) throw new Error("context rule 0 not readable on the new account");
  const rule = scValToNative(ruleSim.result.retval) as { name: string; signers: unknown[] };
  log("   context rule 0", { name: rule.name, signerCount: rule.signers.length });
  if (rule.signers.length !== 1) throw new Error("expected exactly one signer in the default rule");

  // 5. fresh G recipient with a USDC trustline. The recipient signs its own trustline: test scaffolding only.
  const recipient = Keypair.random();
  await friendbotFund(net, recipient.publicKey());
  await ensureTrustline(net, recipient, usdc);
  const recipientAddress = new Address(recipient.publicKey());
  const recipientBefore = await sacBalance(net, ctx.sacId, recipientAddress, relay);
  log("5. recipient G account with trustline", { recipient: recipient.publicKey(), balanceBaseUnits: recipientBefore });

  // 6. record the transfer's auth entry, sign it
  const recorded = await recordTransfer(ctx, account, recipientAddress, TRANSFER_AMOUNT);
  const recordedInfo = inspectEntry(recorded);
  const expiry = await expiryLedger(ctx);
  const signed = signAuthEntry({
    entry: recorded,
    networkPassphrase: net.passphrase,
    signatureExpirationLedger: expiry,
    signer,
    privateKey: passkey.privateKey,
    assertion: BASE_ASSERTION,
  });
  const s = signed.steps;
  log("6. signed auth entry", {
    credentialsVersion: s.credentialsVersion,
    nonce: s.nonce,
    expiry,
    hostSignaturePayload: s.hostSignaturePayload.toString("hex"),
    authDigest: s.authDigest.toString("hex"),
    challenge: s.challenge,
  });

  // 7. enforcing re-simulation, submit, poll, verify
  const enforced = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, signed.signedEntry);
  if (!enforced.ok) throw new Error(`enforcing simulation of the valid transfer failed: ${enforced.error}`);
  const finalTx = rpc.assembleTransaction(enforced.tx, enforced.sim).build();
  const sent = await signSendPoll(net, finalTx, relay);
  const recipientAfter = await sacBalance(net, ctx.sacId, recipientAddress, relay);
  const senderAfter = await sacBalance(net, ctx.sacId, account, relay);
  const balancesOk = recipientAfter - recipientBefore === TRANSFER_AMOUNT && senderAfter === FUND_AMOUNT - TRANSFER_AMOUNT;
  log("7. transfer submitted", { tx: sent.hash, recipientBaseUnits: recipientAfter, senderBaseUnits: senderAfter, balancesOk });
  if (!balancesOk) throw new Error("balances after the transfer are not what was expected");
  record({ id: "main", description: "valid passkey-signed 2.5 USDC transfer", expectation: "must pass", outcome: "passed", where: "chain", meetsExpectation: true });

  // 8. negative cases
  const signedTransfer = { to: recipientAddress, amount: TRANSFER_AMOUNT };

  // a) nonce replay: the same signed entry on a second, identical transfer
  {
    const replay = await enforce(ctx, account, signedTransfer.to, signedTransfer.amount, signed.signedEntry);
    const sim = replay.ok ? "passed" : "failed";
    const error = replay.ok ? undefined : replay.error;
    record({
      id: "a", description: "same signature reused on a second transfer (nonce replay)", expectation: "must fail",
      outcome: sim, where: "simulation", ...(error ? { error } : {}),
      errorMatchesSource: error ? /nonce|ExistingValue|already/i.test(error) : false,
      meetsExpectation: !replay.ok,
    });
    // Also force it on chain, reusing the first transfer's footprint and resources.
    const second = await buildTx(net, relay, transferOp(ctx, account, signedTransfer.to, signedTransfer.amount, [signed.signedEntry]));
    const forced = await sendAndClassify(ctx, rpc.assembleTransaction(second, enforced.sim).build());
    log("   a) forced on chain with the original footprint", forced);
    const onChainFailed = forced.status !== "SUCCESS";
    record({
      id: "a-chain", description: "nonce replay forced on chain", expectation: "must fail",
      outcome: onChainFailed ? "failed" : "passed", where: "chain", error: `${forced.status} ${forced.detail}`.slice(0, 400),
      meetsExpectation: onChainFailed,
    });
  }

  // b) high-S version of a valid signature
  {
    const { signed: highS } = await freshSignedEntry(ctx, account, recipientAddress, TRANSFER_AMOUNT, signer, passkey.privateKey, { ...BASE_ASSERTION, highS: true });
    const r = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, highS.signedEntry);
    record({
      id: "b", description: "valid signature in its high-S form", expectation: "must fail",
      outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      errorMatchesSource: r.ok ? false : /normalized to low form|InvalidInput|crypto/i.test(r.error),
      meetsExpectation: !r.ok,
    });
  }

  // c) valid signature, amount changed after signing (op and entry both changed, so the host accepts the shape)
  {
    const { signed: forAmount } = await freshSignedEntry(ctx, account, recipientAddress, TRANSFER_AMOUNT, signer, passkey.privateKey, BASE_ASSERTION);
    const tamperedInvocation = (await recordTransfer(ctx, account, recipientAddress, TAMPERED_AMOUNT)).rootInvocation;
    const tamperedEntry = new xdr.SorobanAuthorizationEntry({
      credentials: forAmount.signedEntry.credentials,
      rootInvocation: tamperedInvocation,
    });
    const r = await enforce(ctx, account, recipientAddress, TAMPERED_AMOUNT, tamperedEntry);
    record({
      id: "c", description: "valid signature for 2.5 USDC, amount changed to 2.6 USDC after signing", expectation: "must fail",
      outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      errorMatchesSource: r.ok ? false : /#3114|ChallengeInvalid/.test(r.error),
      meetsExpectation: !r.ok,
    });
    // c2: only the operation's amount changes; the signed entry still describes 2.5 USDC
    const r2 = await enforce(ctx, account, recipientAddress, TAMPERED_AMOUNT, forAmount.signedEntry);
    record({
      id: "c2", description: "operation amount changed to 2.6 USDC while the signed entry still says 2.5", expectation: "must fail",
      outcome: r2.ok ? "passed" : "failed", where: "simulation", ...(r2.ok ? {} : { error: r2.error }),
      meetsExpectation: !r2.ok,
    });
  }

  // d) a signature from a different P-256 key
  {
    const attacker = generateSoftwarePasskey();
    const { signed: wrongKey } = await freshSignedEntry(ctx, account, recipientAddress, TRANSFER_AMOUNT, signer, attacker.privateKey, BASE_ASSERTION);
    const r = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, wrongKey.signedEntry);
    record({
      id: "d", description: "signature made by a different P-256 key, presented as the registered signer", expectation: "must fail",
      outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      meetsExpectation: !r.ok,
    });
    // d2: the attacker presents its own key as the signer, which is not in the account's rule
    const attackerSigner = externalSignerScVal(verifierId, webAuthnKeyData(attacker.publicKey65, credentialId));
    const { signed: unregistered } = await freshSignedEntry(ctx, account, recipientAddress, TRANSFER_AMOUNT, attackerSigner, attacker.privateKey, BASE_ASSERTION);
    const r2 = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, unregistered.signedEntry);
    record({
      id: "d2", description: "attacker's own key presented as signer (not registered on the account)", expectation: "must fail",
      outcome: r2.ok ? "passed" : "failed", where: "simulation", ...(r2.ok ? {} : { error: r2.error }),
      errorMatchesSource: r2.ok ? false : /#3016|UnauthorizedSigner|#3002|UnvalidatedContext/.test(r2.error),
      meetsExpectation: !r2.ok,
    });
  }

  // 9. probes: what does the verifier actually check? Enforcing simulation only; nothing is submitted.
  const probes: Array<{ id: string; description: string; options: AssertionOptions; shouldPass: boolean; expect?: RegExp }> = [
    { id: "p-rpidhash", description: "authenticatorData rpIdHash is for a different RP id", options: { ...BASE_ASSERTION, rpId: "other.example" }, shouldPass: true },
    { id: "p-origin", description: "clientDataJSON origin is a different origin", options: { ...BASE_ASSERTION, origin: "https://other.example" }, shouldPass: true },
    { id: "p-counter", description: "signature counter is non-zero", options: { ...BASE_ASSERTION, signCount: 42 }, shouldPass: true },
    { id: "p-be-bs", description: "flags UP|UV|BE|BS (0x1d), what a synced Apple passkey reports", options: { ...BASE_ASSERTION, flags: 0x1d }, shouldPass: true },
    { id: "p-no-uv", description: "flags UP only (user verification bit clear)", options: { ...BASE_ASSERTION, flags: FLAG_UP }, shouldPass: false, expect: /#3117|VerifiedBitNotSet/ },
    { id: "p-no-up", description: "flags UV only (user presence bit clear)", options: { ...BASE_ASSERTION, flags: FLAG_UV }, shouldPass: false, expect: /#3116|PresentBitNotSet/ },
    { id: "p-bs-no-be", description: "flags UP|UV|BS without BE (backup state without eligibility)", options: { ...BASE_ASSERTION, flags: FLAG_UP | FLAG_UV | 0x10 }, shouldPass: false, expect: /#3118|BackupEligibilityAndStateNotSet/ },
    { id: "p-type-create", description: 'clientDataJSON type is "webauthn.create"', options: { ...BASE_ASSERTION, clientDataType: "webauthn.create" }, shouldPass: false, expect: /#3113|TypeFieldInvalid/ },
  ];
  for (const p of probes) {
    const { signed: probe } = await freshSignedEntry(ctx, account, recipientAddress, TRANSFER_AMOUNT, signer, passkey.privateKey, p.options);
    const r = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, probe.signedEntry);
    const matchesSource = p.shouldPass ? r.ok : !r.ok && (p.expect?.test(r.error) ?? true);
    record({
      id: p.id, description: p.description, expectation: p.shouldPass ? "must pass" : "must fail",
      outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      ...(p.shouldPass ? {} : { errorMatchesSource: matchesSource }),
      meetsExpectation: matchesSource,
    });
  }

  // 9a. SPEC 4.1 as written: the passkey signs the bare host payload hash (no AuthDigestPreimage).
  {
    const recordedBare = await recordTransfer(ctx, account, recipientAddress, TRANSFER_AMOUNT);
    const bareExpiry = await expiryLedger(ctx);
    const bareInfo = inspectEntry(recordedBare);
    const barePayload = hostSignaturePayload({
      networkPassphrase: net.passphrase,
      credentials: bareInfo.version,
      nonce: bareInfo.nonce,
      signatureExpirationLedger: bareExpiry,
      address: bareInfo.address,
      invocation: recordedBare.rootInvocation,
    });
    const signedBare = signAuthEntry({
      entry: recordedBare,
      networkPassphrase: net.passphrase,
      signatureExpirationLedger: bareExpiry,
      signer,
      privateKey: passkey.privateKey,
      assertion: { ...BASE_ASSERTION, challengeOverride: base64UrlNoPad(barePayload) },
    });
    const r = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, signedBare.signedEntry);
    record({
      id: "p-spec-bare-payload", description: "SPEC 4.1 as written: challenge is the host payload hash, not the AuthDigestPreimage digest",
      expectation: "must fail", outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      errorMatchesSource: r.ok ? false : /#3114|ChallengeInvalid/.test(r.error),
      meetsExpectation: !r.ok,
    });
  }

  // 9b. legacy v1 credentials: does the network still accept them? Unknown before this run, so informational.
  {
    const recordedV1 = await recordTransfer(ctx, account, recipientAddress, TRANSFER_AMOUNT, false);
    const version = inspectEntry(recordedV1).version;
    const signedV1 = signAuthEntry({
      entry: recordedV1,
      networkPassphrase: net.passphrase,
      signatureExpirationLedger: await expiryLedger(ctx),
      signer,
      privateKey: passkey.privateKey,
      assertion: BASE_ASSERTION,
    });
    const r = await enforce(ctx, account, recipientAddress, TRANSFER_AMOUNT, signedV1.signedEntry);
    log(`   v1 probe: the RPC recorded ${version} credentials when asked for the legacy format`);
    record({
      id: "p-v1-credentials", description: `legacy v1 address credentials (recorded as ${version}) signed with the v1 host payload`,
      expectation: "informational", outcome: r.ok ? "passed" : "failed", where: "simulation", ...(r.ok ? {} : { error: r.error }),
      meetsExpectation: true,
    });
  }

  // 10. golden vectors for the Swift client
  writeVectors({ ctx, passkeyPublicKey65: passkey.publicKey65, credentialId, keyData, salt, account, recipient: recipient.publicKey(), recorded, recordedInfo, signed, expiry, txHash: sent.hash, fundTx: fundTx.hash, deployTx: deployTx.hash });

  const failures = results.filter((r) => !r.meetsExpectation);
  console.log("\n=== SUMMARY ===");
  const cases = results.map((r) => (r.error ? { ...r, error: r.error.slice(0, 3000) } : r));
  console.log(JSON.stringify({ transferTx: sent.hash, account: account.toString(), recipient: recipient.publicKey(), recipientBaseUnits: recipientAfter, senderBaseUnits: senderAfter, cases }, jsonReplacer, 2));
  if (failures.length > 0) {
    console.error(`\n${failures.length} case(s) did not meet expectations: ${failures.map((f) => f.id).join(", ")}`);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// Golden vectors
// ---------------------------------------------------------------------------

interface VectorInput {
  ctx: Ctx;
  passkeyPublicKey65: Buffer;
  credentialId: Buffer;
  keyData: Buffer;
  salt: number;
  account: Address;
  recipient: string;
  recorded: xdr.SorobanAuthorizationEntry;
  recordedInfo: { version: string; nonce: bigint };
  signed: SignedEntry;
  expiry: number;
  txHash: string;
  fundTx: string;
  deployTx: string;
}

function countLeaves(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((n: number, v) => n + countLeaves(v), 0);
  if (value && typeof value === "object") return Object.values(value).reduce((n: number, v) => n + countLeaves(v), 0);
  return 1;
}

function writeVectors(v: VectorInput): void {
  const { ctx, signed } = v;
  const s = signed.steps;
  const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");
  const hex = (buf: Uint8Array): string => Buffer.from(buf).toString("hex");
  const vectors = {
    description:
      "Golden vectors for the Hiy auth digest (SPEC 4.1, D-016, D-017). Every value was produced by relay/scripts/e2e-smart-account.ts " +
      "for one successful testnet transfer. A client reproduces them from `inputs` and `recordedAuthEntry` alone, except `rawSignature`, " +
      "which is ECDSA output and is the one value a client verifies instead of recomputing.",
    encoding: "xdr* fields are base64 of the XDR bytes. Hashes and raw byte fields are lowercase hex. challenge is base64url without padding.",
    network: {
      passphrase: ctx.net.passphrase,
      networkIdSha256: hex(sha256(Buffer.from(ctx.net.passphrase))),
    },
    inputs: {
      smartAccount: v.account.toString(),
      verifierContract: ctx.dep.contracts.webauthnVerifier.id,
      factoryContract: ctx.dep.contracts.accountFactory.id,
      accountWasmHash: ctx.dep.contracts.smartAccount.wasmHash,
      factorySalt: v.salt,
      usdcSac: ctx.sacId,
      usdcIssuer: ctx.usdcIssuer,
      credentialId: hex(v.credentialId),
      publicKey65: hex(v.passkeyPublicKey65),
      keyData: hex(v.keyData),
      transfer: { from: v.account.toString(), to: v.recipient, amountBaseUnits: TRANSFER_AMOUNT.toString(), function: "transfer" },
      contextRuleIds: [DEFAULT_CONTEXT_RULE_ID],
      relyingParty: { rpId: RP_ID, origin: ORIGIN, rpIdIsPlaceholder: process.env.RP_ID === undefined },
      authenticator: { flags: FLAG_UP | FLAG_UV, signCount: 0 },
    },
    recordedAuthEntry: {
      xdrRecordedBySimulation: b64(v.recorded.toXDR()),
      credentialsVersion: v.recordedInfo.version,
      nonce: v.recordedInfo.nonce.toString(),
    },
    signatureExpirationLedger: v.expiry,
    steps: {
      "1_hostSignaturePreimageXdr": b64(s.hostSignaturePreimageXdr),
      "2_hostSignaturePayload": hex(s.hostSignaturePayload),
      "3_authDigestPreimageXdr": b64(s.authDigestPreimageXdr),
      "4_authDigest": hex(s.authDigest),
      "5_challenge": s.challenge,
      "6_authenticatorData": hex(s.assertion.authenticatorData),
      "7_clientDataJSON": s.assertion.clientDataJson,
      "8_signedMessage": hex(Buffer.concat([s.assertion.authenticatorData, sha256(Buffer.from(s.assertion.clientDataJson))])),
      "9_rawSignatureRS": hex(s.assertion.signature),
      "10_webAuthnSigDataXdr": b64(s.sigDataXdr),
      "11_authPayloadXdr": b64(s.authPayloadXdr),
      "12_signedAuthEntryXdr": b64(signed.signedEntry.toXDR()),
    },
    onChain: { transferTx: v.txHash, fundBeforeDeployTx: v.fundTx, deployTx: v.deployTx },
  };
  mkdirSync(dirname(VECTORS_PATH), { recursive: true });
  writeFileSync(VECTORS_PATH, JSON.stringify(vectors, null, 2) + "\n");
  log(`wrote ${VECTORS_PATH}`, { fieldCount: countLeaves(vectors) });
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  process.exitCode = 1;
});
