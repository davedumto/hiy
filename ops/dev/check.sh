#!/usr/bin/env bash
# Everything that must be green before a push: the word lints, every fast test suite, the type checks, the shell-script rules.
# Slow suites (Swift, contracts, hosted end-to-end) are not here; they run before a release. Exit code is the first failure's.
#   ops/dev/check.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
step() { printf '\n== %s\n' "$1"; }

step "word lints"
node "$root/shared/copy/lint-cli.mjs" --hits

step "shell scripts use bash with pipefail"
node --test "$root/ops/dev/scripts.test.mjs"

step "relay tests (includes the copy lint tests)"
(cd "$root/relay" && npm test)

step "shared/core: types and tests"
(cd "$root/shared/core" && npm run typecheck && npm test)

step "web: types and tests"
(cd "$root/web/passkey-domain" && npm run typecheck && npm test)

printf '\nAll checks passed.\n'
