#!/usr/bin/env bash
# Local run: build the frontend if needed, assemble a docroot (frontend + PHP API) and serve it with PHP's built-in server.
#   ./start.sh                  http://127.0.0.1:3000   (APP_PORT, APP_HOST to change; demo mode on)
#   REBUILD=1 ./start.sh        force a frontend rebuild
#   RB_DEMO=0 ./start.sh        demo off (payments other than cash then need handles or a Stripe key: docs/DEPLOY.md)
# Needs php 8.1+ with pdo_sqlite, and node + npm for the first build. Data (database, key, proof photos) goes to ./rb-data (git-ignored).
# For production use the Hostinger bundle (tools/build_hostinger.py) or the Dockerfile; this server is single-purpose and not hardened.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"

HOST="${APP_HOST:-127.0.0.1}"
PORT="${APP_PORT:-3000}"

# Optional port guard used on some shared workstations; harmless when the file is absent.
if [ -f /usr/local/lib/workshop-devguard.sh ]; then
  # shellcheck disable=SC1091
  source /usr/local/lib/workshop-devguard.sh
  devguard_acquire "$PORT"
fi

command -v php >/dev/null || { echo "php (8.1 or newer, with pdo_sqlite) is required" >&2; exit 1; }
php -r 'exit(extension_loaded("pdo_sqlite") ? 0 : 1);' || { echo "the php pdo_sqlite extension is required" >&2; exit 1; }

needs_build() {
  [ -n "${REBUILD:-}" ] && return 0
  [ -f frontend/dist/index.html ] || return 0
  # any source newer than the last build?
  [ -n "$(find frontend/src frontend/public frontend/index.html frontend/demo.html frontend/vite.config.js frontend/package.json -newer frontend/dist/index.html -print -quit 2>/dev/null)" ]
}

if needs_build; then
  command -v npm >/dev/null || { echo "npm is required to build the frontend" >&2; exit 1; }
  echo "Building frontend..."
  [ -d frontend/node_modules ] || npm --prefix frontend ci --no-audit --no-fund || npm --prefix frontend install --legacy-peer-deps --no-audit --no-fund
  npm --prefix frontend run build
fi

tools/assemble_dev.sh "$ROOT/dist-dev" >/dev/null

export RB_DATA_DIR="${RB_DATA_DIR:-$ROOT/rb-data}"      # absolute, outside the docroot (dist-dev) and the app folder
mkdir -p "$RB_DATA_DIR"
export RB_DEMO="${RB_DEMO:-1}"
export PHP_CLI_SERVER_WORKERS="${PHP_CLI_SERVER_WORKERS:-4}"

echo "RideshareB on http://$HOST:$PORT  (demo=$RB_DEMO, data in $RB_DATA_DIR)"
exec php -S "$HOST:$PORT" -t dist-dev dist-dev/dev_router.php
