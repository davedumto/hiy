#!/usr/bin/env bash
# Points this clone's git at the committed hooks in .githooks (pre-push runs ops/dev/check.sh).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
git -C "$root" config core.hooksPath .githooks
chmod +x "$root/.githooks/"* "$root/ops/dev/check.sh"
echo "Installed: git now runs $(git -C "$root" config core.hooksPath)/pre-push before every push."
