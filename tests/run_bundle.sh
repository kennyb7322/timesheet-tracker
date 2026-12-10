#!/usr/bin/env bash
# Verifies the assembled Hostinger bundle (build it first: python3 tools/build_hostinger.py).
#   1. tools/check_bundle.py            structure, reserved terms, secrets, .htaccess policy and simulated rewrite rules, zip equals tree
#   2. contract tests                   tests/run_contract.sh against the bundle's own api/ folder (RB_BUNDLE)
#   3. browser spec                     tests/e2e/pkg_bundle.cjs: manifest, no inline scripts, the app and demo.html under the exact
#                                       .htaccess headers (CSP), the service worker precaching and working offline
# Usage:  tests/run_bundle.sh                 everything (about 4 minutes; the contract tests take most of it)
#         SKIP_CONTRACT=1 tests/run_bundle.sh the quick parts only
#         PORT=8121 (default)   BUNDLE=dist-hostinger (default)   ZIP=rideshareb-hostinger.zip
# The server is always killed on exit and never reaches beyond localhost (proxy settings are dropped).
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8121}"
BUNDLE="${BUNDLE:-$ROOT/dist-hostinger}"
ZIP="${ZIP:-$ROOT/rideshareb-hostinger.zip}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-bundle.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  pkill -f "php -S 127.0.0.1:${PORT} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM
[ -f "$BUNDLE/index.html" ] || { echo "no bundle at $BUNDLE: run python3 tools/build_hostinger.py first" >&2; exit 2; }
STATUS=0

echo "=== 1. bundle checks"
ZIPARG=(); [ -f "$ZIP" ] && ZIPARG=(--zip "$ZIP")
python3 "$ROOT/tools/check_bundle.py" "$BUNDLE" "${ZIPARG[@]}" >"$TMP/check.log" 2>&1 || STATUS=1
grep -E "^FAIL" "$TMP/check.log"; tail -n 1 "$TMP/check.log"

if [ -z "${SKIP_CONTRACT:-}" ]; then
  echo "=== 2. contract tests against the bundle (port $PORT)"
  RB_BUNDLE="$BUNDLE" PORT="$PORT" "$ROOT/tests/run_contract.sh" >"$TMP/contract.log" 2>&1 || STATUS=1
  grep -E "^(FAIL|ERROR)|^FAILED" "$TMP/contract.log" | head -n 20
  grep -E "^(ok +datadir|ok +pin guard)" "$TMP/contract.log" | sed 's/^/  /' | head -n 3
  grep -E "^Ran |^OK$|^FAILED" "$TMP/contract.log"
fi

echo "=== 3. browser spec against the bundle (port $PORT)"
mkdir -p "$TMP/rt" "$TMP/data" "$TMP/docroot"
cp "$ROOT/server/dev_router.php" "$TMP/rt/dev_router.php"
ln -s "$BUNDLE/api" "$TMP/rt/api"
RB_DATA_DIR="$TMP/data" RB_CONFIG=/nonexistent RB_DEMO=1 RB_RATE_LIMIT_SCALE=100 PHP_CLI_SERVER_WORKERS=4 \
  env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy \
  php -S "127.0.0.1:${PORT}" -t "$BUNDLE" "$TMP/rt/dev_router.php" >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:${PORT}/api/health" && break; sleep 0.2; done
if ! curl -s "http://127.0.0.1:${PORT}/api/health" | grep -q '"demo":true'; then
  echo "server did not come up in demo mode" >&2; tail -20 "$TMP/server.log" >&2; exit 1
fi
BASE="http://127.0.0.1:${PORT}" BUNDLE="$BUNDLE" node "$ROOT/tests/e2e/pkg_bundle.cjs" || STATUS=1

echo
if [ "$STATUS" -eq 0 ]; then echo "bundle verification: ALL PASSED"; else echo "bundle verification: FAILED"; fi
exit "$STATUS"
