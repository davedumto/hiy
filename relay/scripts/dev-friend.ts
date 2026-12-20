/**
 * A second person for hand-testing the Mac app against a hosted relay: one extra wallet with a software passkey, kept in
 * `relay/data/dev-friend.json` (git-ignored, 0600, testnet only). It does what a friend's app would do.
 *
 *   HIY_RELAY_URL=https://... npm run dev:friend -- setup [tag]          make the wallet, give it test money, reserve its tag
 *   HIY_RELAY_URL=... npm run dev:friend -- status                       address, tag, balance
 *   HIY_RELAY_URL=... npm run dev:friend -- send <@tag|C...> <amount> [reason]
 *   HIY_RELAY_URL=... npm run dev:friend -- ask <@tag|C...> <amount> [reason]
 *   HIY_RELAY_URL=... npm run dev:friend -- pay-asks                     pay every open ask made to the friend
 *   HIY_RELAY_URL=... npm run dev:friend -- hiyve <name> <@tag|C...>...  start a hiyve with the friend as a member
 *   HIY_RELAY_URL=... npm run dev:friend -- bill <hiyveId> <total> <title>   share a bill the friend paid
 *   HIY_RELAY_URL=... npm run dev:friend -- pay-shares                   pay every open share of a bill the friend owes
 *
 * Needs relay/.env (to fund the wallet from the relay account, and to read balances). Never prints a key.
 */
import { randomBytes, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Address, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import { readDeployments } from "../src/deployments.js";
import { entryFromBase64, entryToBase64 } from "../src/entries.js";
import {
  FLAG_UP, FLAG_UV, base64UrlNoPad, buildAssertion, externalSignerScVal, generateSoftwarePasskey, sha256, signAuthEntry, webAuthnKeyData, type SoftwarePasskey,
} from "../src/smartAccount.js";
import { circleTestnetUsdc, connect, describeError, invokeSoroban, loadEnv, relayKeypair, sacBalance } from "../src/stellar.js";
import { signedMessage, type SignedAction } from "../src/server/signedRequest.js";
import { ONE_USDC } from "../src/usdc.js";

const FILE = process.env["DEV_FRIEND_FILE"] ?? "data/dev-friend.json";
const RP_ID = process.env["RP_ID"] ?? "rp.hiy.invalid";
const ASSERTION = { rpId: RP_ID, origin: `https://${RP_ID}`, flags: FLAG_UP | FLAG_UV };

interface Saved { privateKeyPkcs8: string; credentialId: string; address: string; tag?: string }

const url = process.env["HIY_RELAY_URL"]?.replace(/\/$/, "");
if (!url) throw new Error("set HIY_RELAY_URL to the relay (this script never starts one)");

async function call(method: "GET" | "POST", path: string, body?: unknown, token?: string): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await fetch(url + path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
const ok = <T extends { status: number; body: unknown }>(r: T, what: string): T => {
  if (r.status >= 400) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  return r;
};

loadEnv();
const net = connect();
const relayKey = relayKeypair();
const deployments = readDeployments();
const sac = circleTestnetUsdc().contractId(net.passphrase);

function load(): { saved: Saved; passkey: SoftwarePasskey; credentialId: Buffer } {
  if (!existsSync(FILE)) throw new Error("no dev friend yet: run setup first");
  const saved = JSON.parse(readFileSync(FILE, "utf8")) as Saved;
  const privateKey = createPrivateKey({ key: Buffer.from(saved.privateKeyPkcs8, "hex"), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ type: "spki", format: "der" });
  return { saved, passkey: { privateKey, publicKey, publicKey65: Buffer.from(spki.subarray(spki.length - 65)) }, credentialId: Buffer.from(saved.credentialId, "hex") };
}
const save = (s: Saved): void => {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
};

function signedFields(action: SignedAction, subject: string, w: ReturnType<typeof load>): Record<string, unknown> {
  const nonce = randomBytes(12).toString("hex");
  const expiresAt = Math.floor(Date.now() / 1000) + 120;
  const challenge = base64UrlNoPad(sha256(Buffer.from(signedMessage(action, w.saved.address, subject, nonce, expiresAt))));
  const a = buildAssertion(w.passkey.privateKey, challenge, ASSERTION);
  return {
    address: w.saved.address, publicKey: w.passkey.publicKey65.toString("hex"), credentialId: w.credentialId.toString("hex"), nonce, expiresAt,
    assertion: { authenticatorData: a.authenticatorData.toString("base64"), clientDataJson: Buffer.from(a.clientDataJson).toString("base64"), signature: a.signature.toString("base64") },
  };
}

async function session(w: ReturnType<typeof load>): Promise<string> {
  return ok(await call("POST", "/v1/session", signedFields("session.open", "session", w)), "open session").body.token as string;
}

/** An address from "@tag", "tag" or "C...". */
async function resolve(who: string): Promise<string> {
  if (/^C[A-Z2-7]{55}$/.test(who)) return who;
  const found = await call("GET", `/v1/tags/${encodeURIComponent(who.replace(/^@/, "").toLowerCase())}`);
  if (found.status !== 200) throw new Error(`nobody has the tag ${who} on this relay`);
  return found.body.address as string;
}

const units = (amount: string): bigint => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!m) throw new Error(`not an amount: ${amount}`);
  return BigInt(m[1]!) * ONE_USDC + BigInt((m[2] ?? "").padEnd(7, "0"));
};
const show = (base: bigint): string => `${base / ONE_USDC}.${(base % ONE_USDC).toString().padStart(7, "0")}`;
const key = (what: string): string => `friend-${what}-${randomBytes(6).toString("hex")}`;

