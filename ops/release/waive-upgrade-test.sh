#!/usr/bin/env bash
# Writes an upgrade-test record where the CTO has waived the person-run checks (D-128). It is not a pass: the record says
# "waived" with who and why, check-record.sh prints a warning for it, and the identity and signature checks still have to pass for real.
#
#   ops/release/waive-upgrade-test.sh --dmg build/release/Hiy-0.1.6-mac.dmg --by "<who>" --reason "<why>"
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
dmg=""; by=""; reason=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dmg) dmg=$2; shift 2;;
    --by) by=$2; shift 2;;
    --reason) reason=$2; shift 2;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
[ -f "$dmg" ] && [ -n "$by" ] && [ -n "$reason" ] || { echo "usage: see the top of this script" >&2; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-waive.XXXXXX")
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -p "$work/mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mount" "$dmg"
app="$work/mount/Hiy.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
identity=fail; "$here/check-identity.sh" "$app" >/dev/null 2>&1 && identity=pass
signature=fail; codesign --verify --deep --strict "$app" >/dev/null 2>&1 && signature=pass
mkdir -p "$here/upgrade-tests"
cat > "$here/upgrade-tests/$version.txt" <<REC
version=$version
dmg_sha256=$(shasum -a 256 "$dmg" | cut -d' ' -f1)
date_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)
git_head=$(git -C "$root" rev-parse --short HEAD)
identity_check=$identity
signature=$signature
container_files=waived
owner_record=waived
wallet_status=waived
touch_id_sent=waived
waived_by=$by
waived_reason=$reason
REC
echo "wrote ops/release/upgrade-tests/$version.txt (identity_check=$identity signature=$signature; the rest waived by $by)"
