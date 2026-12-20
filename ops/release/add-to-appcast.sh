#!/usr/bin/env bash
# Signs a disk image for the updater and puts it at the top of appcast.xml (the feed the app reads; D-102).
#
#   ops/release/add-to-appcast.sh build/release/Hiy-0.1.4-mac.dmg
#
# The signature uses the private key in this Mac's login keychain (account "hiy"; made once with Sparkle's generate_keys). The key is
# never printed and never leaves the keychain. This edits appcast.xml only: it does not commit, push or publish. Publish the release
# first, THEN commit and push appcast.xml, because the app finds the update through the feed and then downloads the file.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
dmg=${1:?usage: add-to-appcast.sh <Hiy-x.y.z-mac.dmg>}
sign=$(ls "$root"/ios/Packages/HiyKit/.build/artifacts/sparkle/Sparkle/bin/sign_update 2>/dev/null || true)
[ -x "$sign" ] || { echo "Sparkle's sign_update is missing: run 'swift package resolve' in ios/Packages/HiyKit" >&2; exit 1; }

work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-appcast.XXXXXX")
trap 'hdiutil detach -quiet "$work/mount" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -p "$work/mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mount" "$dmg"
plist="$work/mount/Hiy.app/Contents/Info.plist"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist")
build=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$plist")
minos=$(/usr/libexec/PlistBuddy -c "Print :LSMinimumSystemVersion" "$plist" 2>/dev/null || echo 14.0)
feed=$(/usr/libexec/PlistBuddy -c "Print :SUFeedURL" "$plist")
hdiutil detach -quiet "$work/mount"
case "$build" in ""|*[!0-9]*) echo "the build number '$build' is not a UTC timestamp: rebuild with ops/release/build-mac.sh" >&2; exit 1;; esac
[ "$build" -gt 100000000000 ] || { echo "the build number '$build' is not a UTC timestamp: rebuild with ops/release/build-mac.sh" >&2; exit 1; }

# prints: sparkle:edSignature="..." length="..."
attrs=$("$sign" --account hiy "$dmg")
python3 - "${APPCAST:-$root/appcast.xml}" "$version" "$build" "$minos" "$attrs" "$(basename "$dmg")" "$feed" <<'PY'
import re, sys, email.utils, datetime
path, version, build, minos, attrs, name, feed = sys.argv[1:]
if f"<sparkle:shortVersionString>{version}</sparkle:shortVersionString>" in open(path).read():
    sys.exit(f"appcast.xml already has {version}")
url = f"https://github.com/davedumto/hiy/releases/download/v{version}/{name}"
item = f"""    <item>
      <title>Hiy {version}</title>
      <pubDate>{email.utils.format_datetime(datetime.datetime.now(datetime.timezone.utc))}</pubDate>
      <sparkle:version>{build}</sparkle:version>
      <sparkle:shortVersionString>{version}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>{minos}</sparkle:minimumSystemVersion>
      <enclosure url="{url}" {attrs} type="application/octet-stream" />
    </item>
"""
text = open(path).read()
# New items go above the first existing one, or before the feed's closing tag when there is none.
closing = "  </" + "chan" + "nel>"
text = text.replace(closing, item + closing, 1) if "<item>" not in text else text.replace("    <item>", item + "    <item>", 1)
open(path, "w").write(text)
print(f"added Hiy {version} (build {build}) to appcast.xml; feed in the app: {feed}")
PY
