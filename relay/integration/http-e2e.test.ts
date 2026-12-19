/**
 * End to end through the relay's HTTP API on testnet, with a SOFTWARE P-256 key standing in for the
 * passkey. The same flow as scripts/e2e-smart-account.ts, but every step the app would take goes
 * through /v1 over a real socket, so the relay builds, simulates, checks and submits.
 *
 * Run:  cd relay && npm run test:integration
 * Needs the network, relay/.env (RELAY_SOURCE_SECRET, funded), and the contracts deployed.
 * Public data only is printed or written (docs/relay-v1-testnet-run.json).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { readDeployments, type Deployments } from "../src/deployments.js";
import { entryFromBase64, entryToBase64 } from "../src/entries.js";
import {
  FLAG_UP, externalSignerScVal, generateSoftwarePasskey, inspectEntry, signAuthEntry, webAuthnKeyData,
  withExpirationAndSignature, type AssertionOptions, type SoftwarePasskey,
} from "../src/smartAccount.js";
import { ONE_USDC } from "../src/usdc.js";
import { circleTestnetUsdc, connect, contractInstanceExists, ensureTrustline, friendbotFund, invokeSoroban, jsonReplacer, loadEnv, relayKeypair, sacBalance, type Network } from "../src/stellar.js";
import { loadConfig } from "../src/server/config.js";
import { createRelay, type Relay } from "../src/server/relay.js";
import { callOperation, i128ScVal } from "../src/server/transfer.js";

const RESULTS_PATH = fileURLToPath(new URL("../../docs/relay-v1-testnet-run.json", import.meta.url));

const RP_ID = "rp.hiy.invalid"; // placeholder relying party (D-007); the verifier does not check it (D-020)
const ASSERTION: AssertionOptions = { rpId: RP_ID, origin: `https://${RP_ID}` };
const FUND = 10n * ONE_USDC;
const TRANSFER = 25_000_000n; // 2.5 USDC
const TAMPERED = 26_000_000n; // 2.6 USDC
const EXPIRY_AHEAD = 100; // ledgers after the prepare's latestLedger, as the app does

interface Reply { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
interface CaseRecord {
  id: string;
  description: string;
  rejected: boolean;
  /** Where the request was stopped: the relay's own checks, the enforcing simulation, or on chain. */
  where: "relay" | "simulation" | "chain" | "accepted";
  httpStatus: number;
  code?: string;
  message?: string;
  cause?: string;
  txHash?: string;
}

