#!/usr/bin/env bash
# Publishes a Mac release: the GitHub release, then the update feed. Every installed app finds a release through the feed within
# the hour, so this refuses unless the checks pass (D-102). Nothing here is skipped by a flag except the typing confirmation.
#
#   ops/release/publish-mac.sh <version> --notes-file <file> [--yes]
#
# Refuses unless: on main, nothing uncommitted, main equals origin/main; the image and its checksum are there; the image's
# version is <version>; the upgrade-test record passes for this exact image (check-record.sh); the identity check passes now;
# the release and the feed entry do not exist yet. Then, in this order so a failure leaves nothing live: sign the image
# (a keychain dialog may ask once; click Always Allow), create the GitHub release, check the file downloads, commit and push
# the feed. If it stops after signing, appcast.xml has an uncommitted entry: restore it with  git show HEAD:appcast.xml > appcast.xml
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
version=${1:?usage: publish-mac.sh <version> --notes-file <file> [--yes]}; shift
notes=""; yes=no
while [ $# -gt 0 ]; do
  case "$1" in
    --notes-file) notes=$2; shift 2;;
    --yes) yes=yes; shift;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
[ -n "$notes" ] && [ -f "$notes" ] || { echo "give the release notes with --notes-file <file>" >&2; exit 2; }
fail() { echo "refusing to publish $version: $1" >&2; exit 1; }
dmg="$root/build/release/Hiy-$version-mac.dmg"

[ -f "$dmg" ] || fail "$dmg does not exist (ops/release/build-mac.sh)"
( cd "$root/build/release" && shasum -a 256 -c "Hiy-$version-mac.dmg.sha256" >/dev/null 2>&1 ) || fail "the checksum file does not match the image"
"$here/check-record.sh" "$version" "$dmg"

cd "$root"
[ "$(git branch --show-current)" = main ] || fail "not on main"
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "uncommitted changes (commit or restore them first)"
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main is not the same as origin/main (push or pull first)"
git ls-files --error-unmatch "ops/release/upgrade-tests/$version.txt" >/dev/null 2>&1 || fail "the upgrade-test record is not committed"
! grep -q "<sparkle:shortVersionString>$version<" appcast.xml || fail "appcast.xml already lists $version"
! gh release view "v$version" --repo davedumto/hiy >/dev/null 2>&1 || fail "release v$version already exists"

work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-publish.XXXXXX")
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -p "$work/mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mount" "$dmg"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$work/mount/Hiy.app/Contents/Info.plist")" = "$version" ] || fail "the image holds a different version"
"$here/check-identity.sh" "$work/mount/Hiy.app" >/dev/null || fail "the identity check failed (docs/ops/upgrade-safety.md)"
hdiutil detach -quiet "$work/mount"

if [ "$yes" != yes ]; then
  printf 'This publishes Hiy %s to every tester. Type the version to continue: ' "$version"
  read -r answer
  [ "$answer" = "$version" ] || fail "not confirmed"
fi

"$here/add-to-appcast.sh" "$dmg"
gh release create "v$version" "$dmg" "$dmg.sha256" --repo davedumto/hiy --target main --title "Hiy $version for Mac (testnet)" --notes-file "$notes"
code=$(curl -sIL -o /dev/null -w '%{http_code}' "https://github.com/davedumto/hiy/releases/download/v$version/Hiy-$version-mac.dmg")
[ "$code" = 200 ] || fail "the release file answers $code; the feed was NOT pushed (appcast.xml has an uncommitted entry)"
git add appcast.xml
git commit -q -m "release: feed entry for $version"
git push -q origin main
echo "published Hiy $version: release and feed are live"
