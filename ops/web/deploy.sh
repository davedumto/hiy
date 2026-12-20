#!/usr/bin/env bash
# Builds web/passkey-domain and deploys the result to the existing Vercel project (hiy-passkey).
# The build runs here, where shared/ and ios/ are, because Vercel's build machine only sees the uploaded folder. It uses the Node
# version pinned in web/passkey-domain/.nvmrc (24, which Vercel also supports), through fnm, so it does not depend on whatever Node
# this Mac has. What is uploaded is the finished static site plus vercel.json's routes and headers, with Next's inline scripts hashed
# into the content security policy.
#   ops/web/deploy.sh            build, stage, deploy to production
#   ops/web/deploy.sh --stage    build and stage only (prints the staging folder)
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
web="$root/web/passkey-domain"
stage="${HIY_WEB_STAGE:-${TMPDIR:-/tmp}/hiy-web-stage}"
node_version="$(tr -d '[:space:]' < "$web/.nvmrc")"
[ -f "$web/.vercel/project.json" ] || { echo "web/passkey-domain is not linked to the Vercel project (run vercel link there once)" >&2; exit 1; }
command -v fnm >/dev/null || { echo "fnm is needed to run the pinned Node $node_version (brew install fnm)" >&2; exit 1; }
run24() { (cd "$web" && fnm exec --using="$node_version" "$@"); }

run24 node --version >&2
run24 npm run build >&2
rm -rf "$stage" && mkdir -p "$stage/.vercel"
cp -R "$web/out/." "$stage/"
cp "$web/.vercel/project.json" "$stage/.vercel/project.json"
python3 - "$web/vercel.json" "$stage/vercel.base.json" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
c["buildCommand"] = ""
c["outputDirectory"] = "."
json.dump(c, open(sys.argv[2], "w"), indent=2)
PY
node "$root/ops/web/csp.mjs" "$stage" "$stage/vercel.base.json" "$stage/vercel.json"
rm -f "$stage/vercel.base.json"
echo "$stage"
[ "${1:-}" = "--stage" ] && exit 0
cd "$stage" && vercel deploy --prod --yes
