#!/usr/bin/env bash
# Browser tests for the RideshareB frontend (delivery, freight, driver app, public tracking, demo.html) with Playwright (CommonJS specs).
#   1. builds the frontend           2. assembles dist-dev/ (frontend/dist + server/api) with tools/assemble_dev.sh
#   3. starts the PHP server on $PORT against a throwaway data dir (demo mode, fast demo timeline, no rate limits)
#   4. runs every spec at every viewport; screenshots go to docs/screenshots/    5. always kills the server
# Usage:  tests/run_e2e.sh                       everything at 390x844, 360x800 and 1280x800
#         SPECS="fe2_driver" tests/run_e2e.sh    one spec        VIEWPORTS="390x844" tests/run_e2e.sh    one viewport
#         PORT=8112 (default)   SKIP_BUILD=1   SHOTS=0 (no screenshots)   RB_E2E_MOCK=1 (use tests/e2e/mock_full.cjs instead of PHP)
#         SPECS=fe3_explore                the long exploratory walk-through (a fresh sign-up through every rider and driver flow, ~3 min per viewport);
#                                          add LIGHT=1 for the light theme. Run one viewport per server: its driver step takes any open request.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8112}"
VIEWPORTS="${VIEWPORTS:-390x844 360x800 1280x800}"
SPECS="${SPECS:-fe2_rider fe2_delivery fe2_driver fe2_track fe2_demo fe2_a11y fe4_review fe4_handles}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-e2e.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  if [ -n "${LIVE_PID:-}" ]; then kill "$LIVE_PID" 2>/dev/null; wait "$LIVE_PID" 2>/dev/null; fi
  pkill -f "127.0.0.1:${PORT} " 2>/dev/null
  pkill -f "127.0.0.1:${LIVE_PORT:-0} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  [ -d "$ROOT/frontend/node_modules" ] || npm --prefix "$ROOT/frontend" ci >/dev/null || { echo "npm ci failed" >&2; exit 1; }
  npm --prefix "$ROOT/frontend" run build >"$TMP/build.log" 2>&1 || { tail -20 "$TMP/build.log" >&2; echo "frontend build failed" >&2; exit 1; }
fi

if [ "${RB_E2E_MOCK:-0}" = "1" ]; then
  node "$ROOT/tests/e2e/mock_full.cjs" "$PORT" >"$TMP/server.log" 2>&1 &
  SERVER_PID=$!
else
  "$ROOT/tools/assemble_dev.sh" "$ROOT/dist-dev" >/dev/null || exit 1
  mkdir -p "$TMP/data"
  RB_DATA_DIR="$TMP/data" RB_CONFIG=/nonexistent RB_DEMO=1 RB_DEMO_SPEED=10 RB_DEMO_AUTODISPATCH_SECONDS=0 RB_RATE_LIMIT_SCALE=100 \
    PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:${PORT}" -t "$ROOT/dist-dev" "$ROOT/dist-dev/dev_router.php" >"$TMP/server.log" 2>&1 &
  SERVER_PID=$!
  # A second server with demo OFF and payment handles configured (specs that need real-money screens read BASE_LIVE).
  LIVE_PORT="${LIVE_PORT:-$((PORT + 100))}"
  mkdir -p "$TMP/data-live"
  RB_DATA_DIR="$TMP/data-live" RB_CONFIG=/nonexistent RB_DEMO=0 RB_HANDLE_VENMO=rb-venmo RB_HANDLE_ZELLE=pay@example.test RB_RATE_LIMIT_SCALE=100 \
    PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:${LIVE_PORT}" -t "$ROOT/dist-dev" "$ROOT/dist-dev/dev_router.php" >"$TMP/live.log" 2>&1 &
  LIVE_PID=$!
fi
for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:${PORT}/api/health" && break; sleep 0.2; done
if ! curl -s "http://127.0.0.1:${PORT}/api/health" | grep -q '"demo":true'; then
  echo "server did not come up in demo mode on port ${PORT}" >&2; tail -20 "$TMP/server.log" >&2; exit 1
fi

FAILED=()
for vp in $VIEWPORTS; do
  for spec in $SPECS; do
    echo "=== ${spec} @ ${vp}"
    if BASE="http://127.0.0.1:${PORT}" BASE_LIVE="http://127.0.0.1:${LIVE_PORT:-0}" VP="$vp" SHOTS="${SHOTS:-1}" node "$ROOT/tests/e2e/${spec}.cjs"; then :; else FAILED+=("${spec}@${vp}"); fi
  done
done

echo
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "FAILED: ${FAILED[*]}"
  exit 1
fi
echo "All e2e specs passed at: ${VIEWPORTS}"
