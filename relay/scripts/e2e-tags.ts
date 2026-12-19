/**
 * Live on testnet, through the real relay code (in process, in-memory database):
 *   1. the faucet sends 20 test USDC to a brand new wallet that has never been deployed
 *   2. it will not do it twice for the same wallet
 *   3. the wallet reserves a @tag with a signature from its own passkey; anyone can look the tag up by its exact name
 *   4. a signature from another key is refused; the wallet changes its tag; the old one is locked
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET) and a relay account that holds testnet USDC. Prints public data only.
 * Run: cd relay && npm run e2e:tags
 */
import { randomBytes } from "node:crypto";
import { Address } from "@stellar/stellar-sdk";
import { readDeployments } from "../src/deployments.js";
import { FLAG_UP, FLAG_UV, base64UrlNoPad, buildAssertion, generateSoftwarePasskey, sha256, webAuthnKeyData } from "../src/smartAccount.js";
import { circleTestnetUsdc, connect, describeError, loadEnv, relayKeypair, sacBalance, type Network } from "../src/stellar.js";
import { loadConfig } from "../src/server/config.js";
import { createRelay, type Relay } from "../src/server/relay.js";
import { signedMessage, type SignedAction } from "../src/server/signedRequest.js";
import { ONE_USDC } from "../src/usdc.js";

let net: Network;
let relay: Relay;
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

async function main(): Promise<void> {
  loadEnv();
  net = connect();
  const relayKey = relayKeypair();
  const deployments = readDeployments();
  const sac = circleTestnetUsdc().contractId(net.passphrase);
  const config = loadConfig({ NODE_ENV: "development", HIY_DEV_SKIP_ATTEST: "true", HIY_DB_PATH: ":memory:", REFUND_JOB_INTERVAL_SECONDS: "3600", TAG_WRITE_PER_IP: "50" });
  relay = createRelay({ config, net, relay: relayKey, deployments, usdcSac: sac });
  try {
    const passkey = generateSoftwarePasskey();
    const credentialId = randomBytes(16);
    const predicted = await call("POST", "/v1/accounts/predict", { credentialId: credentialId.toString("hex"), publicKey: passkey.publicKey65.toString("hex") });
    const address = predicted.body.address as string;
    log("new wallet (not deployed)", address);

    const grant = await call("POST", "/v1/faucet", { account: address });
    check(grant.status === 200 && grant.body.amount === String(20n * ONE_USDC), "1. the faucet sends 20 test USDC to a new wallet", grant.body);
    check((await sacBalance(net, sac, Address.fromString(address), relayKey)) === 20n * ONE_USDC, "1. the wallet holds 20 USDC on testnet");
    log("faucet transaction", grant.body?.txHash);
    check((await call("POST", "/v1/faucet", { account: address })).status === 409, "2. the same wallet cannot ask twice");

    const sign = (action: SignedAction, tag: string, key = passkey): object => {
      const nonce = randomBytes(12).toString("hex");
      const expiresAt = Math.floor(Date.now() / 1000) + 120;
      const challenge = base64UrlNoPad(sha256(Buffer.from(signedMessage(action, address, tag, nonce, expiresAt))));
      const a = buildAssertion(key.privateKey, challenge, { rpId: "rp.hiy.invalid", origin: "https://rp.hiy.invalid", flags: FLAG_UP | FLAG_UV });
      return {
        tag, address, publicKey: passkey.publicKey65.toString("hex"), credentialId: credentialId.toString("hex"), nonce, expiresAt,
        assertion: { authenticatorData: a.authenticatorData.toString("base64"), clientDataJson: Buffer.from(a.clientDataJson).toString("base64"), signature: a.signature.toString("base64") },
      };
    };
    void webAuthnKeyData;

    const tag = `e2e_${randomBytes(4).toString("hex")}`;
    const reserved = await call("POST", "/v1/tags/reserve", sign("tag.reserve", tag));
    check(reserved.status === 200 && reserved.body.address === address, `3. the wallet reserves @${tag} with its own passkey`, reserved.body);
    const found = await call("GET", `/v1/tags/${tag.toUpperCase()}`);
    check(found.status === 200 && found.body.address === address, "3. anyone finds it by the exact tag", found.body);
    check((await call("GET", `/v1/tags/${tag.slice(0, 6)}`)).status === 404, "3. a prefix finds nothing");
    const thief = generateSoftwarePasskey();
    check((await call("POST", "/v1/tags/change", sign("tag.change", `${tag}_x`, thief))).status === 403, "4. a signature from another key is refused");
    const next = `${tag}_b`;
    const changed = await call("POST", "/v1/tags/change", sign("tag.change", next));
    check(changed.status === 200 && changed.body.tag === next, "4. the wallet changes its tag", changed.body);
    check((await call("GET", `/v1/tags/${tag}`)).status === 404, "4. the old tag points nowhere");
    check((await call("POST", "/v1/tags/change", sign("tag.change", `${tag}_c`))).status === 409, "4. a second change inside 30 days is refused");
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
