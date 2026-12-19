/**
 * Against a hosted relay (HIY_RELAY_URL): a wallet opens a session and makes a hiyve, the relay is redeployed (HIY_REDEPLOY_CMD,
 * for example `railway redeploy --service relay -y`, run from the linked folder), and the same session still lists the same hiyve.
 * It proves the database is on the volume and survives a restart. Needs relay/.env for the funding account.
 * Run: HIY_RELAY_URL=https://... HIY_REDEPLOY_CMD='...' npm run e2e:persist
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { ONE_USDC } from "../src/usdc.js";
import { runE2E, type E2E } from "./lib/e2e.js";

await runE2E({}, async (e: E2E) => {
  const { check, call, bearer, log } = e;
  const base = process.env["HIY_RELAY_URL"];
  const redeploy = process.env["HIY_REDEPLOY_CMD"];
  if (!base || !redeploy) throw new Error("set HIY_RELAY_URL and HIY_REDEPLOY_CMD");
  const a = await e.newWallet(ONE_USDC);
  const b = await e.newWallet(0n);
  const token = await e.openSession(a);
  const made = await call("POST", "/v1/hiyves", { name: "Survives", members: [b.address], idempotencyKey: `p-${randomBytes(6).toString("hex")}` }, bearer(token));
  check(made.status === 200, "a hiyve is made on the hosted relay", made.body);
  const ran = spawnSync("sh", ["-c", redeploy], { stdio: "ignore" });
  check(ran.status === 0, "the redeploy command ran");
  let listed: { status: number; body: any } = { status: 0, body: undefined }; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; i < 24; i += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    try { listed = await call("GET", "/v1/hiyves", undefined, bearer(token)); if (listed.status === 200) break; } catch { /* still restarting */ }
  }
  log("after the redeploy", { status: listed.status });
  check(listed.status === 200 && listed.body.hiyves.some((h: { id: string }) => h.id === made.body.id), "the same session still lists the same hiyve after the redeploy", listed.body);
});
