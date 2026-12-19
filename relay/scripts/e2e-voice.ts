/**
 * Live on testnet, through the real relay code (in process, in-memory database): a voice note between two wallets.
 *   1. A (funded) and B each open a session with one passkey signature
 *   2. A records (a real m4a), uploads it for B, and sends B a hiy that carries its id: one transfer signed with A's passkey
 *   3. B reads the hiy from the relay, sees the voice note, and downloads exactly the bytes A uploaded
 *   4. a third wallet cannot download it, and a note for someone else cannot ride on A's hiy to B
 *
 * Needs relay/.env (RELAY_SOURCE_SECRET) and a relay account that holds testnet USDC. Prints public data only.
 * Run: cd relay && npm run e2e:voice
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ONE_USDC } from "../src/usdc.js";
import { runE2E, type E2E } from "./lib/e2e.js";

const clip = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/server/testSupport/audio/tone-1s.m4a"));

await runE2E({}, async (e: E2E) => {
  const { check, log, call, raw, bearer } = e;
  const a = await e.newWallet(3n * ONE_USDC);
  const b = await e.newWallet(0n);
  const c = await e.newWallet(0n);
  log("accounts", { senderA: a.address, recipientB: b.address });
  const [tokenA, tokenB, tokenC] = [await e.openSession(a), await e.openSession(b), await e.openSession(c)];
  check([tokenA, tokenB, tokenC].every((t) => t.length === 64), "1. three wallets opened a session with one passkey signature each");

  const up = await raw("POST", `/v1/voice?to=${b.address}`, { ...bearer(tokenA), "content-type": "audio/mp4" }, clip);
  const meta = JSON.parse(up.text);
  check(up.status === 200 && meta.size === clip.length, "2. A uploads a real m4a for B", up.text);
  log("voice note", { id: meta.id, durationMs: meta.durationMs, bytes: meta.size });

  const prepared = await call("POST", "/v1/hiys/prepare", { from: a.address, to: b.address, amount: String(ONE_USDC), reason: "lunch, with a note", voiceId: meta.id, idempotencyKey: `v-${randomBytes(8).toString("hex")}` });
  if (prepared.status !== 200) throw new Error(`prepare failed: ${JSON.stringify(prepared.body)}`);
  const sent = await e.signAndSubmit(a, "hiys", prepared.body);
  check(sent.status === 200 && sent.body.status === "success", "2. A's hiy to B, carrying the voice note, is one transfer signed with A's passkey", sent.body);
  log("hiy with voice note transaction", sent.body?.txHash);
  check((await e.balance(b.address)) === ONE_USDC, "2. B holds 1 USDC on testnet");

  const listed = (await call("GET", `/v1/hiys?account=${b.address}`)).body.hiys.find((h: { voice: unknown }) => h.voice);
  check(listed?.voice?.id === meta.id && listed.to === b.address, "3. B sees the hiy with the voice note id and its length", listed);
  const heard = await raw("GET", `/v1/voice/${meta.id}`, bearer(tokenB));
  check(heard.status === 200 && heard.body.equals(clip), "3. B downloads exactly the bytes A uploaded");
  const mine = await raw("GET", `/v1/voice/${meta.id}`, bearer(tokenA));
  check(mine.status === 200 && mine.body.equals(clip), "3. A can play its own note too");

  check((await raw("GET", `/v1/voice/${meta.id}`, bearer(tokenC))).status === 404, "4. a third wallet gets nothing");
  const toC = JSON.parse((await raw("POST", `/v1/voice?to=${c.address}`, { ...bearer(tokenA), "content-type": "audio/mp4" }, clip)).text);
  const stolen = await call("POST", "/v1/hiys/prepare", { from: a.address, to: b.address, amount: String(ONE_USDC), voiceId: toC.id, idempotencyKey: `v-${randomBytes(8).toString("hex")}` });
  check(stolen.status === 403, "4. a note recorded for C cannot ride on A's hiy to B", stolen.body);
});
