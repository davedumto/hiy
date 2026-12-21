#!/usr/bin/env bash
# Tests for the release gates: ops/release/test-release-gates.sh   (no network, nothing published)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d "${TMPDIR:-/tmp}/hiy-gates.XXXXXX"); trap 'rm -rf "$t"' EXIT
printf 'pretend disk image' > "$t/Hiy-9.9.9-mac.dmg"
sha=$(shasum -a 256 "$t/Hiy-9.9.9-mac.dmg" | cut -d' ' -f1)
passed=0
record() { # record <sha> <touch id value> [replace a line: key=value]
  cat > "$t/9.9.9.txt" <<REC
version=9.9.9
dmg_sha256=$1
identity_check=pass
signature=pass
container_files=pass
owner_record=pass
wallet_status=pass
touch_id_sent=$2
REC
  [ -z "${3:-}" ] || sed -i '' "s/^${3%%=*}=.*/$3/" "$t/9.9.9.txt"
}
expect_refuse() {
  if "$here/check-record.sh" 9.9.9 "$t/Hiy-9.9.9-mac.dmg" "$t" >"$t/out" 2>&1; then echo "FAIL: $1 was accepted"; exit 1; fi
  grep -q "refusing to publish 9.9.9" "$t/out" || { echo "FAIL: $1 refused without saying why"; cat "$t/out"; exit 1; }
  passed=$((passed + 1))
}
rm -f "$t/9.9.9.txt";                            expect_refuse "no record"
record "$sha" pass;  "$here/check-record.sh" 9.9.9 "$t/Hiy-9.9.9-mac.dmg" "$t" >/dev/null; passed=$((passed + 1))
record "0000" pass;                              expect_refuse "a record for another build of the image"
record "$sha" fail;                              expect_refuse "no Touch ID send"
record "$sha" pass "identity_check=fail";        expect_refuse "a failed identity check"
record "$sha" pass "container_files=fail";       expect_refuse "changed wallet files"
record "$sha" pass "owner_record=";              expect_refuse "an empty owner record"
record "$sha" pass "version=9.9.8";              expect_refuse "a record for another version"
# A waiver needs a named person and a reason, never covers the identity or signature checks, and always warns.
record "$sha" waived;                            expect_refuse "a waived check with nobody named"
record "$sha" waived "waived_by=x";              expect_refuse "a waiver with no reason"
record "$sha" waived; printf 'waived_by=CTO\nwaived_reason=because\n' >> "$t/9.9.9.txt"
"$here/check-record.sh" 9.9.9 "$t/Hiy-9.9.9-mac.dmg" "$t" >"$t/out" 2>&1; grep -q "WAIVED by CTO" "$t/out" || { echo "FAIL: a waiver passed without a warning"; exit 1; }; passed=$((passed + 1))
sed -i '' "s/^signature=.*/signature=waived/" "$t/9.9.9.txt";      expect_refuse "a waived signature check"
printf 'changed' >> "$t/Hiy-9.9.9-mac.dmg"; record "$sha" pass; expect_refuse "an image changed after its test"

# The publish script stops before touching anything when there is no image.
root=$(cd "$here/../.." && pwd); before=$(shasum -a 256 "$root/appcast.xml")
if "$here/publish-mac.sh" 9.9.9 --notes-file "$t/9.9.9.txt" --yes >"$t/out" 2>&1; then echo "FAIL: publish ran without an image"; exit 1; fi
grep -q "does not exist" "$t/out" || { echo "FAIL: publish did not say the image is missing"; cat "$t/out"; exit 1; }
[ "$before" = "$(shasum -a 256 "$root/appcast.xml")" ] || { echo "FAIL: publish changed appcast.xml"; exit 1; }
passed=$((passed + 1))
echo "release gates: $passed checks passed"
