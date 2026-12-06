<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Fixed-window rate limits stored in SQLite (API 1.4, SPEC 3). Keys are hashes, never raw IPs. */

function rb_rate_scaled(int $limit): int
{
    $scale = (float)rb_cfg('rate_limit_scale', 1.0);
    if ($scale <= 0) return PHP_INT_MAX;
    return max(1, (int)ceil(round($limit * $scale, 6)));
}

/** Hash helper for user/email scoped keys: first 16 hex of sha256. */
function rb_key16(string $s): string
{
    return substr(hash('sha256', $s), 0, 16);
}

function rb_rate_window(int $windowSec): array
{
    $now = rb_now();
    $start = intdiv($now, $windowSec) * $windowSec;
    return [$start, $start + $windowSec - $now];
}

function rb_rate_count(string $bucket, string $key, int $windowSec): array
{
    [$start, $retry] = rb_rate_window($windowSec);
    $n = (int)rb_val('SELECT n FROM rate_limits WHERE bucket=? AND k=? AND window_start=?', [$bucket, $key, $start]);
    return [$n, $retry];
}

/** Increment only. */
function rb_rate_hit(string $bucket, int $limit, int $windowSec, ?string $key = null): void
{
    if (rb_cfg('rate_limit_scale', 1.0) <= 0) return;
    $key ??= rb_ip_hash();
    [$start] = rb_rate_window($windowSec);
    rb_exec('INSERT INTO rate_limits(bucket,k,window_start,n) VALUES(?,?,?,1) ON CONFLICT(bucket,k,window_start) DO UPDATE SET n=n+1', [$bucket, $key, $start]);
}

/** Check only: 429 when the window is already at its limit. */
function rb_rate_peek(string $bucket, int $limit, int $windowSec, ?string $key = null, string $msg = 'Too many requests. Try again later.'): void
{
    if (rb_cfg('rate_limit_scale', 1.0) <= 0) return;
    $key ??= rb_ip_hash();
    [$n, $retry] = rb_rate_count($bucket, $key, $windowSec);
    if ($n >= rb_rate_scaled($limit)) rb_fail_retry($msg, $retry);
}

/** Count then check (the request that makes the count exceed the limit is refused). */
function rb_rate_limit(string $bucket, int $limit, int $windowSec, ?string $key = null, string $msg = 'Too many requests. Try again later.'): void
{
    if (rb_cfg('rate_limit_scale', 1.0) <= 0) return;
    $key ??= rb_ip_hash();
    [$start, $retry] = rb_rate_window($windowSec);
    rb_exec('INSERT INTO rate_limits(bucket,k,window_start,n) VALUES(?,?,?,1) ON CONFLICT(bucket,k,window_start) DO UPDATE SET n=n+1', [$bucket, $key, $start]);
    $n = (int)rb_val('SELECT n FROM rate_limits WHERE bucket=? AND k=? AND window_start=?', [$bucket, $key, $start]);
    if ($n > rb_rate_scaled($limit)) rb_fail_retry($msg, $retry);
}

/** Generic per-request limits applied by the dispatcher before authentication (API 1.4). */
function rb_rate_limit_request(string $method, string $path): void
{
    if ($path === '/health') return;
    if ($method === 'POST' && in_array($path, ['/auth/login', '/auth/signup', '/demo/login'], true)) return; // own buckets in the handlers
    if ($method === 'POST' && $path === '/rides/quote') {
        rb_rate_limit('quote', 240, 60);
        return;
    }
    if ($method === 'GET' || $method === 'HEAD') {
        if (str_starts_with($path, '/track/')) {
            rb_rate_limit('track', 60, 60);
            return;
        }
        $browse = ['/rides/nearby' => 'browse_nearby', '/rides/available' => 'browse_available', '/rides/handoffs' => 'browse_handoffs'];
        if (isset($browse[$path])) {
            rb_rate_limit($browse[$path], 60, 60);
            return;
        }
        rb_rate_limit('read', 600, 60);
        return;
    }
    rb_rate_limit('write', 120, 60);
}

/** Per-user browse budget (called by the browse handlers after authentication). */
function rb_browse_user_limit(string $endpoint, array $user): void
{
    rb_rate_limit('browse_' . $endpoint . '_u', 60, 60, rb_key16('u' . $user['id']));
}

/* ----- ledgers: timestamped hits used for sliding "N within T" quotas (cancel cooldowns) ----- */

function rb_ledger_add(string $bucket, string $key, ?int $ts = null): void
{
    $ts ??= rb_now();
    rb_exec('INSERT INTO rate_limits(bucket,k,window_start,n) VALUES(?,?,?,1) ON CONFLICT(bucket,k,window_start) DO UPDATE SET n=n+1', [$bucket, $key, $ts]);
}

