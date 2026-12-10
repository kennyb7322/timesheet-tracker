<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Deterministic hourly housekeeping (SPEC 3). Runs after the response is sent; the request whose guarded
 * UPDATE of meta.last_housekeeping changes one row does the work, the others skip. No randomness.
 */

function rb_housekeeping(): void
{
    $now = rb_now();
    $n = rb_exec("UPDATE meta SET v=? WHERE k='last_housekeeping' AND CAST(v AS INTEGER) < ?", [(string)$now, $now - 3600]);
    if ($n !== 1) return;
    rb_exec("DELETE FROM rate_limits WHERE window_start < ? AND bucket != 'login_ok'", [$now - 2 * 86400]);
    rb_exec("DELETE FROM rate_limits WHERE window_start < ? AND bucket = 'login_ok'", [$now - (RB_LOGIN_FAMILIAR_DAYS + 1) * 86400]);   // familiar sign-in sources
    rb_exec("DELETE FROM pin_attempts WHERE ride_id IN (SELECT id FROM rides WHERE status IN ('completed','cancelled') AND COALESCE(completed_at, cancelled_at, updated_at) < ?)", [$now - 2 * 86400]);
    // proof photos: 30 days after completion (24 h for demo partitions)
    $rows = rb_all("SELECT id, proof_file FROM rides WHERE proof_file IS NOT NULL AND completed_at IS NOT NULL AND
                    ((demo_pair='' AND completed_at < ?) OR (demo_pair!='' AND completed_at < ?)) LIMIT 200", [$now - 30 * 86400, $now - 86400]);
    foreach ($rows as $r) {
        rb_proof_delete((string)$r['proof_file']);
        rb_exec('UPDATE rides SET proof_file=NULL, proof_bytes=0 WHERE id=?', [$r['id']]);
    }
    // drivers without a heartbeat for an hour go offline and lose their coordinates
    rb_exec('UPDATE users SET is_online=0, current_lat=NULL, current_lng=NULL, position_at=NULL WHERE demo_slot IS NULL AND is_online=1 AND (position_at IS NULL OR position_at < ?)', [$now - 3600]);
    rb_expire_sweep(200);
    rb_demo_purge_pairs();
}

/** Called from the shutdown handler. Never throws. */
function rb_housekeeping_after_response(): void
{
    try {
        if (!($GLOBALS['rb_db_used'] ?? false)) return;
        rb_housekeeping();
    } catch (Throwable $e) {
        @error_log('[rideshareb] housekeeping failed: ' . $e->getMessage());
    }
}

/** One app.log line: time method path status ms ip_hash. No bodies, tokens or PINs. */
function rb_log_request(float $startedAt): void
{
    try {
        $dir = rb_data_dir();
        $path = rb_request_path();
        $path = (string)preg_replace('#^/track/.*$#', '/track/*', $path);
        $line = gmdate('Y-m-d\TH:i:s\Z') . ' ' . rb_method() . ' ' . $path . ' ' . (int)($GLOBALS['rb_response_status'] ?? http_response_code()) . ' '
            . (int)round((microtime(true) - $startedAt) * 1000) . 'ms ' . rb_ip_hash() . "\n";
        $file = $dir . '/app.log';
        if (is_file($file) && filesize($file) > 2_000_000) @rename($file, $dir . '/app.log.1');
        @file_put_contents($file, $line, FILE_APPEND | LOCK_EX);
    } catch (Throwable $e) {
    }
}
