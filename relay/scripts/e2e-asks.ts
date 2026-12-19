/**
 * Live on testnet, through the real relay code (in process, in-memory database): an ask, paid.
 *   1. A (funded) and B (empty) each open a session with one signature from their own passkey
 *   2. B asks A for 3 test USDC; both see it open; a wrong amount and a wrong recipient are refused
 *   3. A pays it: one USDC transfer carrying the ask's id, signed with A's passkey; the ask turns paid with the transaction
 *   4. it cannot be paid twice; a revoked session is refused
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET) and a relay account that holds testnet USDC. Prints public data only.
 * Run: cd relay && npm run e2e:asks
 */
import { randomBytes } from "node:crypto";
import { Address, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { readDeployments } from "../src/deployments.js";
import { entryFromBase64, entryToBase64 } from "../src/entries.js";
import { FLAG_UP, FLAG_UV, externalSignerScVal, generateSoftwarePasskey, signAuthEntry, webAuthnKeyData, type SoftwarePasskey } from "../src/smartAccount.js";
import { circleTestnetUsdc, connect, describeError, invokeSoroban, loadEnv, relayKeypair, sacBalance, type Network } from "../src/stellar.js";
import { loadConfig } from "../src/server/config.js";
import { createRelay, type Relay } from "../src/server/relay.js";
import { signedMessage, type SignedAction } from "../src/server/signedRequest.js";
import { FLAG_UP as UP, FLAG_UV as UV, base64UrlNoPad, buildAssertion, sha256 } from "../src/smartAccount.js";
import { ONE_USDC } from "../src/usdc.js";

const RP_ID = process.env["RP_ID"] ?? "rp.hiy.invalid";
const ASSERTION = { rpId: RP_ID, origin: `https://${RP_ID}`, flags: FLAG_UP | FLAG_UV };
const PHONE = "+2348012345678";
const AMOUNT = 2n * ONE_USDC;

interface Wallet { passkey: SoftwarePasskey; credentialId: Buffer; signer: xdr.ScVal; address: string }

let net: Network;
let relayKey: Keypair;
let relay: Relay;
let sac: string;
let failures = 0;

const log = (message: string, detail?: unknown): void => console.log(detail === undefined ? message : `${message} ${JSON.stringify(detail)}`);
function check(ok: boolean, what: string, detail?: unknown): void {
  if (!ok) failures += 1;
  log(`[${ok ? "OK  " : "FAIL"}] ${what}`, ok ? undefined : detail);
}

async function call(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await relay.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

const balance = (address: string): Promise<bigint> => sacBalance(net, sac, Address.fromString(address), relayKey);

async function newWallet(verifier: string, fund: bigint): Promise<Wallet> {
  const passkey = generateSoftwarePasskey();
  const credentialId = randomBytes(16);
  const signer = externalSignerScVal(verifier, webAuthnKeyData(passkey.publicKey65, credentialId));
  const deployed = await call("POST", "/v1/accounts/deploy", { credentialId: credentialId.toString("hex"), publicKey: passkey.publicKey65.toString("hex"), idempotencyKey: `deploy-${randomBytes(6).toString("hex")}` });
  if (deployed.status !== 200) throw new Error(`deploy failed: ${JSON.stringify(deployed.body)}`);
  const address = deployed.body.address as string;
  if (fund > 0n) {
    await invokeSoroban(net, relayKey, Operation.invokeContractFunction({
      contract: sac, function: "transfer",
      args: [new Address(relayKey.publicKey()).toScVal(), Address.fromString(address).toScVal(), nativeToScVal(fund, { type: "i128" })],
    }));
  }
  return { passkey, credentialId, signer, address };
}

/** What the app does: sign the prepared entry with the passkey (here a software one) and submit it. */
async function signAndSubmit(w: Wallet, route: "claims" | "hiys", prepared: { preparedId: string; authEntryXdr: string }): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const expiration = (await net.rpc.getLatestLedger()).sequence + 200;
  const signed = signAuthEntry({
    entry: entryFromBase64(prepared.authEntryXdr), networkPassphrase: net.passphrase, signatureExpirationLedger: expiration,
    signer: w.signer, privateKey: w.passkey.privateKey, assertion: ASSERTION,
  });
  return call("POST", `/v1/${route}/submit`, { preparedId: prepared.preparedId, signedAuthEntryXdr: entryToBase64(signed.signedEntry), signatureExpirationLedger: expiration });
}


const ASK_AMOUNT = 3n * ONE_USDC;

function signedFields(w: Wallet, action: SignedAction, subject: string): object {
  const nonce = randomBytes(12).toString("hex");
  const expiresAt = Math.floor(Date.now() / 1000) + 120;
  const challenge = base64UrlNoPad(sha256(Buffer.from(signedMessage(action, w.address, subject, nonce, expiresAt))));
  const a = buildAssertion(w.passkey.privateKey, challenge, { rpId: RP_ID, origin: `https://${RP_ID}`, flags: UP | UV });
  return {
    address: w.address, publicKey: w.passkey.publicKey65.toString("hex"), credentialId: w.credentialId.toString("hex"), nonce, expiresAt,
    assertion: { authenticatorData: a.authenticatorData.toString("base64"), clientDataJson: Buffer.from(a.clientDataJson).toString("base64"), signature: a.signature.toString("base64") },
  };
}

async function authed(method: "GET" | "POST" | "DELETE", url: string, token: string, body?: unknown): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await relay.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function openSession(w: Wallet): Promise<string> {
  const r = await call("POST", "/v1/session", signedFields(w, "session.open", "session"));
  if (r.status !== 200) throw new Error(`session failed: ${JSON.stringify(r.body)}`);
  return r.body.token as string;
}

async function prepareHiy(from: Wallet, to: string, amount: bigint, askId: string): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return call("POST", "/v1/hiys/prepare", { from: from.address, to, amount: amount.toString(), askId, reason: "paying your ask", idempotencyKey: `d-${randomBytes(8).toString("hex")}` });
}