/** @return array{0:int,1:?int,2:?int} count, oldest ts, newest ts within the last $withinSec */
function rb_ledger_stats(string $bucket, string $key, int $withinSec): array
{
    $since = rb_now() - $withinSec;
    $row = rb_one('SELECT COALESCE(SUM(n),0) AS c, MIN(window_start) AS o, MAX(window_start) AS m FROM rate_limits WHERE bucket=? AND k=? AND window_start>?', [$bucket, $key, $since]);
    return [(int)($row['c'] ?? 0), isset($row['o']) ? (int)$row['o'] : null, isset($row['m']) ? (int)$row['m'] : null];
}

/* ----- PIN guard (SPEC 4.4). Call the failure recorder OUTSIDE rb_tx (or commit first): a rollback would erase the count. ----- */

const RB_PIN_WINDOW = 900;      // 15 minutes
const RB_PIN_LOCK = 600;        // 10 minutes
const RB_PIN_USER_MAX = 5;
const RB_PIN_LIFETIME = 25;     // pickup / deliver: wrong tries by everyone over the life of the delivery
const RB_PIN_OFFER_MAX = 30;    // handoff: wrong tries by everyone per offer

function rb_pin_row(int $rideId, string $scope, int $userId): ?array
{
    return rb_one('SELECT * FROM pin_attempts WHERE ride_id=? AND scope=? AND user_id=?', [$rideId, $scope, $userId]);
}

/** Throws 423 (lifetime cap) or 429 (user locked); returns when the caller may try a PIN. */
function rb_pin_guard_assert(int $rideId, string $scope, int $userId): void
{
    if ($scope === 'pickup' || $scope === 'deliver') {
        $tot = rb_pin_row($rideId, $scope, 0);
        if ($tot && (int)$tot['fails'] >= RB_PIN_LIFETIME) {
            rb_fail(423, 'Too many wrong PIN attempts on this delivery. Ask the sender for a new PIN.');
        }
    }
    $row = rb_pin_row($rideId, $scope, $userId);
    $now = rb_now();
    if ($row && (int)$row['locked_until'] > $now) {
        $mins = max(1, (int)ceil(((int)$row['locked_until'] - $now) / 60));
        rb_fail_retry("Too many wrong PIN attempts. Try again in $mins minute" . ($mins === 1 ? '' : 's') . '.', (int)$row['locked_until'] - $now);
    }
}

/** Record a wrong PIN. Returns attempts left; throws 429 when this try starts the lock. */
function rb_pin_guard_fail(int $rideId, string $scope, int $userId): int
{
    $now = rb_now();
    $left = rb_tx(function () use ($rideId, $scope, $userId, $now) {
        $row = rb_pin_row($rideId, $scope, $userId);
        $fails = $row ? (int)$row['fails'] : 0;
        $wstart = $row ? (int)$row['window_start'] : 0;
        if (!$row || $fails === 0 || $wstart + RB_PIN_WINDOW <= $now) {
            $fails = 0;
            $wstart = $now;
        }
        $fails++;
        $locked = 0;
        if ($fails >= RB_PIN_USER_MAX) {
            $locked = $now + RB_PIN_LOCK;
            $fails = 0;
            $wstart = 0;
        }
        rb_exec('INSERT INTO pin_attempts(ride_id,scope,user_id,fails,window_start,locked_until,updated_at) VALUES(?,?,?,?,?,?,?)
                 ON CONFLICT(ride_id,scope,user_id) DO UPDATE SET fails=excluded.fails, window_start=excluded.window_start, locked_until=excluded.locked_until, updated_at=excluded.updated_at',
            [$rideId, $scope, $userId, $fails, $wstart, $locked, $now]);
        rb_exec('INSERT INTO pin_attempts(ride_id,scope,user_id,fails,window_start,locked_until,updated_at) VALUES(?,?,0,1,?,0,?)
                 ON CONFLICT(ride_id,scope,user_id) DO UPDATE SET fails=fails+1, updated_at=excluded.updated_at',
            [$rideId, $scope, $now, $now]);
        return $locked > 0 ? -1 : RB_PIN_USER_MAX - $fails;
    });
    if ($left < 0) {
        rb_fail_retry('Too many wrong PIN attempts. Try again in ' . (RB_PIN_LOCK / 60) . ' minutes.', RB_PIN_LOCK);
    }
    return (int)$left;
}

/** Wrong tries recorded for the ride+scope by everyone (lifetime for pickup/deliver, per offer for handoff). */
function rb_pin_guard_total(int $rideId, string $scope): int
{
    $row = rb_pin_row($rideId, $scope, 0);
    return $row ? (int)$row['fails'] : 0;
}

/** A correct PIN resets this user's counter (not the ride-wide total). */
function rb_pin_guard_reset(int $rideId, string $scope, int $userId): void
{
    rb_exec('DELETE FROM pin_attempts WHERE ride_id=? AND scope=? AND user_id=?', [$rideId, $scope, $userId]);
}

/** Delete every user's rows (and the ride-wide total) for the scope: used on rotate, and on offer create/withdraw/accept. */
function rb_pin_guard_clear(int $rideId, string $scope): void
{
    rb_exec('DELETE FROM pin_attempts WHERE ride_id=? AND scope=?', [$rideId, $scope]);
}
