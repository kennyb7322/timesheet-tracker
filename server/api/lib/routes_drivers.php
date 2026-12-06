<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

function rb_register_routes_drivers(): void
{
    rb_route('POST', '/drivers/online', function () {
        $u = rb_auth();
        rb_require_driver($u);
        $b = rb_body();
        $online = rb_v_bool($b, 'is_online', true);
        $hasLat = rb_has($b, 'lat');
        $hasLng = rb_has($b, 'lng');
        $lat = $lng = null;
        if ($hasLat || $hasLng) {
            if (!$hasLat || !$hasLng) rb_fail(422, 'Send both lat and lng', $hasLat ? 'lng' : 'lat');
            $lat = rb_v_num($b, 'lat', -90.0, 90.0);
            $lng = rb_v_num($b, 'lng', -180.0, 180.0);
        }
        $uid = (int)$u['id'];
        $row = rb_tx(function () use ($uid, $online, $lat, $lng) {
            $now = rb_now();
            if ($online) {
                if ((int)rb_val('SELECT COUNT(*) FROM vehicles WHERE driver_id=?', [$uid]) === 0) rb_fail(409, 'Add a vehicle first');
                if ($lat !== null) rb_exec('UPDATE users SET is_online=1, position_at=?, current_lat=?, current_lng=? WHERE id=?', [$now, $lat, $lng, $uid]);
                else rb_exec('UPDATE users SET is_online=1, position_at=? WHERE id=?', [$now, $uid]);
            } else {
                rb_exec('UPDATE users SET is_online=0, position_at=NULL, current_lat=NULL, current_lng=NULL WHERE id=?', [$uid]);
            }
            return rb_user_row($uid);
        });
        return [
            'is_online' => (bool)$row['is_online'],
            'lat' => $row['current_lat'] !== null ? (float)$row['current_lat'] : null,
            'lng' => $row['current_lng'] !== null ? (float)$row['current_lng'] : null,
            'heartbeat_seconds' => 60,
        ];
    });

    rb_route('GET', '/drivers/vehicles', function () {
        $u = rb_auth();
        rb_require_driver($u);
        return array_map('rb_vehicle_json', rb_all('SELECT * FROM vehicles WHERE driver_id=? ORDER BY id', [$u['id']]));
    });

    rb_route('POST', '/drivers/vehicles', function () {
        $u = rb_auth();
        rb_require_driver($u);
        $b = rb_body();
        $make = rb_v_str($b, 'make', 1, 40);
        $model = rb_v_str($b, 'model', 1, 40);
        $year = rb_v_int($b, 'year', 1980, (int)gmdate('Y') + 1, false, 2020);
        $color = rb_v_str($b, 'color', 0, 24, false);
        $plate = rb_v_str($b, 'plate', 0, 12, false);
        $tier = rb_v_enum($b, 'tier', RB_TIERS, 'standard');
        $seats = rb_v_int($b, 'seats', 1, 15, false, $tier === 'cargo' ? 2 : 4);
        $uid = (int)$u['id'];
        $max = (int)$u['is_demo'] === 1 ? 3 : 5;
        $vid = rb_tx(function () use ($uid, $max, $make, $model, $year, $color, $plate, $seats, $tier) {
            $n = (int)rb_val('SELECT COUNT(*) FROM vehicles WHERE driver_id=?', [$uid]);
            if ($n >= $max) rb_fail(409, 'Vehicle limit reached');
            rb_exec('INSERT INTO vehicles(driver_id,make,model,year,color,plate,seats,tier,is_default,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
                [$uid, $make, $model, $year, $color, $plate, $seats, $tier, $n === 0 ? 1 : 0, rb_now()]);
            return rb_last_id();
        });
        rb_send(201, rb_vehicle_json(rb_one('SELECT * FROM vehicles WHERE id=?', [$vid])));
    });

    rb_route('DELETE', '/drivers/vehicles/{id}', function (array $p) {
        $u = rb_auth();
        rb_require_driver($u);
        $uid = (int)$u['id'];
        rb_tx(function () use ($uid, $p) {
            $v = rb_one('SELECT * FROM vehicles WHERE id=? AND driver_id=?', [$p['id'], $uid]);
            if (!$v) rb_fail(404, 'Vehicle not found');
            foreach (rb_all("SELECT vehicle_json FROM ride_legs WHERE driver_id=? AND status='active'", [$uid]) as $l) {
                $j = json_decode((string)$l['vehicle_json'], true);
                if (is_array($j) && (int)($j['id'] ?? 0) === (int)$v['id']) rb_fail(409, 'Vehicle is in use by an active job');
            }
            rb_exec('DELETE FROM vehicles WHERE id=?', [$v['id']]);
            $left = rb_val('SELECT id FROM vehicles WHERE driver_id=? ORDER BY id LIMIT 1', [$uid]);
            if ($left === null) {
                rb_exec('UPDATE users SET is_online=0, position_at=NULL, current_lat=NULL, current_lng=NULL WHERE id=?', [$uid]);
            } elseif ((int)$v['is_default'] === 1) {
                rb_exec('UPDATE vehicles SET is_default=1 WHERE id=?', [$left]);
            }
        });
        return ['ok' => true];
    });

    rb_route('GET', '/drivers/earnings', function () {
        $u = rb_auth();
        rb_require_driver($u);
        return rb_driver_earnings((int)$u['id']);
    });
}

