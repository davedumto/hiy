#!/usr/bin/env bash
# Refuses (exit 1) unless a passing upgrade-test record exists for exactly this disk image (D-102, docs/releasing.md).
#
#   ops/release/check-record.sh <version> <Hiy-x.y.z-mac.dmg> [records folder]
#
# The record is ops/release/upgrade-tests/<version>.txt, written by record-upgrade-test.sh. It is tied to the image's SHA-256,
# so rebuilding the image (a new build number, a new hash) makes the old record useless: the test has to be run on what ships.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
version=${1:?usage: check-record.sh <version> <dmg> [records folder]}
dmg=${2:?usage: check-record.sh <version> <dmg> [records folder]}
dir=${3:-"$here/upgrade-tests"}
rec="$dir/$version.txt"
fail() { echo "refusing to publish $version: $1" >&2; exit 1; }

[ -f "$dmg" ] || fail "the disk image $dmg does not exist"
[ -f "$rec" ] || fail "there is no upgrade-test record ($rec). Run the upgrade test in docs/releasing.md, then ops/release/record-upgrade-test.sh"
get() { sed -n "s/^$1=//p" "$rec" | head -1; }
sha=$(shasum -a 256 "$dmg" | cut -d' ' -f1)
[ "$(get version)" = "$version" ] || fail "the record is for version '$(get version)'"
[ "$(get dmg_sha256)" = "$sha" ] || fail "the record is for a different build of the image (the image has changed since the test); run the upgrade test again"
for check in identity_check signature container_files owner_record wallet_status touch_id_sent; do
  [ "$(get "$check")" = pass ] || fail "$check is '$(get "$check")' in the record, not pass"
done
echo "upgrade-test record for $version passes ($rec)"
