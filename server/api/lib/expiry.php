<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Expiry and recovery (SPEC 4.5): no ride is stuck forever. Evaluated lazily on every read/mutation and hourly in housekeeping. */

/** @return array{do:string,note:string,flag?:bool,at?:int}|null */
function rb_expire_check(array $r, int $now): ?array
{
    $st = $r['status'];
    if ($st === 'requested') {
        $limit = $r['scheduled_at'] !== null ? (int)$r['scheduled_at'] + 1800 : (int)$r['queued_at'] + 1800;
        return $now > $limit ? ['do' => 'cancel', 'note' => 'No driver found'] : null;
    }
    if ($st === 'accepted' || $st === 'arriving') {
        $base = max((int)$r['activity_at'], $r['scheduled_at'] !== null ? (int)$r['scheduled_at'] : 0);
        return $now > $base + 10800 ? ['do' => 'cancel', 'note' => 'Driver did not start the trip', 'flag' => true] : null;
    }
    if ($st !== 'in_progress') return null;
    $started = $r['started_at'] !== null ? (int)$r['started_at'] : (int)$r['activity_at'];
    if ($r['mode'] === 'hourly') {
        if ($r['end_requested_at'] !== null && $now > (int)$r['end_requested_at'] + 1800) {
            return ['do' => 'complete', 'at' => max((int)$r['end_requested_at'], $started), 'note' => 'Hire ended by rider'];
        }
        $end = $started + (int)round((float)$r['duration_hours'] * 3600);
        if ($now > $end + 10800) return ['do' => 'complete', 'at' => $end, 'note' => 'Auto-completed after the booked time'];
        return null;
    }
    $idle = $r['kind'] === 'delivery' ? 172800 : 43200;
    return $now > (int)$r['activity_at'] + $idle ? ['do' => 'cancel', 'note' => 'Auto-closed: no activity', 'flag' => true] : null;
}

function rb_expire_apply(array $r): void
{
    try {
        rb_tx(function () use ($r) {
            $cur = rb_one('SELECT * FROM rides WHERE id=?', [$r['id']]);
            if (!$cur || $cur['status'] !== $r['status']) return;
            $a = rb_expire_check($cur, rb_now());
            if ($a === null) return;
            if ($a['do'] === 'cancel') {
                rb_ride_cancel_system($cur, $a['note'], (bool)($a['flag'] ?? false));
            } else {
                rb_ride_finish($cur, null, 'system', (int)$a['at'], $cur['kind'] === 'delivery' ? 'delivered' : 'completed', $a['note']);
            }
        });
    } catch (RbApiError $e) {
        // lost a race with a normal transition: nothing to do
    }
}

function rb_expire_tick(int $id): void
{
    if (rb_in_tx()) return;
    $r = rb_one('SELECT * FROM rides WHERE id=?', [$id]);
    if ($r && rb_expire_check($r, rb_now()) !== null) rb_expire_apply($r);
}

/** For list endpoints: expire up to $max of the given ride ids that are due. */
function rb_expire_many(array $ids, int $max = 10): void
{
    if (rb_in_tx() || !$ids) return;
    $ids = array_values(array_unique(array_map('intval', $ids)));
    $now = rb_now();
    $done = 0;
    foreach (array_chunk($ids, 100) as $chunk) {
        $in = implode(',', array_fill(0, count($chunk), '?'));
        foreach (rb_all("SELECT * FROM rides WHERE id IN ($in) AND status IN ('requested','accepted','arriving','in_progress')", $chunk) as $r) {
            if ($done >= $max) return;
            if (rb_expire_check($r, $now) !== null) {
                rb_expire_apply($r);
                $done++;
            }
        }
    }
}

/** Housekeeping sweep (SQL-prefiltered, bounded). */
function rb_expire_sweep(int $max = 200): void
{
    $now = rb_now();
    $rows = rb_all("SELECT * FROM rides WHERE status IN ('requested','accepted','arriving','in_progress') AND (
        (status='requested' AND COALESCE(scheduled_at, queued_at) + 1800 < :now)
        OR (status IN ('accepted','arriving') AND MAX(activity_at, COALESCE(scheduled_at,0)) + 10800 < :now)
        OR (status='in_progress' AND (
            (mode='hourly' AND (COALESCE(started_at, activity_at) + CAST(duration_hours*3600 AS INTEGER) + 10800 < :now
                OR (end_requested_at IS NOT NULL AND end_requested_at + 1800 < :now)))
            OR (mode='dropoff' AND kind!='delivery' AND activity_at + 43200 < :now)
            OR (mode='dropoff' AND kind='delivery' AND activity_at + 172800 < :now)))
        ) ORDER BY id LIMIT " . (int)$max, [":now" => $now]);
    foreach ($rows as $r) {
        if (rb_expire_check($r, $now) !== null) rb_expire_apply($r);
    }
}
