import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { allHashes, hashOf, inlineScripts, withHashes } from "../../../ops/web/csp.mjs";
import { webRoot } from "./helpers.ts";

describe("content security policy hashes for Next's inline scripts", () => {
  const page = '<script src="/a.js"></script><script>self.x=1</script><script async="">self.y="é"</script><script></script>';
  it("finds only inline scripts with a body", () => assert.deepEqual(inlineScripts(page), ["self.x=1", 'self.y="é"']));
  it("hashes the way a browser does: SHA-256 of the UTF-8 body, base64, in quotes", () => {
    assert.equal(hashOf("self.x=1"), `'sha256-${createHash("sha256").update("self.x=1").digest("base64")}'`);
    assert.match(hashOf("é"), /^'sha256-[A-Za-z0-9+/]{43}='$/);
  });
  const cfg = { headers: [{ source: "/:path+", headers: [{ key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; style-src 'self'" }] }] };
  it("adds the hashes to script-src and nothing else, without changing the input", () => {
    const out = withHashes(cfg, ["'sha256-AAA='", "'sha256-BBB='"]);
    assert.equal(out.headers[0]!.headers[0]!.value, "default-src 'self'; script-src 'self' 'sha256-AAA=' 'sha256-BBB='; style-src 'self'");
    assert.equal(cfg.headers[0]!.headers[0]!.value.includes("sha256"), false);
  });
  it("with no inline scripts the policy is unchanged", () => assert.equal(withHashes(cfg, []).headers[0]!.headers[0]!.value, cfg.headers[0]!.headers[0]!.value));
  const out = resolve(webRoot, "out");
  it("every inline script in the built site is covered (needs `npm run build` first; skipped otherwise)", { skip: !existsSync(out) }, () => {
    const hashes = allHashes(out);
    assert.ok(hashes.length > 0);
    const csp = withHashes(JSON.parse(readFileSync(resolve(webRoot, "vercel.json"), "utf8")), hashes).headers.find((h: { source: string }) => h.source === "/:path+")!.headers.find((h: { key: string }) => h.key === "Content-Security-Policy")!.value as string;
    for (const f of ["index.html", "app.html", "invite.html"]) for (const body of inlineScripts(readFileSync(resolve(out, f), "utf8"))) assert.ok(csp.includes(hashOf(body)), `${f}: ${body.slice(0, 40)}`);
  });
});
