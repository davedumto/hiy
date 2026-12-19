/**
 * End to end on testnet, through the real relay code (in process, in-memory database):
 *   two software-passkey smart accounts A and B (B stands in for a second Hiy user)
 *   1. A pays B through the escrow (known recipient); B accepts with B's own passkey           -> balances move
 *   2. A pays B; B declines                                                                    -> money back to A
 *   3. A pays a phone number; the phone code is read from the development file; the attestation claims it for B
 *   4. a claim with another account's address, and a replayed attestation, are rejected by the contract
 *   5. an early refund is rejected by the contract (the 24 hour expiry cannot be waited out here; the contract's own
 *      tests and the relay's fake-chain tests cover refund after expiry)
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET, RELAY_ATTESTER_SECRET) and a deployed escrow (`npm run deploy:escrow`).
 * The relay account must hold testnet USDC. Prints public data only.
 *
 * Run: cd relay && npm run e2e:escrow
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Address, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { readDeployments } from "../src/deployments.js";
import { entryFromBase64, entryToBase64 } from "../src/entries.js";
import { FLAG_UP, FLAG_UV, externalSignerScVal, generateSoftwarePasskey, signAuthEntry, webAuthnKeyData, type SoftwarePasskey } from "../src/smartAccount.js";
import { circleTestnetUsdc, connect, describeError, invokeSoroban, loadEnv, relayKeypair, sacBalance, type Network } from "../src/stellar.js";
import { loadConfig } from "../src/server/config.js";
import { createRelay, type Relay } from "../src/server/relay.js";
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
async function signAndSubmit(w: Wallet, route: "claims", prepared: { preparedId: string; authEntryXdr: string }): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const expiration = (await net.rpc.getLatestLedger()).sequence + 200;
  const signed = signAuthEntry({
    entry: entryFromBase64(prepared.authEntryXdr), networkPassphrase: net.passphrase, signatureExpirationLedger: expiration,
    signer: w.signer, privateKey: w.passkey.privateKey, assertion: ASSERTION,
  });
  return call("POST", `/v1/${route}/submit`, { preparedId: prepared.preparedId, signedAuthEntryXdr: entryToBase64(signed.signedEntry), signatureExpirationLedger: expiration });
}

async function createClaim(from: Wallet, to: { recipient: string } | { phone: string }, amount = AMOUNT): Promise<{ claimId: string; submit: { status: number; body: any } }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const claimId = randomBytes(32).toString("hex");
  const prepare = await call("POST", "/v1/claims/prepare", { kind: "create", account: from.address, claimId, amount: amount.toString(), reason: "e2e", idempotencyKey: `c-${claimId.slice(0, 12)}`, ...to });
  if (prepare.status !== 200) throw new Error(`create prepare failed: ${JSON.stringify(prepare.body)}`);
  return { claimId, submit: await signAndSubmit(from, "claims", prepare.body) };
}

async function settle(kind: "accept" | "decline", w: Wallet, claimId: string): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const prepare = await call("POST", "/v1/claims/prepare", { kind, account: w.address, claimId, idempotencyKey: `${kind}-${claimId.slice(0, 12)}` });
  if (prepare.status !== 200) return prepare;
  return signAndSubmit(w, "claims", prepare.body);
}

async function main(): Promise<void> {
  loadEnv();
  net = connect();
  relayKey = relayKeypair();
  const deployments = readDeployments();
  if (!deployments.contracts.escrow) throw new Error("no escrow in deployments. Run: npm run deploy:escrow");
  const attesterSecret = process.env["RELAY_ATTESTER_SECRET"];
  if (!attesterSecret) throw new Error("RELAY_ATTESTER_SECRET is not set. Run: npm run deploy:escrow");
  sac = circleTestnetUsdc().contractId(net.passphrase);
  const otpPath = join(mkdtempSync(join(tmpdir(), "hiy-e2e-")), "otp.log");
  const config = loadConfig({ NODE_ENV: "development", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:", HIY_DEV_OTP: "true", HIY_DEV_OTP_PATH: otpPath, REFUND_JOB_INTERVAL_SECONDS: "3600" });
  relay = createRelay({ config, net, relay: relayKey, deployments, usdcSac: sac, attester: Keypair.fromSecret(attesterSecret) });
  const escrow = deployments.contracts.escrow.id;
  log("setup", { escrow, usdcSac: sac, relay: relayKey.publicKey() });

  try {
    const a = await newWallet(deployments.contracts.webauthnVerifier.id, 10n * ONE_USDC);
    const b = await newWallet(deployments.contracts.webauthnVerifier.id, 0n);
    log("accounts", { A: a.address, B: b.address });
    const a0 = await balance(a.address);
    check(a0 === 10n * ONE_USDC, "A holds 10 USDC", { a0 });

    // 1. known recipient, accept
    const one = await createClaim(a, { recipient: b.address });
    check(one.submit.status === 200 && one.submit.body.status === "success", "1. create claim for B (A's passkey signs the escrow call and the USDC sub-transfer)", one.submit.body);
    check((await balance(a.address)) === a0 - AMOUNT && (await balance(escrow)) === AMOUNT, "1. A's balance dropped and the escrow holds the amount");
    const view1 = await call("GET", `/v1/claims/${one.claimId}`);
    check(view1.body?.state === "open" && view1.body.expiresAt - view1.body.createdAt === 86_400, "1. the claim is open with a 24 hour expiry", view1.body);
    const early = await call("POST", "/v1/claims/refund", { claimId: one.claimId, idempotencyKey: `refund-early-${one.claimId.slice(0, 8)}` });
    check(early.status === 409, "5. an early refund is refused before any transaction", early.body);
    const claimed = await settle("accept", b, one.claimId);
    check(claimed.status === 200 && claimed.body.status === "success", "1. B accepts with B's own passkey", claimed.body);
    check((await balance(b.address)) === AMOUNT, "1. B received the amount");
    check((await call("GET", `/v1/claims/${one.claimId}`)).body?.state === "accepted", "1. the claim is claimed");
    const again = await settle("accept", b, one.claimId);
    check(again.status === 409, "1. a second claim is refused", again.body);

    // 2. known recipient, decline
    const aBefore2 = await balance(a.address);
    const two = await createClaim(a, { recipient: b.address });
    check(two.submit.status === 200, "2. create a second claim for B", two.submit.body);
    const declined = await settle("decline", b, two.claimId);
    check(declined.status === 200 && declined.body.status === "success", "2. B declines", declined.body);
    check((await balance(a.address)) === aBefore2, "2. the money is back with A", { now: String(await balance(a.address)), expected: String(aBefore2) });

    // 3. phone claim, attested claim
    const three = await createClaim(a, { phone: PHONE });
    check(three.submit.status === 200 && three.submit.body.status === "success", "3. create a phone claim", three.submit.body);
    const started = await call("POST", "/v1/phone/start", { claimId: three.claimId, phone: PHONE });
    check(started.status === 200, "3. the phone code is requested", started.body);
    const lines = readFileSync(otpPath, "utf8").trim().split("\n");
    const code = (JSON.parse(lines[lines.length - 1]!) as { code: string }).code;
    const wrong = await call("POST", "/v1/phone/verify", { claimId: three.claimId, phone: PHONE, code: code === "000000" ? "000001" : "000000", recipient: b.address, op: "accept" });
    check(wrong.status === 403, "3. a wrong code is refused", wrong.body);
    const verified = await call("POST", "/v1/phone/verify", { claimId: three.claimId, phone: PHONE, code, recipient: b.address, op: "accept" });
    check(verified.status === 200, "3. the right code gives an attestation", { status: verified.status });
    const thief = (await newWallet(deployments.contracts.webauthnVerifier.id, 0n)).address;
    const stolen = await call("POST", "/v1/claims/accept", { claimId: three.claimId, recipient: thief, op: "accept", attestation: verified.body.attestation, validUntil: verified.body.validUntil, idempotencyKey: `steal-${three.claimId.slice(0, 8)}` });
    check(stolen.status >= 400 && (await balance(thief)) === 0n, "4. the attestation does not work for another address (the contract checks the signature)", stolen.body);
    const bBefore = await balance(b.address);
    const claim3 = await call("POST", "/v1/claims/accept", { claimId: three.claimId, recipient: b.address, op: "accept", attestation: verified.body.attestation, validUntil: verified.body.validUntil, idempotencyKey: `claim-${three.claimId.slice(0, 8)}` });
    check(claim3.status === 200 && claim3.body.status === "success", "3. the attested claim lands", claim3.body);
    check((await balance(b.address)) === bBefore + AMOUNT, "3. B received the phone payment");
    const replay = await call("POST", "/v1/claims/accept", { claimId: three.claimId, recipient: b.address, op: "accept", attestation: verified.body.attestation, validUntil: verified.body.validUntil, idempotencyKey: `claim2-${three.claimId.slice(0, 8)}` });
    check(replay.status === 409, "4. replaying the attestation does not pay twice", replay.body);

    const sponsored = relay.store.listSponsored(50).map((r) => r.kind).sort();
    log("sponsored transactions (relay paid the fees)", sponsored);
    check(sponsored.filter((k) => k === "create").length === 3 && sponsored.includes("accept") && sponsored.includes("decline"), "the relay logged create, claim and decline as sponsored");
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
