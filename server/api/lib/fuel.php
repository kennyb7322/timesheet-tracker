<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Driver fuel log (API 3.9): list, add, delete and totals. Earnings (fuel_spend, net_after_fuel) read this table in routes_drivers.php. */

const RB_FUEL_MAX_LOGS = 2000;
const RB_FUEL_MAX_LOGS_DEMO = 50;

function rb_fuel_json(array $f): array
{
    return [
        'id' => (int)$f['id'],
        'driver_id' => (int)$f['driver_id'],
        'date' => (string)$f['date'],
        'gallons' => (float)$f['gallons'],
        'price_per_gallon' => (float)$f['price_per_gallon'],
        'total' => (float)$f['total'],
        'odometer' => $f['odometer'] !== null ? (int)$f['odometer'] : null,
        'station' => (string)$f['station'],
        'created_at' => rb_iso((int)$f['created_at']),
    ];
}

/** `YYYY-MM-DD` (default today UTC, at most one day ahead so a driver east of UTC can log "today"). */
function rb_fuel_date(array $b): string
{
    $now = rb_now();
    if (!rb_has($b, 'date')) return gmdate('Y-m-d', $now);
    $d = $b['date'];
    if (!is_string($d) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', trim($d), $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
        rb_fail(422, 'Date must be YYYY-MM-DD', 'date');
    }
    $d = trim($d);
    if ((int)$m[1] < 2000) rb_fail(422, 'Date is too far in the past', 'date');
    if ($d > gmdate('Y-m-d', $now + 86400)) rb_fail(422, 'Date cannot be in the future', 'date');
    return $d;
}

function rb_register_fuel(): void
{
    rb_route('GET', '/drivers/fuel/summary', function () {
        $u = rb_auth();
        rb_require_driver($u);
        $row = rb_one('SELECT COALESCE(SUM(total),0) AS spend, COALESCE(SUM(gallons),0) AS gallons, COUNT(*) AS n FROM fuel_logs WHERE driver_id=?', [(int)$u['id']]);
        $spend = round((float)$row['spend'], 2);
        $gallons = round((float)$row['gallons'], 3);
        return [
            'spend' => $spend,
            'gallons' => $gallons,
            'avg_price' => $gallons > 0 ? round($spend / $gallons, 3) : 0.0,
            'logs_count' => (int)$row['n'],
        ];
    });

    rb_route('GET', '/drivers/fuel', function () {
        $u = rb_auth();
        rb_require_driver($u);
        $limit = 100;
        $lq = rb_query('limit');
        if ($lq !== null && $lq !== '') {
            if (!preg_match('/^\d{1,4}$/D', $lq) || (int)$lq < 1 || (int)$lq > 200) rb_fail(422, 'Limit must be between 1 and 200', 'limit');
            $limit = (int)$lq;
        }
        $rows = rb_all('SELECT * FROM fuel_logs WHERE driver_id=? ORDER BY date DESC, id DESC LIMIT ' . $limit, [(int)$u['id']]);
        return array_map('rb_fuel_json', $rows);
    });

    rb_route('POST', '/drivers/fuel', function () {
        $u = rb_auth();
        rb_require_driver($u);
        $b = rb_body();
        $date = rb_fuel_date($b);
        $gallons = (float)rb_v_num($b, 'gallons', 0.0, 200.0);
        if ($gallons <= 0) rb_fail(422, 'Gallons must be more than 0 and at most 200', 'gallons');
        $price = (float)rb_v_num($b, 'price_per_gallon', 0.0, 20.0);
        if ($price <= 0) rb_fail(422, 'Price per gallon must be more than 0 and at most 20', 'price_per_gallon');
        $calc = rb_money($gallons * $price);
        $total = $calc;
        if (rb_has($b, 'total')) {
            $total = rb_money((float)rb_v_num($b, 'total', 0.0, 10000.0));
            if (abs($total - $calc) > 1.00 + 1e-9) rb_fail(422, 'Total does not match gallons x price (within 1.00)', 'total');
        }
        $odometer = rb_v_int($b, 'odometer', 0, 2000000, false, null);
        $station = rb_v_str($b, 'station', 0, 60, false);
        $uid = (int)$u['id'];
        $max = (int)$u['is_demo'] === 1 ? RB_FUEL_MAX_LOGS_DEMO : RB_FUEL_MAX_LOGS;
        $fid = rb_tx(function () use ($uid, $max, $date, $gallons, $price, $total, $odometer, $station) {
            if ((int)rb_val('SELECT COUNT(*) FROM fuel_logs WHERE driver_id=?', [$uid]) >= $max) rb_fail(409, 'Fuel log limit reached');
            rb_exec('INSERT INTO fuel_logs(driver_id,date,gallons,price_per_gallon,total,odometer,station,created_at) VALUES(?,?,?,?,?,?,?,?)',
                [$uid, $date, $gallons, $price, $total, $odometer, $station, rb_now()]);
            return rb_last_id();
        });
        rb_send(201, rb_fuel_json(rb_one('SELECT * FROM fuel_logs WHERE id=?', [$fid]) ?? []));
    });

    rb_route('DELETE', '/drivers/fuel/{id}', function (array $p) {
        $u = rb_auth();
        rb_require_driver($u);
        $n = rb_exec('DELETE FROM fuel_logs WHERE id=? AND driver_id=?', [$p['id'], (int)$u['id']]);
        if ($n !== 1) rb_fail(404, 'Fuel log not found');
        return ['ok' => true];
    });
}
