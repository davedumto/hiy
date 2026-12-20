#!/usr/bin/env bash
# Builds the Mac app as a disk image (.dmg) that can be put on GitHub Releases and opened on another Mac. No Apple Developer Program:
# the app is ad hoc signed (not notarized), so macOS asks for "Open Anyway" once (see README, "Install Hiy for Mac").
#
#   ops/release/build-mac.sh [output folder]      default: build/release
#
# The build number is the UTC time: the updater compares build numbers, not the version name (D-102).
# Prints the disk image path and its SHA-256. It does not publish anything; see docs/releasing.md.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=${1:-"$root/build/release"}
work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-release.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

xcodebuild -project "$root/ios/HiyApp.xcodeproj" -scheme HiyMac -configuration Release -derivedDataPath "$work/dd" \
  ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO \
  CURRENT_PROJECT_VERSION="$(date -u +%Y%m%d%H%M%S)" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= ENABLE_HARDENED_RUNTIME=NO \
  build >"$work/build.log" 2>&1 || { tail -30 "$work/build.log" >&2; echo "build failed" >&2; exit 1; }

app="$work/dd/Build/Products/Release/Hiy.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
codesign --verify --deep --strict "$app"
sig=$(codesign -dv "$app" 2>&1 | sed -n 's/^Signature=//p')
[ "$sig" = "adhoc" ] || { echo "expected an ad hoc signature, got: $sig" >&2; exit 1; }
# The code identity must match the last published release, or a wallet made by that version may not open (docs/ops/upgrade-safety.md).
"$here/check-identity.sh" "$app"
# Nothing in the bundle may point back at this machine or this account.
if grep -rIl "$HOME" "$app" >/dev/null 2>&1; then echo "the bundle mentions $HOME" >&2; exit 1; fi

dmg="$out/Hiy-$version-mac.dmg"
rm -f "$dmg" "$dmg.sha256"
# The window shows Hiy next to a shortcut to Applications, so installing is one drag.
stage="$work/dmg"
mkdir -p "$stage"
ditto "$app" "$stage/Hiy.app"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -volname "Hiy $version" -srcfolder "$stage" -format UDZO -fs HFS+ -ov "$dmg"
hdiutil verify -quiet "$dmg"
# What is inside the image must still pass the signature check.
mount="$work/mount"
mkdir -p "$mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$dmg"
codesign --verify --deep --strict "$mount/Hiy.app" || { hdiutil detach -quiet "$mount"; echo "the app inside the image fails its signature check" >&2; exit 1; }
hdiutil detach -quiet "$mount"
( cd "$out" && shasum -a 256 "$(basename "$dmg")" >"$(basename "$dmg").sha256" )

echo "archs:        $(lipo -archs "$app/Contents/MacOS/Hiy")"
echo "signature:    $sig"
echo "entitlements: $(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -extract 'com\.apple\.security\.app-sandbox' raw - 2>/dev/null | sed 's/^/app-sandbox=/')"
echo "url scheme:   $(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$app/Contents/Info.plist")"
echo "image:        $dmg ($(du -h "$dmg" | cut -f1))"
cat "$dmg.sha256"