async function main(): Promise<void> {
  loadEnv();
  net = connect();
  relayKey = relayKeypair();
  const deployments = readDeployments();
  sac = circleTestnetUsdc().contractId(net.passphrase);
  const config = loadConfig({ NODE_ENV: "development", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:", REFUND_JOB_INTERVAL_SECONDS: "3600" });
  relay = createRelay({ config, net, relay: relayKey, deployments, usdcSac: sac });
  try {
    const verifier = deployments.contracts.webauthnVerifier.id;
    const a = await newWallet(verifier, 5n * ONE_USDC);
    const b = await newWallet(verifier, 0n);
    log("accounts", { payerA: a.address, askerB: b.address });
    const tokenA = await openSession(a);
    const tokenB = await openSession(b);
    check(tokenA.length === 64 && tokenB.length === 64, "1. both wallets opened a session with one passkey signature each");
    check((await call("GET", "/v1/asks")).status === 401, "1. without a session the asks are closed");

    const made = await authed("POST", "/v1/asks", tokenB, { to: a.address, amount: ASK_AMOUNT.toString(), reason: "dinner", idempotencyKey: `ask-${randomBytes(6).toString("hex")}` });
    check(made.status === 200 && made.body.state === "open", "2. B asks A for 3 test USDC", made.body);
    const askId = made.body.id as string;
    log("ask", askId);
    check((await authed("GET", "/v1/asks", tokenA)).body.asks[0]?.id === askId, "2. A sees the ask");
    const wrongAmount = await prepareHiy(a, b.address, ONE_USDC, askId);
    check(wrongAmount.status >= 400, "2. a hiy of another amount is refused for this ask", wrongAmount.body);
    const wrongTo = await prepareHiy(a, a.address === b.address ? a.address : (await newWallet(verifier, 0n)).address, ASK_AMOUNT, askId);
    check(wrongTo.status >= 400, "2. a hiy to anyone but B is refused for this ask", wrongTo.body);

    const prepared = await prepareHiy(a, b.address, ASK_AMOUNT, askId);
    if (prepared.status !== 200) throw new Error(`prepare failed: ${JSON.stringify(prepared.body)}`);
    const sent = await signAndSubmit(a, "hiys", prepared.body);
    check(sent.status === 200 && sent.body.status === "success", "3. A pays the ask with one transfer signed with A's passkey", sent.body);
    log("ask payment transaction", sent.body?.txHash);
    const after = await authed("GET", "/v1/asks", tokenB);
    check(after.body.asks[0]?.state === "paid" && after.body.asks[0]?.paidTxHash === sent.body?.txHash, "3. the ask turned paid, with that transaction", after.body);
    check((await balance(b.address)) === ASK_AMOUNT, "3. B holds 3 USDC on testnet");

    const again = await prepareHiy(a, b.address, ASK_AMOUNT, askId);
    check(again.status === 409, "4. a paid ask cannot be paid twice", again.body);
    check((await authed("DELETE", "/v1/session", tokenB)).status === 200, "4. B signs out");
    check((await authed("GET", "/v1/asks", tokenB)).status === 401, "4. the old token is refused");
  } finally {
    await relay.close();
  }
  log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`[FATAL] ${describeError(e)}`);
  process.exitCode = 1;
});
