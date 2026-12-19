/**
 * What the live testnet scripts share: a relay in process (in-memory database), wallets with software passkeys that are deployed and
 * funded, the app's own signing of a prepared entry, signed requests and sessions, and the pass/fail printing.
 */
import { randomBytes } from "node:crypto";
import { Address, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { readDeployments, type Deployments } from "../../src/deployments.js";
import { entryFromBase64, entryToBase64 } from "../../src/entries.js";
import {
  FLAG_UP, FLAG_UV, base64UrlNoPad, buildAssertion, externalSignerScVal, generateSoftwarePasskey, sha256, signAuthEntry, webAuthnKeyData, type SoftwarePasskey,
} from "../../src/smartAccount.js";
import { circleTestnetUsdc, connect, describeError, invokeSoroban, loadEnv, relayKeypair, sacBalance, type Network } from "../../src/stellar.js";
import { loadConfig } from "../../src/server/config.js";
import { senderKeypairs } from "../../src/server/senders.js";
import { createRelay, type Relay } from "../../src/server/relay.js";
import { signedMessage, type SignedAction } from "../../src/server/signedRequest.js";

export const RP_ID = process.env["RP_ID"] ?? "rp.hiy.invalid";
const ASSERTION = { rpId: RP_ID, origin: `https://${RP_ID}`, flags: FLAG_UP | FLAG_UV };

export interface Wallet { passkey: SoftwarePasskey; credentialId: Buffer; signer: xdr.ScVal; address: string }
export interface Reply { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any

export interface E2E {
  net: Network;
  relayKey: Keypair;
  relay: Relay;
  deployments: Deployments;
  sac: string;
  log: (message: string, detail?: unknown) => void;
  check: (ok: boolean, what: string, detail?: unknown) => void;
  call: (method: "GET" | "POST" | "DELETE", url: string, body?: unknown, headers?: Record<string, string>) => Promise<Reply>;
  /** A raw request (for binary bodies and answers). */
  raw: (method: "GET" | "POST", url: string, headers: Record<string, string>, payload?: Buffer) => Promise<{ status: number; body: Buffer; text: string }>;
  balance: (address: string) => Promise<bigint>;
  newWallet: (fund: bigint) => Promise<Wallet>;
  /** What the app does: sign the prepared entry with the passkey and submit it. */
  signAndSubmit: (w: Wallet, route: "claims" | "hiys", prepared: { preparedId: string; authEntryXdr: string }) => Promise<Reply>;
  /** One passkey signature in, a bearer token out. */
  openSession: (w: Wallet) => Promise<string>;
  bearer: (token: string) => Record<string, string>;
  finish: () => Promise<void>;
}

/** Runs `body` against a fresh in-process relay on testnet, then prints the verdict and sets the exit code. */
export async function runE2E(env: Record<string, string>, body: (e: E2E) => Promise<void>): Promise<void> {
  let failures = 0;
  const log = (message: string, detail?: unknown): void => console.log(detail === undefined ? message : `${message} ${JSON.stringify(detail)}`);
  const check = (ok: boolean, what: string, detail?: unknown): void => {
    if (!ok) failures += 1;
    log(`[${ok ? "OK  " : "FAIL"}] ${what}`, ok ? undefined : detail);
  };
  try {
    loadEnv();
    const net = connect();
    const relayKey = relayKeypair();
    const deployments = readDeployments();
    const sac = circleTestnetUsdc().contractId(net.passphrase);
    const config = loadConfig({ NODE_ENV: "development", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:", REFUND_JOB_INTERVAL_SECONDS: "3600", ...env });
    const relay = createRelay({ config, net, relay: relayKey, deployments, usdcSac: sac, senders: senderKeypairs(process.env, (secret) => Keypair.fromSecret(secret)) });
    const parse = (text: string): any => (text ? JSON.parse(text) : undefined); // eslint-disable-line @typescript-eslint/no-explicit-any
    // With HIY_RELAY_URL set the same checks run over https against a hosted relay instead of an in-process one.
    const remote = process.env["HIY_RELAY_URL"]?.replace(/\/$/, "");
    const call: E2E["call"] = async (method, url, payload, headers = {}) => {
      if (remote) {
        const res = await fetch(remote + url, { method, headers: { ...(payload === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
        return { status: res.status, body: parse(await res.text()) };
      }
      const res = await relay.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
      return { status: res.statusCode, body: parse(res.body) };
    };
    const raw: E2E["raw"] = async (method, url, headers, payload) => {
      if (remote) {
        const res = await fetch(remote + url, { method, headers, ...(payload === undefined ? {} : { body: new Uint8Array(payload) }) });
        const body = Buffer.from(await res.arrayBuffer());
        return { status: res.status, body, text: body.toString("utf8") };
      }
      const res = await relay.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
      return { status: res.statusCode, body: res.rawPayload, text: res.body };
    };
    const balance: E2E["balance"] = (address) => sacBalance(net, sac, Address.fromString(address), relayKey);
    const newWallet: E2E["newWallet"] = async (fund) => {
      const passkey = generateSoftwarePasskey();
      const credentialId = randomBytes(16);
      const signer = externalSignerScVal(deployments.contracts.webauthnVerifier.id, webAuthnKeyData(passkey.publicKey65, credentialId));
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
    };
    const signAndSubmit: E2E["signAndSubmit"] = async (w, route, prepared) => {
      const expiration = (await net.rpc.getLatestLedger()).sequence + 200;
      const signed = signAuthEntry({
        entry: entryFromBase64(prepared.authEntryXdr), networkPassphrase: net.passphrase, signatureExpirationLedger: expiration,
        signer: w.signer, privateKey: w.passkey.privateKey, assertion: ASSERTION,
      });
      return call("POST", `/v1/${route}/submit`, { preparedId: prepared.preparedId, signedAuthEntryXdr: entryToBase64(signed.signedEntry), signatureExpirationLedger: expiration });
    };
    const openSession: E2E["openSession"] = async (w) => {
      const nonce = randomBytes(12).toString("hex");
      const expiresAt = Math.floor(Date.now() / 1000) + 120;
      const challenge = base64UrlNoPad(sha256(Buffer.from(signedMessage("session.open" satisfies SignedAction, w.address, "session", nonce, expiresAt))));
      const a = buildAssertion(w.passkey.privateKey, challenge, ASSERTION);
      const r = await call("POST", "/v1/session", {
        address: w.address, publicKey: w.passkey.publicKey65.toString("hex"), credentialId: w.credentialId.toString("hex"), nonce, expiresAt,
        assertion: { authenticatorData: a.authenticatorData.toString("base64"), clientDataJson: Buffer.from(a.clientDataJson).toString("base64"), signature: a.signature.toString("base64") },
      });
      if (r.status !== 200) throw new Error(`session failed: ${JSON.stringify(r.body)}`);
      return r.body.token as string;
    };
    const e: E2E = {
      net, relayKey, relay, deployments, sac, log, check, call, raw, balance, newWallet, signAndSubmit, openSession,
      bearer: (token) => ({ authorization: `Bearer ${token}` }), finish: () => relay.close(),
    };
    try {
      await body(e);
    } finally {
      await relay.close();
    }
  } catch (error) {
    failures += 1;
    console.error(`[FATAL] ${describeError(error)}`);
  }
  log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}
