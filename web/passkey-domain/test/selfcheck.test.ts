import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { repoRoot } from "./helpers.ts";
import { runSelfCheck, type AddressVectors, type AuthDigestVectors } from "../src/selfcheck/selfcheck.ts";
import { USDC_ID } from "../src/wallet/config.ts";

const load = <T>(name: string): T => JSON.parse(readFileSync(resolve(repoRoot, "docs/vectors", name), "utf8")) as T;
const address = load<AddressVectors>("address-derivation.json");
const digest = load<AuthDigestVectors>("auth-digest.json");

describe("the self-check page's logic, run in Node", () => {
  it("passes every check on the real vectors, and there are many", async () => {
    const r = await runSelfCheck({ address, digest, usdc: USDC_ID, subtle: crypto.subtle });
    assert.deepEqual(r.checks.filter((c) => !c.ok), []);
    assert.equal(r.passed, r.total);
    assert.ok(r.total >= 25, `only ${r.total} checks`);
    console.log(`self-check in Node: ${r.passed}/${r.total}`);
  });

  it("one wrong byte in an expected address fails that check and only that check", async () => {
    const bad = structuredClone(address);
    bad.cases[0]!.expectedAddress = bad.cases[0]!.expectedAddress.slice(0, -1) + (bad.cases[0]!.expectedAddress.endsWith("A") ? "B" : "A");
    const r = await runSelfCheck({ address: bad, digest, usdc: USDC_ID, subtle: crypto.subtle });
    assert.equal(r.total - r.passed, 1);
    assert.equal(r.checks.find((c) => !c.ok)!.name, `address: ${bad.cases[0]!.name}`);
  });

  it("a changed digest step fails, and the dependent checks are reported rather than hidden", async () => {
    const bad = structuredClone(digest);
    bad.steps["4_authDigest"] = "00".repeat(32);
    const r = await runSelfCheck({ address, digest: bad, usdc: USDC_ID, subtle: crypto.subtle });
    assert.ok(r.checks.some((c) => c.name === "digest: step 4 digest" && !c.ok));
  });

  it("a different signature fails the WebCrypto verification", async () => {
    const bad = structuredClone(digest);
    const sig = bad.steps["9_rawSignatureRS"]!;
    bad.steps["9_rawSignatureRS"] = sig.slice(0, 10) + (sig[10] === "0" ? "1" : "0") + sig.slice(11);
    const r = await runSelfCheck({ address, digest: bad, usdc: USDC_ID, subtle: crypto.subtle });
    assert.equal(r.checks.find((c) => c.name.includes("WebCrypto"))!.ok, false);
  });

  it("a thrown error becomes a failed line with its message, not a crash", async () => {
    const bad = structuredClone(address);
    bad.cases[1]!.publicKey65 = "zz";
    const r = await runSelfCheck({ address: bad, digest, usdc: USDC_ID, subtle: crypto.subtle });
    const line = r.checks.find((c) => c.name === `address: ${bad.cases[1]!.name}`)!;
    assert.equal(line.ok, false);
    assert.ok(line.detail);
  });
});
