// Prints how many hits each word check finds in a checkout: node shared/copy/lint-cli.mjs [root] [--hits]
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { ALL_LINTS } from "./lint-lib.mjs";

const args = process.argv.slice(2);
const showHits = args.includes("--hits");
const root = resolve(args.find((a) => !a.startsWith("--")) ?? join(dirname(fileURLToPath(import.meta.url)), "../.."));
let total = 0;
for (const [name, run] of Object.entries(ALL_LINTS)) {
  const hits = run(root);
  total += hits.length;
  console.log(`${name.padEnd(9)} ${hits.length}`);
  if (showHits) for (const h of hits) console.log(`   ${h.file}:${h.line} ${h.text}`);
}
process.exitCode = total === 0 ? 0 : 1;