/** Earnings (API 3.9): a relay's fare is split equally between its legs; only paid rides count towards gross/take-home. */
function rb_driver_earnings(int $uid): array
{
    $rows = rb_all("SELECT r.id, r.kind, r.final_fare, r.tip, r.payment_status, r.driver_id,
                      (SELECT COUNT(*) FROM ride_legs l2 WHERE l2.ride_id=r.id AND l2.status!='cancelled') AS legs
                    FROM rides r WHERE r.status='completed' AND EXISTS (SELECT 1 FROM ride_legs l WHERE l.ride_id=r.id AND l.driver_id=?)", [$uid]);
    $gross = $unpaid = $tips = $unsettled = 0.0;
    $paidTrips = 0;
    $kinds = ['ride' => 0, 'delivery' => 0, 'freight' => 0];
    foreach ($rows as $r) {
        $share = (float)$r['final_fare'] / max(1, (int)$r['legs']);
        $final = (int)$r['driver_id'] === $uid;
        $kinds[$r['kind']] = ($kinds[$r['kind']] ?? 0) + 1;
        if ($r['payment_status'] === 'paid') {
            $gross += $share;
            $paidTrips++;
            if ($final) $tips += (float)$r['tip'];
        } else {
            $unpaid += $share;
            if ($final) $unsettled += (float)$r['tip'];
        }
    }
    $unsettled += (float)rb_val("SELECT COALESCE(SUM(g.tip),0) FROM ratings g JOIN rides r ON r.id=g.ride_id
                                 WHERE g.ratee_id=? AND g.tip_charged=0 AND g.tip>0 AND r.status='completed' AND r.driver_id=?", [$uid, $uid]);
    $fuel = (float)rb_val('SELECT COALESCE(SUM(total),0) FROM fuel_logs WHERE driver_id=?', [$uid]);
    $gross = round($gross, 2);
    $take = round(round($gross * 0.85, 2) + $tips, 2);
    return [
        'completed_trips' => count($rows),
        'paid_trips' => $paidTrips,
        'gross' => $gross,
        'service_fee' => round($gross * RB_SERVICE_FEE_RATE, 2),
        'take_home' => $take,
        'tips' => round($tips, 2),
        'unpaid_gross' => round($unpaid, 2),
        'unsettled_tips' => round($unsettled, 2),
        'fuel_spend' => round($fuel, 2),
        'net_after_fuel' => round($take - $fuel, 2),
        'jobs_by_kind' => $kinds,
    ];
}
