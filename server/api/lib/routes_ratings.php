<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/** Receipt (API 3.6): rider or a driver with a leg. */
function rb_receipt(array $ride, array $viewer, string $view): array
{
    $rj = rb_ride_json($ride, $viewer, $view);   // address detail follows the caller's view
    $status = (string)$ride['status'];
    $final = $status === 'completed';
    $fare = $final ? (float)$ride['final_fare'] : ($status === 'cancelled' ? 0.0 : (float)$ride['fare_estimate']);
    $quote = json_decode((string)$ride['fare_json'], true);
    $lines = $status === 'cancelled' ? [] : (is_array($quote['lines'] ?? null) ? $quote['lines'] : []);
    if ($final && $ride['mode'] === 'hourly') {
        [, $actual] = rb_final_fare($ride, (int)$ride['completed_at']);
        if ($actual) {
            $lines = array_map(static fn($l) => $l['key'] === 'hourly' ? $actual : $l, $lines);
        }
    }
    $tip = (float)$ride['tip'];
    $paid = (float)rb_val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE ride_id=? AND status='paid'", [$ride['id']]);
    $issued = $final ? (int)$ride['completed_at'] : rb_now();
    $drv = $ride['driver_id'] !== null ? rb_user_row((int)$ride['driver_id']) : null;
    $ref = (string)$ride['payment_reference'];
    $method = (string)$ride['payment_method'];
    return [
        'receipt_no' => sprintf('RB-%06d', (int)$ride['id']),
        'ride_id' => (int)$ride['id'],
        'kind' => (string)$ride['kind'],
        'mode' => (string)$ride['mode'],
        'tier' => (string)$ride['tier'],
        'status' => $status,
        'final' => $final,
        'issued_at' => rb_iso($issued),
        'created_at' => rb_iso((int)$ride['created_at']),
        'completed_at' => $ride['completed_at'] !== null ? rb_iso((int)$ride['completed_at']) : null,
        'pickup_address' => $rj['pickup_address'],
        'dropoff_address' => $rj['dropoff_address'],
        'scheduled_time' => (string)$ride['scheduled_time'],
        'driver_name' => $drv ? (string)$drv['name'] : '',
        'leg_count' => (int)rb_val("SELECT COUNT(*) FROM ride_legs WHERE ride_id=? AND status!='cancelled'", [$ride['id']]),
        'lines' => array_values($lines),
        'fare_total' => round($fare, 2),
        'tip' => round($tip, 2),
        'total' => round($fare + $tip, 2),
        'payment_method' => $method,
        'payment_label' => rb_pay_label($method),
        'payment_status' => (string)$ride['payment_status'],
        'payment_reference' => $ref,
        'paid_amount' => round($paid, 2),
        'demo' => $ref === 'demo' || ($ref === '' && rb_demo_on() && $method !== 'cash'),
    ];
}

function rb_register_routes_ratings(): void
{
    rb_route('POST', '/rides/{id}/rate', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        rb_ride_tick($id);
        $uid = (int)$user['id'];
        $res = rb_tx(function () use ($user, $uid, $id, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            $isRider = (int)$r['rider_id'] === $uid;
            if (!$isRider && rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]) === null) rb_fail(404, 'Ride not found');
            $stars = rb_v_int($b, 'stars', 1, 5);
            $tip = rb_has($b, 'tip') ? round((float)rb_v_num($b, 'tip', 0.0, 100.0), 2) : 0.0;
            $comment = rb_v_str($b, 'comment', 0, 200, false);
            if (!$isRider && $tip > 0) rb_fail(422, 'Only riders can tip', 'tip');
            if ($r['status'] !== 'completed') rb_fail(409, 'You can rate a trip once it is completed');
            $rateeId = $isRider ? ($r['driver_id'] !== null ? (int)$r['driver_id'] : 0) : (int)$r['rider_id'];
            $ratee = $rateeId ? rb_user_row($rateeId) : null;
            if (!$ratee) rb_fail(409, 'There is nobody to rate on this trip');
            $now = rb_now();
            $charged = $isRider && $tip > 0 && rb_val("SELECT 1 FROM payments WHERE ride_id=? AND status IN ('pending','paid') LIMIT 1", [$id]) === null;
            rb_conflict(function () use ($id, $uid, $rateeId, $stars, $tip, $charged, $comment, $now) {
                rb_exec('INSERT INTO ratings(ride_id,rater_id,ratee_id,stars,tip,tip_charged,comment,created_at) VALUES(?,?,?,?,?,?,?,?)',
                    [$id, $uid, $rateeId, $stars, $tip, $charged ? 1 : 0, $comment, $now]);
            }, 'You already rated this ride');
            if ($ratee['demo_slot'] === null) {
                $sum = (int)$ratee['rating_sum'] + $stars;
                $cnt = (int)$ratee['rating_count'] + 1;
                rb_exec('UPDATE users SET rating_sum=?, rating_count=?, rating=? WHERE id=?', [$sum, $cnt, round($sum / $cnt, 2), $rateeId]);
                $ratee = rb_user_row($rateeId);
            }
            if ($charged) rb_exec('UPDATE rides SET tip=?, updated_at=? WHERE id=?', [$tip, $now, $id]);
            return ['stars' => $stars, 'tip' => $tip, 'charged' => $charged, 'comment' => $comment, 'ratee' => $ratee];
        });
        return [
            'ok' => true, 'stars' => $res['stars'], 'tip' => (float)$res['tip'], 'tip_charged' => $res['charged'], 'comment' => $res['comment'],
            'ratee' => ['id' => (int)$res['ratee']['id'], 'rating' => round((float)$res['ratee']['rating'], 2), 'rating_count' => (int)$res['ratee']['rating_count']],
        ];
    });

    rb_route('GET', '/rides/{id}/receipt', function (array $p) {
        $user = rb_auth();
        $r = rb_ride_load($p['id'], true);
        if (!$r) rb_fail(404, 'Ride not found');
        $view = rb_ride_view($r, $user);
        if ($view !== 'owner' && $view !== 'involved') rb_fail(404, 'Ride not found');
        return rb_receipt($r, $user, $view);
    });
}
