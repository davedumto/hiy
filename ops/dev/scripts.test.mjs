// Every tracked shell script must run under bash with `set -euo pipefail`, so a failure inside a pipe cannot be hidden.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const scripts = execFileSync("git", ["ls-files", "*.sh", ".githooks/*"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);

it("there are scripts to check", () => assert.ok(scripts.length >= 10));
for (const file of scripts) {
  it(`${file}: bash, set -euo pipefail`, () => {
    const text = readFileSync(join(root, file), "utf8");
    assert.equal(text.split("\n")[0], "#!/usr/bin/env bash");
    assert.match(text, /^set -euo pipefail$/m);
  });
}
