#!/usr/bin/env bash
# Contract tests for the PHP backend core (BE part 1). Starts php -S on 8101 with an isolated data dir,
# runs tests/contract (python3 -m unittest), and always kills the server.
#   tests/run_contract.sh                 run everything
#   tests/run_contract.sh -k TestRides    pass extra args to unittest
#   PORT=8102 tests/run_contract.sh       another port
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8101}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-contract.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  # also stop php workers that may outlive the parent
  pkill -f "php -S 127.0.0.1:${PORT} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

mkdir -p "$TMP/docroot" "$TMP/data"
export RB_CONFIG="$TMP/config.php"
export RB_DATA_DIR="$TMP/data"
export BASE_URL="http://127.0.0.1:${PORT}"
python3 "$ROOT/tests/contract/rbclient.py" write-config "$RB_CONFIG" || exit 2

PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:${PORT}" -t "$TMP/docroot" "$ROOT/server/dev_router.php" >"$TMP/server.log" 2>&1 &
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
python3 -m unittest discover -s . -p 'test_*.py' -v "$@"
STATUS=$?
if [ "$STATUS" -ne 0 ] && [ -f "$RB_DATA_DIR/php-error.log" ]; then
  echo "---- php-error.log (tail) ----"; tail -n 30 "$RB_DATA_DIR/php-error.log"
fi
exit $STATUS
