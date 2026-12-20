#!/usr/bin/env bash
# Runs the checks of the upgrade test that a script can run and writes ops/release/upgrade-tests/<version>.txt (docs/releasing.md).
# Run it AFTER the steps a person does: the previous release was opened with the real wallet and backed up, then the new build was
# opened from the disk image, and one hiy was sent with Touch ID.
#
#   ops/release/record-upgrade-test.sh --dmg build/release/Hiy-0.1.6-mac.dmg --backup <backup folder> \
#       --address C... --expect-tag dumto [--relay https://...] --touch-id-sent
#
# It checks: the identity of the app inside the image (check-identity.sh), its signature, that the wallet descriptor and the key file
# in this Mac's container are byte-identical to the backup, that the container's owner record still names app.hiy.mac, and that the
# relay still shows the wallet's tag. --touch-id-sent is the person saying a hiy was signed with Touch ID in the new build: a script
# cannot do that for them. Nothing here proves the new build was the one opened; the person says so by running this.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
dmg=""; backup=""; address=""; tag=""; relay="https://relay-production-46f25af5.up.railway.app"; touch=fail
while [ $# -gt 0 ]; do
  case "$1" in
    --dmg) dmg=$2; shift 2;;
    --backup) backup=$2; shift 2;;
    --address) address=$2; shift 2;;
    --expect-tag) tag=$2; shift 2;;
    --relay) relay=$2; shift 2;;
    --touch-id-sent) touch=pass; shift;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
[ -n "$dmg" ] && [ -n "$backup" ] && [ -n "$address" ] && [ -n "$tag" ] || { echo "usage: see the top of this script" >&2; exit 2; }
container="$HOME/Library/Containers/app.hiy.mac/Data/Library/Application Support/hiy"

work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-record.XXXXXX")
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -p "$work/mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mount" "$dmg"
app="$work/mount/Hiy.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")

identity=fail; "$here/check-identity.sh" "$app" >/dev/null 2>&1 && identity=pass
signature=fail; codesign --verify --deep --strict "$app" >/dev/null 2>&1 && signature=pass

# The two files that hold the wallet. Faces and notes may change on purpose; these may not.
files=pass
for name in wallet-descriptor.json secure-enclave-passkey.json; do
  [ -f "$backup/hiy/$name" ] || { files=fail; continue; }
  [ -f "$container/$name" ] && [ "$(shasum -a 256 < "$backup/hiy/$name")" = "$(shasum -a 256 < "$container/$name")" ] || files=fail
done
owner=fail
plutil -p "$HOME/Library/Containers/app.hiy.mac/.com.apple.containermanagerd.metadata.plist" 2>/dev/null | grep -q '"signingIdentifier":"app.hiy.mac"' && owner=pass
status=fail
( cd "$root/relay" && npm run -s wallet:status -- "$address" "$relay" 2>/dev/null ) | grep -q "^tag  *$tag\$" && status=pass

rec="$here/upgrade-tests/$version.txt"
mkdir -p "$here/upgrade-tests"
cat > "$rec" <<REC
version=$version
dmg_sha256=$(shasum -a 256 "$dmg" | cut -d' ' -f1)
date_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)
git_head=$(git -C "$root" rev-parse --short HEAD)
identity_check=$identity
signature=$signature
container_files=$files
owner_record=$owner
wallet_status=$status
touch_id_sent=$touch
REC
cat "$rec"
for v in $identity $signature $files $owner $status $touch; do [ "$v" = pass ] || { echo "the upgrade test did not pass; do not publish" >&2; exit 1; }; done
echo "recorded. Commit $rec with the release."
