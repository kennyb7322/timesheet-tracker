#!/usr/bin/env bash
# Assemble a self-contained docroot for local testing: the built frontend (frontend/dist) plus the PHP API (server/api).
# Usage: tools/assemble_dev.sh [outdir]      default outdir: dist-dev/ (git-ignored)
# Serve it with:  php -S 127.0.0.1:PORT -t dist-dev dist-dev/dev_router.php
# The data directory is never inside the docroot: pass RB_DATA_DIR (an absolute path) when starting the server.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/dist-dev}"
if [ ! -f "$ROOT/frontend/dist/index.html" ]; then
  echo "frontend/dist is missing: run 'npm --prefix frontend run build' first" >&2
  exit 1
fi
rm -rf "$OUT"
mkdir -p "$OUT/api"
cp -a "$ROOT/frontend/dist/." "$OUT/"
cp -a "$ROOT/server/api/." "$OUT/api/"
rm -f "$OUT/api/config.php"            # a local config never travels with the assembled tree
cp "$ROOT/server/dev_router.php" "$OUT/dev_router.php"
[ -f "$ROOT/server/htaccess.docroot" ] && cp "$ROOT/server/htaccess.docroot" "$OUT/.htaccess"
[ -d "$OUT/assets" ] && [ -f "$ROOT/server/htaccess.assets" ] && cp "$ROOT/server/htaccess.assets" "$OUT/assets/.htaccess"
echo "assembled $OUT"
