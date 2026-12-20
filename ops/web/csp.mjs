// Next.js puts a few small inline <script>s in every page (it starts the page's own code). The policy forbids inline script, so the
// deploy lists each one by its SHA-256 hash: only those exact scripts run, and anything an attacker injects does not.
//   node ops/web/csp.mjs <site folder> <vercel.json in> <vercel.json out>
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith(".html") ? [path] : [];
  });
}

/** The bodies of every inline script (no src attribute) in a page. */
export function inlineScripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\ssrc\s*=/.test(m[1]) && m[2].length > 0).map((m) => m[2]);
}

export const hashOf = (body) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;

export function allHashes(siteDir) {
  return [...new Set(htmlFiles(siteDir).flatMap((f) => inlineScripts(readFileSync(f, "utf8")).map(hashOf)))].sort();
}

/** Adds the hashes to the script-src of every content security policy in the config (the strict one for the app and invites, the looser one for the landing page). */
export function withHashes(config, hashes) {
  const out = structuredClone(config);
  for (const rule of out.headers) {
    for (const header of rule.headers) {
      if (header.key === "Content-Security-Policy") header.value = header.value.replace(/script-src 'self'/, `script-src 'self' ${hashes.join(" ")}`.trim());
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [site, input, output] = process.argv.slice(2);
  const hashes = allHashes(site);
  writeFileSync(output, JSON.stringify(withHashes(JSON.parse(readFileSync(input, "utf8")), hashes), null, 2) + "\n");
  console.error(`csp: ${hashes.length} inline script hashes added`);
}
