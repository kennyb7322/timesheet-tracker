#!/usr/bin/env bash
# Contract tests for the PHP backend: core (part 1) and deliveries, custody, relay, tracking, fuel, freight (part 2).
#   phase 0: the app must refuse unsafe data directories (SPEC 2.4)      (skip with RB_SKIP_DATADIR=1)
#   phase 0b: PIN guard self-check (php CLI)
#   phase 1: php -S on $PORT (default 8102) with an isolated RB_DATA_DIR / RB_CONFIG, then python3 -m unittest over
#            every tests/contract/test_*.py (test_core, test_delivery, test_fuel_freight)
# The server is always killed on exit.
#   tests/run_contract.sh                          run everything
#   tests/run_contract.sh -k TestRelay             pass extra args to unittest (a test name filter)
#   tests/run_contract.sh test_delivery            run one module (any unittest arguments work)
#   PORT=8103 tests/run_contract.sh                another port
#   RB_BUNDLE=dist-hostinger PORT=8121 tests/run_contract.sh
#                                                  the same tests against the assembled Hostinger bundle: its api/ folder is served
#                                                  (php -S cannot read .htaccess, so deny rules are checked by tools/check_bundle.py)
#   RB_TEST_DEMO=0 tests/run_contract.sh           exploratory: a demo=false baseline (the demo-only tests then fail by design)
#   tests/integration/run_config_matrix.sh         second configurations: demo=false with nothing configured, demo=true with handles set
#   tests/integration/run_soak.sh [threads] [secs] concurrency soak (default 50 threads, 30 s) for SQLite locking
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8102}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-contract.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  pkill -f "php -S 127.0.0.1:${PORT} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

mkdir -p "$TMP/docroot" "$TMP/data"

# Which application tree is served? Default: the source tree. With RB_BUNDLE: the assembled bundle (its api/ via a private router dir,
# because server/dev_router.php finds the API next to itself).
ROUTER="$ROOT/server/dev_router.php"
APPDIR="$ROOT/server/api"
SERVE_ROOT="$TMP/docroot"
if [ -n "${RB_BUNDLE:-}" ]; then
  BUNDLE="$(cd "$RB_BUNDLE" 2>/dev/null && pwd)" || { echo "RB_BUNDLE is not a directory: $RB_BUNDLE" >&2; exit 2; }
  [ -f "$BUNDLE/api/index.php" ] || { echo "RB_BUNDLE has no api/index.php: $BUNDLE" >&2; exit 2; }
  mkdir -p "$TMP/rt"
  cp "$ROOT/server/dev_router.php" "$TMP/rt/dev_router.php"
  ln -s "$BUNDLE/api" "$TMP/rt/api"
  ROUTER="$TMP/rt/dev_router.php"
  APPDIR="$BUNDLE/api"
  SERVE_ROOT="$BUNDLE"
  echo "serving the bundle: $BUNDLE"
fi
# The servers started here never need the network: drop any proxy settings so nothing can leave the machine.
NOPROXY=(env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy)

datadir_phase() {
  local fail=0 name dir want body code pid i
  mkdir -p "$TMP/dd/public_html" "$TMP/dd/home/u/domains/s/public_html" "$TMP/docroot/inside"
  while IFS='|' read -r name dir want; do
    RB_DATA_DIR="$dir" RB_CONFIG=/nonexistent "${NOPROXY[@]}" php -S "127.0.0.1:${PORT}" -t "$TMP/docroot" "$ROUTER" >/dev/null 2>&1 &
    pid=$!
    for i in $(seq 1 25); do curl -s -o /dev/null "http://127.0.0.1:${PORT}/api/health" && break; sleep 0.1; done
    body="$(curl -s -w ' %{http_code}' "http://127.0.0.1:${PORT}/api/health")"
    kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
    code="${body##* }"
    if [ "$code" = "$want" ]; then echo "ok   datadir: $name -> $code"; else echo "FAIL datadir: $name -> $code (wanted $want) $body"; fail=1; fi
  done <<CASES
relative path|rb-data|500
inside the docroot|$TMP/docroot/inside/data|500
the docroot itself|$TMP/docroot|500
under public_html|$TMP/dd/public_html/rb|500
under domains/*/public_html|$TMP/dd/home/u/domains/s/public_html/x|500
inside the app directory|$APPDIR/data|500
with ..|$TMP/dd/../docroot/x|500
outside everything|$TMP/dd/safe|200
CASES
  return $fail
}
if [ -z "${RB_SKIP_DATADIR:-}" ]; then datadir_phase || exit 1; fi

# ---- phase 0b: PIN guard accounting that part 2's endpoints use (no HTTP endpoint of the core exercises it) ----
PGD="$TMP/pinguard"; mkdir -p "$PGD"
RB_API_DIR="$APPDIR" RB_DATA_DIR="$PGD" php "$ROOT/tests/contract/php/pin_guard_check.php" 1 || exit 1
RB_API_DIR="$APPDIR" RB_DATA_DIR="$PGD" RB_NOW_OFFSET=601 php "$ROOT/tests/contract/php/pin_guard_check.php" 2 || exit 1

export RB_CONFIG="$TMP/config.php"
export RB_DATA_DIR="$TMP/data"
export BASE_URL="http://127.0.0.1:${PORT}"
python3 "$ROOT/tests/contract/rbclient.py" write-config "$RB_CONFIG" || exit 2

PHP_CLI_SERVER_WORKERS=4 "${NOPROXY[@]}" php -S "127.0.0.1:${PORT}" -t "$SERVE_ROOT" "$ROUTER" >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
for i in $(seq 1 50); do
  if python3 - "$BASE_URL" <<'PY'
import sys, urllib.request
try:
    urllib.request.urlopen(sys.argv[1] + "/api/health", timeout=1).read()
except Exception:
    sys.exit(1)
PY
  then break; fi
  sleep 0.2
done

cd "$ROOT/tests/contract" || exit 2
if [ "$#" -gt 0 ] && [ "${1#-}" = "$1" ]; then
  python3 -m unittest -v "$@"                                   # module / class / test names
else
  python3 -m unittest discover -s . -p 'test_*.py' -v "$@"      # everything (options such as -k pass through)
fi
STATUS=$?
if [ -s "$RB_DATA_DIR/php-error.log" ]; then
  echo "---- php-error.log ($(wc -l < "$RB_DATA_DIR/php-error.log") lines, tail) ----"
  tail -n 30 "$RB_DATA_DIR/php-error.log"
fi
exit $STATUS