describe("relay v1 over HTTP on testnet", { concurrency: false }, () => {
  let net: Network;
  let relayKey: Keypair;
  let dep: Deployments;
  let sac: string;
  let server: Relay;
  let baseUrl: string;

  const passkey: SoftwarePasskey = generateSoftwarePasskey();
  const credentialId = randomBytes(16);
  const credentialIdHex = credentialId.toString("hex");
  const publicKeyHex = passkey.publicKey65.toString("hex");
  const recipient = Keypair.random();
  const attacker = generateSoftwarePasskey();

  let account = "";
  let signer: xdr.ScVal;
  let deployTxHash = "";
  let mainTxHash = "";
  let mainSigned: ReturnType<typeof signAuthEntry>;
  const cases: CaseRecord[] = [];
  const log = (msg: string, detail?: unknown): void => console.log(detail === undefined ? msg : `${msg} ${JSON.stringify(detail, jsonReplacer)}`);

  async function api(method: "GET" | "POST", path: string, body?: unknown): Promise<Reply> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }

  const prepare = async (amount: bigint, to: string = recipient.publicKey(), from: string = account): Promise<{ reply: Reply; preparedId: string; entry: xdr.SorobanAuthorizationEntry }> => {
    const reply = await api("POST", "/v1/transfers/prepare", { from, to, amount: amount.toString(), idempotencyKey: `it-${randomBytes(8).toString("hex")}` });
    assert.equal(reply.status, 200, `prepare: ${JSON.stringify(reply.body)}`);
    return { reply, preparedId: reply.body.preparedId, entry: entryFromBase64(reply.body.authEntryXdr) };
  };

  const expiryFor = (p: { reply: Reply }): number => p.reply.body.latestLedger + EXPIRY_AHEAD;

  const signAs = (p: { reply: Reply; entry: xdr.SorobanAuthorizationEntry }, key: SoftwarePasskey, signerScVal: xdr.ScVal = signer, assertion: AssertionOptions = ASSERTION) =>
    signAuthEntry({ entry: p.entry, networkPassphrase: net.passphrase, signatureExpirationLedger: expiryFor(p), signer: signerScVal, privateKey: key.privateKey, assertion });

  const submit = (preparedId: string, signedEntry: xdr.SorobanAuthorizationEntry, expiration: number): Promise<Reply> =>
    api("POST", "/v1/transfers/submit", { preparedId, signedAuthEntryXdr: entryToBase64(signedEntry), signatureExpirationLedger: expiration });

  const signatureOf = (entry: xdr.SorobanAuthorizationEntry): xdr.ScVal => {
    const c = entry.credentials;
    if (c.type === "sorobanCredentialsAddressV2") return c.addressV2.signature;
    throw new Error(`expected v2 credentials, got ${c.type}`);
  };

  /** Submits, asserts the request was rejected with `code`, and records where and why. */
  async function expectRejected(id: string, description: string, preparedId: string, signed: xdr.SorobanAuthorizationEntry, expiration: number, code: string, where: CaseRecord["where"], causePattern?: RegExp): Promise<Reply> {
    const before = await sacBalance(net, sac, new Address(account), relayKey);
    const reply = await submit(preparedId, signed, expiration);
    const record: CaseRecord = {
      id, description, rejected: reply.status >= 400, where: reply.status >= 400 ? where : "accepted", httpStatus: reply.status,
      ...(reply.body?.error ? { code: reply.body.error.code, message: reply.body.error.message, ...(reply.body.error.cause ? { cause: reply.body.error.cause } : {}) } : {}),
    };
    cases.push(record);
    log(`[${record.rejected ? "REJECTED" : "ACCEPTED"}] ${id}: ${description}`, { httpStatus: record.httpStatus, code: record.code, where: record.where, cause: record.cause?.slice(0, 220) });
    assert.equal(reply.status >= 400, true, `${id} must be rejected`);
    assert.equal(reply.body.error.code, code, `${id}: ${JSON.stringify(reply.body)}`);
    if (causePattern) assert.match(reply.body.error.cause ?? "", causePattern, `${id}: cause text`);
    const status = await api("GET", `/v1/transfers/${preparedId}`);
    assert.equal(status.body.status, "prepared", `${id}: a rejected submission must not consume the prepared transfer`);
    assert.equal(await sacBalance(net, sac, new Address(account), relayKey), before, `${id}: no money moved`);
    return reply;
  }

  before(async () => {
    loadEnv();
    net = connect();
    relayKey = relayKeypair();
    dep = readDeployments();
    sac = circleTestnetUsdc().contractId(net.passphrase);
    for (const [name, id] of [["verifier", dep.contracts.webauthnVerifier.id], ["factory", dep.contracts.accountFactory.id]] as const) {
      assert.equal(await contractInstanceExists(net, Address.fromString(id)), true, `${name} ${id} is not on chain. Run: npm run deploy:contracts -- --force`);
    }
    const relayBalance = await sacBalance(net, sac, new Address(relayKey.publicKey()), relayKey);
    assert.ok(relayBalance >= FUND, `the relay holds ${relayBalance} base units; needs ${FUND}. Run: npm run setup:relay-account`);

    signer = externalSignerScVal(dep.contracts.webauthnVerifier.id, webAuthnKeyData(passkey.publicKey65, credentialId));
    const config = loadConfig({ NODE_ENV: "test", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:", RATE_LIMIT_PER_IP: "100000", RATE_LIMIT_PER_ACCOUNT: "100000", SUBMIT_POLL_SECONDS: "45", PORT: "0" });
    server = createRelay({ config, net, relay: relayKey, deployments: dep, usdcSac: sac, logger: false });
    await server.app.listen({ host: "127.0.0.1", port: 0 });
    const address = server.app.server.address();
    assert.ok(address && typeof address === "object");
    baseUrl = `http://127.0.0.1:${address.port}`;
    log("relay under test", { baseUrl, relay: relayKey.publicKey(), factory: dep.contracts.accountFactory.id, verifier: dep.contracts.webauthnVerifier.id, usdcSac: sac });
  });

  after(async () => {
    await server?.close();
    mkdirSync(dirname(RESULTS_PATH), { recursive: true });
    writeFileSync(
      RESULTS_PATH,
      `${JSON.stringify({ description: "Output of `npm run test:integration` (relay/integration/http-e2e.test.ts). Testnet, software passkey. Public data only.", network: net?.passphrase, account, deployTxHash, transferTxHash: mainTxHash, recipient: recipient.publicKey(), cases }, null, 2)}\n`,
    );
  });

  it("1. /accounts/predict returns the account address, and the same one again", async () => {
    const a = await api("POST", "/v1/accounts/predict", { credentialId: credentialIdHex, publicKey: publicKeyHex });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await api("POST", "/v1/accounts/predict", { credentialId: credentialIdHex, publicKey: publicKeyHex });
    assert.deepEqual(b.body, a.body);
    account = a.body.address;
    assert.equal(await contractInstanceExists(net, Address.fromString(account)), false, "not deployed yet");
    log("1. predicted", { account });
  });

  it("2. the predicted address can receive USDC before it is deployed", async () => {
    await invokeSoroban(net, relayKey, callOperation(sac, "transfer", [new Address(relayKey.publicKey()).toScVal(), new Address(account).toScVal(), i128ScVal(FUND)]));
    assert.equal(await sacBalance(net, sac, new Address(account), relayKey), FUND);
    assert.equal(await contractInstanceExists(net, Address.fromString(account)), false);
  });

  it("3. /prepare is refused for an account that is not deployed yet (policy)", async () => {
    const reply = await api("POST", "/v1/transfers/prepare", { from: account, to: recipient.publicKey(), amount: "1", idempotencyKey: `it-${randomBytes(8).toString("hex")}` });
    assert.equal(reply.status, 403, JSON.stringify(reply.body));
    assert.equal(reply.body.error.code, "policy_denied");
  });

  it("4. /deploy deploys through the factory; the same key again sends nothing", async () => {
    const body = { credentialId: credentialIdHex, publicKey: publicKeyHex, idempotencyKey: `deploy-${randomBytes(8).toString("hex")}` };
    const first = await api("POST", "/v1/accounts/deploy", body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.address, account);
    assert.match(first.body.txHash, /^[0-9a-f]{64}$/);
    deployTxHash = first.body.txHash;
    assert.equal(await contractInstanceExists(net, Address.fromString(account)), true);
    assert.equal(await sacBalance(net, sac, new Address(account), relayKey), FUND, "balance survives deployment");

    const again = await api("POST", "/v1/accounts/deploy", body);
    assert.deepEqual(again.body, first.body);
    const otherKey = await api("POST", "/v1/accounts/deploy", { ...body, idempotencyKey: `deploy-${randomBytes(8).toString("hex")}` });
    assert.deepEqual(otherKey.body, first.body, "another key for the same passkey answers with the original deployment");
    const conflict = await api("POST", "/v1/accounts/deploy", { ...body, credentialId: randomBytes(16).toString("hex") });
    assert.equal(conflict.status, 409);
    log("4. deployed", { account, txHash: deployTxHash });
  });

  it("5. a fresh recipient with a USDC trustline", async () => {
    await friendbotFund(net, recipient.publicKey());
    await ensureTrustline(net, recipient, circleTestnetUsdc());
    assert.equal(await sacBalance(net, sac, new Address(recipient.publicKey()), relayKey), 0n);
  });

  it("6. /prepare, sign locally, /submit: the transfer lands and balances move", async () => {
    const p = await prepare(TRANSFER);
    assert.equal(p.reply.body.networkPassphrase, net.passphrase);
    assert.equal(inspectEntry(p.entry).version, "v2");
    const again = await api("POST", "/v1/transfers/prepare", { from: account, to: recipient.publicKey(), amount: TRANSFER.toString(), idempotencyKey: "idem" });
    const replay = await api("POST", "/v1/transfers/prepare", { from: account, to: recipient.publicKey(), amount: TRANSFER.toString(), idempotencyKey: "idem" });
    assert.deepEqual(replay.body, again.body, "prepare is idempotent");
    const conflict = await api("POST", "/v1/transfers/prepare", { from: account, to: recipient.publicKey(), amount: (TRANSFER + 1n).toString(), idempotencyKey: "idem" });
    assert.equal(conflict.status, 409);

    mainSigned = signAs(p, passkey);
    const expiration = expiryFor(p);
    const reply = await submit(p.preparedId, mainSigned.signedEntry, expiration);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.status, "success");
    mainTxHash = reply.body.txHash;
    assert.match(mainTxHash, /^[0-9a-f]{64}$/);

    assert.equal(await sacBalance(net, sac, new Address(recipient.publicKey()), relayKey), TRANSFER);
    assert.equal(await sacBalance(net, sac, new Address(account), relayKey), FUND - TRANSFER);
    cases.push({ id: "main", description: "valid passkey-signed 2.5 USDC transfer through /prepare and /submit", rejected: false, where: "accepted", httpStatus: 200, txHash: mainTxHash });
    log("6. transfer", { txHash: mainTxHash, recipientBaseUnits: TRANSFER, senderBaseUnits: FUND - TRANSFER });

    const status = await api("GET", `/v1/transfers/${p.preparedId}`);
    assert.deepEqual(status.body, { preparedId: p.preparedId, status: "success", txHash: mainTxHash });

    const resubmit = await submit(p.preparedId, mainSigned.signedEntry, expiration);
    assert.deepEqual(resubmit.body, reply.body, "submitting the same entry again returns the stored result");
    assert.equal(await sacBalance(net, sac, new Address(recipient.publicKey()), relayKey), TRANSFER, "and moves no money a second time");

    const other = signAs(p, passkey);
    const different = await submit(p.preparedId, other.signedEntry, expiration);
    assert.equal(different.status, 409, "a different entry for an already-sent transfer");
  });

  describe("negative cases, all through /submit", () => {
    it("a) the signed entry of a finished transfer, submitted for a new identical transfer (replay)", async () => {
      const p2 = await prepare(TRANSFER);
      await expectRejected("a", "signed entry of an earlier transfer presented for a new, identical transfer", p2.preparedId, mainSigned.signedEntry, mainSigned.steps.signatureExpirationLedger, "entry_mismatch", "relay");
      const last = cases[cases.length - 1]!;
      assert.match(last.message ?? "", /nonce/);
    });

    it("a2) the earlier signature transplanted into the new transfer's own entry (passes the relay's equality check)", async () => {
      const p2 = await prepare(TRANSFER);
      const expiration = mainSigned.steps.signatureExpirationLedger;
      const transplanted = withExpirationAndSignature(p2.entry, expiration, signatureOf(mainSigned.signedEntry));
      await expectRejected("a2", "signature of an earlier transfer transplanted into a new transfer's entry", p2.preparedId, transplanted, expiration, "simulation_failed", "simulation", /#3114|ChallengeInvalid/);
    });

    it("b) a valid signature in its high-S form", async () => {
      const p = await prepare(TRANSFER);
      const highS = signAs(p, passkey, signer, { ...ASSERTION, highS: true });
      await expectRejected("b", "valid signature in its high-S form", p.preparedId, highS.signedEntry, expiryFor(p), "simulation_failed", "simulation", /low form|InvalidInput|crypto/i);
    });

    it("c) the amount changed after signing (the signed entry's invocation replaced by a 2.6 USDC one)", async () => {
      const real = await prepare(TRANSFER);
      const bigger = await prepare(TAMPERED);
      const signed = signAs(real, passkey);
      const tampered = new xdr.SorobanAuthorizationEntry({ credentials: signed.signedEntry.credentials, rootInvocation: bigger.entry.rootInvocation });
      const r = await expectRejected("c", "valid signature for 2.5 USDC, invocation changed to 2.6 USDC after signing", real.preparedId, tampered, expiryFor(real), "entry_mismatch", "relay");
      assert.match(r.body.error.message, /rootInvocation/);
    });

    it("c2) a signature for 2.5 USDC placed into the prepared 2.6 USDC entry", async () => {
      const real = await prepare(TRANSFER);
      const bigger = await prepare(TAMPERED);
      const signed = signAs(real, passkey);
      const expiration = expiryFor(real);
      const transplanted = withExpirationAndSignature(bigger.entry, expiration, signatureOf(signed.signedEntry));
      await expectRejected("c2", "signature made for 2.5 USDC placed into the prepared entry for 2.6 USDC", bigger.preparedId, transplanted, expiration, "simulation_failed", "simulation", /#3114|ChallengeInvalid/);
    });

    it("d) a signature made by a different P-256 key, presented as the registered signer", async () => {
      const p = await prepare(TRANSFER);
      const wrongKey = signAs(p, attacker);
      await expectRejected("d", "signature made by a different P-256 key, presented as the registered signer", p.preparedId, wrongKey.signedEntry, expiryFor(p), "simulation_failed", "simulation");
    });

    it("d2) the attacker's own key presented as the signer (not registered on the account)", async () => {
      const p = await prepare(TRANSFER);
      const attackerSigner = externalSignerScVal(dep.contracts.webauthnVerifier.id, webAuthnKeyData(attacker.publicKey65, credentialId));
      const unregistered = signAs(p, attacker, attackerSigner);
      await expectRejected("d2", "attacker's own key presented as signer (not registered on the account)", p.preparedId, unregistered.signedEntry, expiryFor(p), "simulation_failed", "simulation", /#3016|UnauthorizedSigner|#3002|UnvalidatedContext/);
    });

    it("e) an expiration that is already in the past", async () => {
      const p = await prepare(TRANSFER);
      const past = p.reply.body.latestLedger - 1;
      const signed = signAuthEntry({ entry: p.entry, networkPassphrase: net.passphrase, signatureExpirationLedger: past, signer, privateKey: passkey.privateKey, assertion: ASSERTION });
      await expectRejected("e", "signature expiration ledger is in the past", p.preparedId, signed.signedEntry, past, "expired_signature", "relay");
    });

    it("f) a signature the verifier must refuse: user-verification bit clear", async () => {
      const p = await prepare(TRANSFER);
      const noUv = signAs(p, passkey, signer, { ...ASSERTION, flags: FLAG_UP });
      await expectRejected("f", "authenticator flags UP only (user verification bit clear)", p.preparedId, noUv.signedEntry, expiryFor(p), "simulation_failed", "simulation", /#3117|VerifiedBitNotSet/);
    });

    it("every rejected case left the balances where the main transfer put them", async () => {
      assert.equal(await sacBalance(net, sac, new Address(recipient.publicKey()), relayKey), TRANSFER);
      assert.equal(await sacBalance(net, sac, new Address(account), relayKey), FUND - TRANSFER);
    });
  });

  it("7. the account can send its remaining balance back to the relay's own account (no rule against it)", async () => {
    const remaining = await sacBalance(net, sac, new Address(account), relayKey);
    assert.equal(remaining, FUND - TRANSFER);
    const p = await prepare(remaining, relayKey.publicKey());
    const signed = signAs(p, passkey);
    const reply = await submit(p.preparedId, signed.signedEntry, expiryFor(p));
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.status, "success");
    assert.equal(await sacBalance(net, sac, new Address(account), relayKey), 0n);
    cases.push({ id: "sweep", description: "remaining balance sent back to the relay's own account", rejected: false, where: "accepted", httpStatus: 200, txHash: reply.body.txHash });
    log("7. swept back", { txHash: reply.body.txHash, amountBaseUnits: remaining });
  });
});