async function pay(w: ReturnType<typeof load>, to: string, amount: bigint, extra: Record<string, unknown>): Promise<string> {
  const prepared = ok(await call("POST", "/v1/hiys/prepare", { from: w.saved.address, to, amount: amount.toString(), idempotencyKey: key("hiy"), ...extra }), "prepare").body;
  const expiration = (await net.rpc.getLatestLedger()).sequence + 200;
  const signer = externalSignerScVal(deployments.contracts.webauthnVerifier.id, webAuthnKeyData(w.passkey.publicKey65, w.credentialId));
  const signed = signAuthEntry({
    entry: entryFromBase64(prepared.authEntryXdr), networkPassphrase: net.passphrase, signatureExpirationLedger: expiration,
    signer, privateKey: w.passkey.privateKey, assertion: ASSERTION,
  });
  const sent = ok(await call("POST", "/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: entryToBase64(signed.signedEntry), signatureExpirationLedger: expiration }), "submit").body;
  return sent.txHash as string;
}

async function setup(wantedTag: string): Promise<void> {
  if (existsSync(FILE)) throw new Error(`${FILE} already holds a dev friend; run status, or delete the file to start over`);
  const passkey = generateSoftwarePasskey();
  const credentialId = randomBytes(16);
  const deployed = ok(await call("POST", "/v1/accounts/deploy", { credentialId: credentialId.toString("hex"), publicKey: passkey.publicKey65.toString("hex"), idempotencyKey: key("deploy") }), "deploy").body;
  const address = deployed.address as string;
  save({ privateKeyPkcs8: passkey.privateKey.export({ type: "pkcs8", format: "der" }).toString("hex"), credentialId: credentialId.toString("hex"), address });
  await invokeSoroban(net, relayKey, Operation.invokeContractFunction({
    contract: sac, function: "transfer",
    args: [new Address(relayKey.publicKey()).toScVal(), Address.fromString(address).toScVal(), nativeToScVal(50n * ONE_USDC, { type: "i128" })],
  }));
  const w = load();
  const tag = ok(await call("POST", "/v1/tags/reserve", { tag: wantedTag, ...signedFields("tag.reserve", wantedTag, w) }), "reserve tag").body.tag as string;
  save({ ...w.saved, tag });
  console.log(`dev friend ready: @${tag}, ${address}, 50 test USDC`);
}

async function main(): Promise<void> {
  const [command = "", ...args] = process.argv.slice(2);
  if (command === "setup") return setup((args[0] ?? "hiy_friend").replace(/^@/, "").toLowerCase());
  const w = load();
  switch (command) {
    case "status": {
      const tag = ok(await call("GET", `/v1/tags?address=${w.saved.address}`), "tag").body.tag;
      console.log(`address  ${w.saved.address}\ntag      ${tag ?? "none"}\nbalance  ${show(await sacBalance(net, sac, Address.fromString(w.saved.address), relayKey))} USDC`);
      return;
    }
    case "retag": {
      const wanted = (args[0] ?? "").replace(/^@/, "").toLowerCase();
      if (!wanted) throw new Error("usage: retag <tag>");
      const tag = ok(await call("POST", "/v1/tags/change", { tag: wanted, ...signedFields("tag.change", wanted, w) }), "change tag").body.tag as string;
      save({ ...w.saved, tag });
      console.log(`tag is now @${tag}`);
      return;
    }
    case "send": {
      const [who, amount, ...reason] = args;
      if (!who || !amount) throw new Error("usage: send <@tag|C...> <amount> [reason]");
      const tx = await pay(w, await resolve(who), units(amount), reason.length ? { reason: reason.join(" ") } : {});
      console.log(`sent ${amount} USDC to ${who}: ${tx}`);
      return;
    }
    case "ask": {
      const [who, amount, ...reason] = args;
      if (!who || !amount) throw new Error("usage: ask <@tag|C...> <amount> [reason]");
      const made = ok(await call("POST", "/v1/asks", { to: await resolve(who), amount: units(amount).toString(), ...(reason.length ? { reason: reason.join(" ") } : {}), idempotencyKey: key("ask") }, await session(w)), "ask").body;
      console.log(`asked ${who} for ${amount} USDC (ask ${made.id})`);
      return;
    }
    case "pay-asks": {
      const asks = ok(await call("GET", "/v1/asks?since=0", undefined, await session(w)), "list asks").body.asks as Array<{ id: string; asker: string; payer: string; amount: string; state: string }>;
      const open = asks.filter((a) => a.state === "open" && a.payer === w.saved.address);
      for (const a of open) console.log(`paid ask ${a.id} (${show(BigInt(a.amount))} USDC): ${await pay(w, a.asker, BigInt(a.amount), { askId: a.id })}`);
      if (open.length === 0) console.log("no open asks to the friend");
      return;
    }
    case "hiyve": {
      const [name, ...members] = args;
      if (!name || members.length === 0) throw new Error("usage: hiyve <name> <@tag|C...>...");
      const made = ok(await call("POST", "/v1/hiyves", { name, members: await Promise.all(members.map(resolve)), idempotencyKey: key("hiyve") }, await session(w)), "hiyve").body;
      console.log(`hiyve ${made.id} (${name})`);
      return;
    }
    case "bill": {
      const [hiyveId, total, ...title] = args;
      if (!hiyveId || !total || title.length === 0) throw new Error("usage: bill <hiyveId> <total> <title>");
      const made = ok(await call("POST", `/v1/hiyves/${hiyveId}/bills`, { title: title.join(" "), total: units(total).toString(), idempotencyKey: key("bill") }, await session(w)), "bill").body;
      console.log(`bill ${made.id}`);
      return;
    }
    case "pay-shares": {
      const token = await session(w);
      const hiyves = ok(await call("GET", "/v1/hiyves", undefined, token), "list hiyves").body.hiyves as Array<{ id: string }>;
      let paid = 0;
      for (const h of hiyves) {
        const bills = ok(await call("GET", `/v1/hiyves/${h.id}/bills`, undefined, token), "list bills").body.bills as Array<{ id: string; creator: string; state: string; shares: Array<{ address: string; amount: string; state: string }> }>;
        for (const b of bills) {
          const mine = b.shares.find((s) => s.address === w.saved.address && s.state !== "paid");
          if (!mine || b.creator === w.saved.address) continue;
          console.log(`paid a share of bill ${b.id} (${show(BigInt(mine.amount))} USDC): ${await pay(w, b.creator, BigInt(mine.amount), { billId: b.id })}`);
          paid += 1;
        }
      }
      if (paid === 0) console.log("no open shares for the friend");
      return;
    }
    default:
      throw new Error("commands: setup [tag] | retag | status | send | ask | pay-asks | hiyve | bill | pay-shares");
  }
}

main().catch((e: unknown) => { console.error(describeError(e)); process.exitCode = 1; });
