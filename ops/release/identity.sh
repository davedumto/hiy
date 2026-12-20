#!/usr/bin/env bash
# Prints the parts of an app's code identity that decide whether macOS lets a new version open the old version's wallet:
# the signing identifier, how it is signed, the team, the bundle id and the entitlements that name data (sandbox,
# keychain and application groups). The build hash is left out on purpose: an ad hoc signed app has a new one every build.
#
#   ops/release/identity.sh path/to/Hiy.app
set -euo pipefail
app=${1:?usage: identity.sh path/to/Hiy.app}
info=$(codesign -dv --verbose=4 "$app" 2>&1)
ident=$(printf '%s\n' "$info" | sed -n 's/^Identifier=//p')
sig=$(printf '%s\n' "$info" | sed -n 's/^Signature=//p')
[ -n "$sig" ] || sig=developer-signed
team=$(printf '%s\n' "$info" | sed -n 's/^TeamIdentifier=//p')
bundle=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$app/Contents/Info.plist")
ents=$(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert json -o - - 2>/dev/null || echo '{}')
keys=$(printf '%s' "$ents" | python3 -c 'import json,sys; print(" ".join(sorted(json.load(sys.stdin).keys())))')
printf 'identifier=%s\nsignature=%s\nteam=%s\nbundle-id=%s\nentitlements=%s\n' "$ident" "$sig" "$team" "$bundle" "$keys"
