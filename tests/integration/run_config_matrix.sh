#!/usr/bin/env bash
# Runs tests/integration/config_matrix.py against two fresh servers (fresh data dirs):
#   port $PORT_NODEMO (default 8122): demo=false, no handles, no Stripe key (config file only)
#   port $PORT_DEMO   (default 8123): demo=true, handles + Stripe key supplied through RB_* env vars (they must still never surface)
# Servers are always killed on exit.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PORT_NODEMO="${PORT_NODEMO:-8122}"
PORT_DEMO="${PORT_DEMO:-8123}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rb-matrix.XXXXXX")"
PIDS=""
cleanup() {
  for p in $PIDS; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done
  pkill -f "php -S 127.0.0.1:${PORT_NODEMO} " 2>/dev/null
  pkill -f "php -S 127.0.0.1:${PORT_DEMO} " 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

wait_up() {
  for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$1/api/health" && return 0; sleep 0.2; done
  return 1
}

STATUS=0

# ---- configuration 1: demo=false, nothing configured, via the config file only
mkdir -p "$TMP/n/docroot" "$TMP/n/data"
cat > "$TMP/n/config.php" <<'PHP'
<?php
if (!defined('RB_APP')) { http_response_code(404); exit; }
return ['demo' => false, 'rate_limit_scale' => 100, 'handles' => ['cashapp' => '', 'venmo' => '', 'paypal' => '', 'zelle' => ''], 'stripe_secret' => ''];
PHP
(
  export RB_CONFIG="$TMP/n/config.php" RB_DATA_DIR="$TMP/n/data" BASE_URL="http://127.0.0.1:${PORT_NODEMO}"
  unset RB_DEMO RB_HANDLE_CASHAPP RB_HANDLE_VENMO RB_HANDLE_PAYPAL RB_HANDLE_ZELLE RB_STRIPE_SECRET
  PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:${PORT_NODEMO}" -t "$TMP/n/docroot" "$ROOT/server/dev_router.php" >"$TMP/n/server.log" 2>&1 &
  echo $! > "$TMP/n/pid"
  wait_up "$PORT_NODEMO" || { echo "server (nodemo) did not start"; exit 2; }
  python3 "$ROOT/tests/integration/config_matrix.py" nodemo
) ; rc=$?; [ -f "$TMP/n/pid" ] && PIDS="$PIDS $(cat "$TMP/n/pid")"
[ $rc -ne 0 ] && STATUS=1
[ -s "$TMP/n/data/php-error.log" ] && { echo "---- php-error.log (nodemo)"; tail -n 20 "$TMP/n/data/php-error.log"; }

# ---- configuration 2: demo=true while handles and a Stripe key are present (environment variables)
mkdir -p "$TMP/d/docroot" "$TMP/d/data"
cat > "$TMP/d/config.php" <<'PHP'
<?php
if (!defined('RB_APP')) { http_response_code(404); exit; }
return ['demo' => true, 'rate_limit_scale' => 100];
PHP
(
  export RB_CONFIG="$TMP/d/config.php" RB_DATA_DIR="$TMP/d/data" BASE_URL="http://127.0.0.1:${PORT_DEMO}"
  export RB_DEMO=1 RB_HANDLE_CASHAPP='$leakcash' RB_HANDLE_VENMO=leak-venmo RB_HANDLE_PAYPAL=leak-paypal RB_HANDLE_ZELLE=leak@zelle.test RB_STRIPE_SECRET=sk_test_leakkey
  PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:${PORT_DEMO}" -t "$TMP/d/docroot" "$ROOT/server/dev_router.php" >"$TMP/d/server.log" 2>&1 &
  echo $! > "$TMP/d/pid"
  wait_up "$PORT_DEMO" || { echo "server (demo) did not start"; exit 2; }
  python3 "$ROOT/tests/integration/config_matrix.py" demo
) ; rc=$?; [ -f "$TMP/d/pid" ] && PIDS="$PIDS $(cat "$TMP/d/pid")"
[ $rc -ne 0 ] && STATUS=1
[ -s "$TMP/d/data/php-error.log" ] && { echo "---- php-error.log (demo)"; tail -n 20 "$TMP/d/data/php-error.log"; }
exit $STATUS
