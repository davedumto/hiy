#!/usr/bin/env bash
# Refuses a release whose code identity differs from the last published one (docs/ops/upgrade-safety.md). A wallet key
# that a new version cannot reach is lost for good, so this runs inside build-mac.sh before anything is packaged.
#
#   ops/release/check-identity.sh path/to/Hiy.app [other.app]
#
# With one argument the app is compared with ops/release/identity-baseline.txt (the last published release). With two, the
# first is compared with the second app. To accept a change on purpose, read upgrade-safety.md, run the upgrade test, and
# then update the baseline in the same commit as the change.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
new=$("$here/identity.sh" "$1")
if [ $# -ge 2 ]; then old=$("$here/identity.sh" "$2"); name=$2; else old=$(cat "$here/identity-baseline.txt"); name=identity-baseline.txt; fi
if [ "$new" != "$old" ]; then
  echo "The code identity of this build differs from $name. A wallet made by the old version may not open." >&2
  printf '%s\n' "$old" >"${TMPDIR:-/tmp}/hiy-identity-old.$$"; printf '%s\n' "$new" >"${TMPDIR:-/tmp}/hiy-identity-new.$$"
  diff "${TMPDIR:-/tmp}/hiy-identity-old.$$" "${TMPDIR:-/tmp}/hiy-identity-new.$$" >&2 || true
  rm -f "${TMPDIR:-/tmp}/hiy-identity-old.$$" "${TMPDIR:-/tmp}/hiy-identity-new.$$"
  exit 1
fi
echo "identity unchanged: $(printf '%s' "$new" | tr '\n' ' ')"
