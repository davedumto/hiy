import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { allHashes, hashOf, inlineScripts, withHashes } from "../../../ops/web/csp.mjs";
import { RELAY_URL } from "../src/wallet/config.ts";
import { webRoot } from "./helpers.ts";

type Rule = { source: string; headers: Array<{ key: string; value: string }> };
const cfg = JSON.parse(readFileSync(resolve(webRoot, "vercel.json"), "utf8")) as { headers: Rule[]; rewrites: Array<{ source: string; destination: string }> };
const value = (source: string, key: string): string | undefined => cfg.headers.find((h) => h.source === source)?.headers.find((h) => h.key === key)?.value;
const strict = value("/:path+", "Content-Security-Policy")!;
const loose = value("/", "Content-Security-Policy")!;
const directive = (policy: string, name: string): string[] => (new RegExp(`(?:^|; )${name} ([^;]*)`).exec(policy)?.[1] ?? "").split(" ").filter(Boolean);

describe("the content security policy is per route (D-119)", () => {
  it("exactly one rule gives a policy to any path: '/' is the landing page, every other path is strict", () => {
    const withCsp = cfg.headers.filter((h) => h.headers.some((x) => x.key === "Content-Security-Policy")).map((h) => h.source).sort();
    assert.deepEqual(withCsp, ["/", "/:path+"], "no rule can match both, so no browser or edge merges two policies");
    assert.equal(cfg.headers.find((h) => h.source === "/(.*)")!.headers.some((h) => h.key === "Content-Security-Policy"), false);
  });

  it("the strict policy (the app at /app, invite pages /h/:id and /@tag, everything else): own scripts only", () => {
    assert.deepEqual(directive(strict, "script-src"), ["'self'"]);
    for (const bad of ["wasm-unsafe-eval", "unsafe-eval", "unsafe-inline", "blob:", "data:", "*", "http:", "https:"]) {
      assert.equal(directive(strict, "script-src").some((x) => x.replace(/'/g, "") === bad || x === bad), false, `script-src has ${bad}`);
    }
    assert.equal(strict.includes("wasm-unsafe-eval"), false);
    assert.equal(/worker-src|child-src/.test(strict), false, "workers fall back to script-src: the site's own worker only");
    assert.deepEqual(directive(strict, "connect-src").sort(), ["'self'", RELAY_URL].sort(), "the relay and nothing else");
    assert.deepEqual(directive(strict, "img-src").sort(), ["'self'", "data:"]);
    assert.deepEqual(directive(strict, "media-src").sort(), ["'self'", "blob:"], "a voice note plays from the page's own memory");
    for (const must of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "default-src 'self'"]) assert.ok(strict.includes(must), must);
  });

  it("the landing page's policy is the only one that allows WebAssembly (the 3D models' decoder) and blob: images", () => {
    assert.deepEqual(directive(loose, "script-src"), ["'self'", "'wasm-unsafe-eval'"]);
    assert.ok(directive(loose, "img-src").includes("blob:"));
    assert.equal(directive(loose, "script-src").includes("blob:"), false, "not even the landing page may run a script from a blob");
    assert.equal(/unsafe-inline|[^-]unsafe-eval/.test(directive(loose, "script-src").join(" ")), false);
    assert.ok(loose.includes("frame-ancestors 'none'") && loose.includes("object-src 'none'"));
  });

  it("every other security header still reaches every path", () => {
    assert.equal(value("/(.*)", "X-Content-Type-Options"), "nosniff");
    assert.equal(value("/(.*)", "Referrer-Policy"), "no-referrer");
    assert.match(value("/(.*)", "Permissions-Policy")!, /publickey-credentials-get=\(self\)/);
  });

  it("the app, the invite pages and the design page really are the strict path (they are not '/')", () => {
    for (const path of ["/app", "/app/anything", "/h/abc", "/@dumto", "/design", "/selfcheck"]) assert.notEqual(path, "/", path);
    for (const r of cfg.rewrites) assert.notEqual(r.source, "/", "no rewrite hands '/' to another page");
  });

  it("the deploy adds the page's inline-script hashes to BOTH policies, and nothing else changes", () => {
    const out = withHashes(cfg, ["'sha256-AAA='"]);
    const s = out.headers.find((h: Rule) => h.source === "/:path+")!.headers[0]!.value as string;
    const l = out.headers.find((h: Rule) => h.source === "/")!.headers[0]!.value as string;
    assert.equal(s, strict.replace("script-src 'self'", "script-src 'self' 'sha256-AAA='"));
    assert.equal(l, loose.replace("script-src 'self'", "script-src 'self' 'sha256-AAA='"));
    assert.ok(s.includes("'sha256-AAA='") && !s.includes("wasm-unsafe-eval"));
  });

  const out = resolve(webRoot, "out");
  it("in the built site, every inline script of /app and the invite page is allowed by the strict policy, the landing page's by its own (needs `npm run build`; skipped otherwise)", { skip: !existsSync(out) }, () => {
    const built = withHashes(cfg, allHashes(out));
    const policy = (source: string): string => built.headers.find((h: Rule) => h.source === source)!.headers[0]!.value as string;
    for (const [file, source] of [["app.html", "/:path+"], ["invite.html", "/:path+"], ["design.html", "/:path+"], ["index.html", "/"]] as const) {
      for (const body of inlineScripts(readFileSync(resolve(out, file), "utf8"))) assert.ok(policy(source).includes(hashOf(body)), `${file}: ${body.slice(0, 40)}`);
    }
  });

  it("the app page loads no script from another site and has no inline event handler (so a strict policy can hold)", { skip: !existsSync(out) }, () => {
    for (const file of ["app.html", "invite.html"]) {
      const html = readFileSync(resolve(out, file), "utf8");
      for (const m of html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)) assert.ok(m[1]!.startsWith("/"), `${file}: ${m[1]}`);
      assert.equal(/\son[a-z]+="/i.test(html), false, `${file} has an inline handler`);
      assert.equal(/<script[^>]+type="module"[^>]*src="blob:/.test(html), false);
    }
  });
});
