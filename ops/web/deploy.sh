#!/usr/bin/env bash
# Builds web/passkey-domain and deploys the result to the existing Vercel project (hiy-passkey).
# The build runs here, where shared/ and ios/ are, because Vercel's build machine only sees the uploaded folder (and runs an
# older Node than this repo). What is uploaded is the finished static site plus vercel.json's routes and headers.
#   ops/web/deploy.sh            build, stage, deploy to production
#   ops/web/deploy.sh --stage    build and stage only (prints the staging folder)
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
web="$root/web/passkey-domain"
stage="${HIY_WEB_STAGE:-${TMPDIR:-/tmp}/hiy-web-stage}"
[ -f "$web/.vercel/project.json" ] || { echo "web/passkey-domain is not linked to the Vercel project (run vercel link there once)" >&2; exit 1; }
(cd "$web" && npm run build >&2)
rm -rf "$stage" && mkdir -p "$stage/.vercel"
cp -R "$web/dist/." "$stage/"
rm -f "$stage/.gitignore"
cp "$web/.vercel/project.json" "$stage/.vercel/project.json"
python3 - "$web/vercel.json" "$stage/vercel.json" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
c["buildCommand"] = ""
c["outputDirectory"] = "."
json.dump(c, open(sys.argv[2], "w"), indent=2)
PY
echo "$stage"
[ "${1:-}" = "--stage" ] && exit 0
cd "$stage" && vercel deploy --prod --yes
