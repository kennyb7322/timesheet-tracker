#!/usr/bin/env bash
# Concurrency soak: php -S with $WORKERS workers (default 16) on $PORT (default 8123), fresh data dir, then soak.py
# (default 50 threads for 30 s). Config: demo=true, rate limits scaled up so they do not mask locking problems.
#   tests/integration/run_soak.sh [threads] [seconds]        env: PORT, WORKERS, DEMO=0 to soak with demo=false
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PORT="${PORT:-8123}"
WORKERS="${WORKERS:-16}"
DEMO="${DEMO:-1}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-soak.XXXXXX")"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  pkill -f "php -S 127.0.0.1:${PORT} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM
mkdir -p "$TMP/docroot" "$TMP/data"
DEMO_PHP=true; [ "$DEMO" = "0" ] && DEMO_PHP=false
cat > "$TMP/config.php" <<PHP
<?php
if (!defined('RB_APP')) { http_response_code(404); exit; }
return ['demo' => $DEMO_PHP, 'rate_limit_scale' => 1000, 'demo_autodispatch_seconds' => 0];
PHP
export RB_CONFIG="$TMP/config.php" RB_DATA_DIR="$TMP/data" BASE_URL="http://127.0.0.1:${PORT}"
PHP_CLI_SERVER_WORKERS="$WORKERS" php -S "127.0.0.1:${PORT}" -t "$TMP/docroot" "$ROOT/server/dev_router.php" >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do curl -s -o /dev/null "$BASE_URL/api/health" && break; sleep 0.2; done
echo "server: php -S :$PORT with $WORKERS workers, demo=$DEMO_PHP, cpus=$(nproc)"
python3 "$ROOT/tests/integration/soak.py" "${1:-50}" "${2:-30}"
STATUS=$?
if grep -qiE "fatal|warning|notice|deprecated" "$TMP/server.log" 2>/dev/null; then echo "---- server.log notices"; grep -iE "fatal|warning|notice|deprecated" "$TMP/server.log" | head -10; STATUS=1; fi
exit $STATUS
