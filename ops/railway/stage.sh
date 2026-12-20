#!/usr/bin/env bash
# Builds a clean folder to deploy from: the relay's source and the deployed contract list, nothing else.
# No .env, no node_modules, no database, no keys. Prints the folder's path.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=${1:-$(mktemp -d "${TMPDIR:-/tmp}/hiy-relay-stage.XXXXXX")}
mkdir -p "$out/relay" "$out/contracts"
rsync -a --delete --exclude node_modules --exclude dist --exclude data --exclude '.env' --exclude '.env.*' --exclude '*.sqlite*' "$root/relay/" "$out/relay/"
cp "$root/relay/.env.example" "$out/relay/.env.example"
rsync -a --delete "$root/contracts/deployments" "$out/contracts/"
cp "$here/Dockerfile" "$out/"
mkdir -p "$out/.railway" && cp "$here/.railway/railway.ts" "$out/.railway/railway.ts"
# Refuse to hand back a folder that holds anything that looks like a key.
if grep -rEl 'S[A-Z2-7]{55}' "$out" >/dev/null 2>&1; then echo "refusing: something in $out looks like a Stellar secret key" >&2; exit 1; fi
echo "$out"
