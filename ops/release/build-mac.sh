#!/bin/sh
# Builds the Mac app as a zip that can be put on GitHub Releases and opened on another Mac. No Apple Developer Program:
# the app is ad hoc signed (not notarized), so macOS asks for "Open Anyway" once (see README, "Install Hiy for Mac").
#
#   ops/release/build-mac.sh [output folder]      default: build/release
#
# Prints the zip path and its SHA-256. It does not publish anything; see docs/releasing.md.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=${1:-"$root/build/release"}
work=$(mktemp -d "${TMPDIR:-/tmp}/hiy-release.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

xcodebuild -project "$root/ios/HiyApp.xcodeproj" -scheme HiyMac -configuration Release -derivedDataPath "$work/dd" \
  ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= ENABLE_HARDENED_RUNTIME=NO \
  build >"$work/build.log" 2>&1 || { tail -30 "$work/build.log" >&2; echo "build failed" >&2; exit 1; }

app="$work/dd/Build/Products/Release/Hiy.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
codesign --verify --deep --strict "$app"
sig=$(codesign -dv "$app" 2>&1 | sed -n 's/^Signature=//p')
[ "$sig" = "adhoc" ] || { echo "expected an ad hoc signature, got: $sig" >&2; exit 1; }
# Nothing in the bundle may point back at this machine or this account.
if grep -rIl "$HOME" "$app" >/dev/null 2>&1; then echo "the bundle mentions $HOME" >&2; exit 1; fi

zip="$out/Hiy-$version-mac.zip"
rm -f "$zip" "$zip.sha256"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
( cd "$out" && shasum -a 256 "$(basename "$zip")" >"$(basename "$zip").sha256" )

echo "archs:        $(lipo -archs "$app/Contents/MacOS/Hiy")"
echo "signature:    $sig"
echo "entitlements: $(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -extract 'com\.apple\.security\.app-sandbox' raw - 2>/dev/null | sed 's/^/app-sandbox=/')"
echo "url scheme:   $(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$app/Contents/Info.plist")"
echo "zip:          $zip ($(du -h "$zip" | cut -f1))"
cat "$zip.sha256"
