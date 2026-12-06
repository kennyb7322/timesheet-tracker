<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Demo auto-dispatch and lazy timeline (SPEC 6.4), plus the demo market (6.5). No cron: every read or mutation of a
 * ride runs rb_demo_tick() first and replays whatever steps are due, inside one transaction, with the scheduled instants
 * as event timestamps.
 *
 * Plain rides and freight are handled here end to end. Deliveries share the dispatch and the `arriving` step and then
 * call these hooks (registered by part 2, delivery.php), each `fn(array $ride, int $at): void`, run INSIDE the tick's
 * transaction and responsible for their own guarded UPDATE and custody event (the simulated driver row is
 * rb_sim_driver((int)$ride['demo_driver_id'])):
 *   demo.delivery.start           arriving -> in_progress  (event pickup_verified, verified)
 *   demo.delivery.handoff_offer   relay deliveries only, at t0+50/s
 *   demo.delivery.handoff_accept  relay deliveries only, at t0+52/s
 *   demo.delivery.complete        in_progress -> completed (event delivered, proof photo for door deliveries)
 * A missing hook stalls that delivery (it then expires normally).
 */

function rb_demo_speed(): float
{
    return max(0.01, (float)rb_cfg('demo_speed', 1.0));
}

/** A live, eligible human (non-simulated) driver of the ride's partition exists. */
function rb_demo_human_driver_ready(array $ride): bool
{
    $rows = rb_all('SELECT * FROM users WHERE demo_pair=? AND demo_slot IS NULL AND deleted_at IS NULL AND is_online=1 AND position_at>=?
                    AND role IN (\'driver\',\'both\') AND id!=? LIMIT 20', [(string)$ride['demo_pair'], rb_now() - 300, (int)$ride['rider_id']]);
    foreach ($rows as $u) {
        foreach (rb_driver_vehicles((int)$u['id']) as $v) {
            if (rb_vehicle_fits($v, $ride)) return true;
        }
    }
    return false;
}

/** When a simulated driver should take the request; NULL when auto-dispatch is off. */
function rb_demo_dispatch_time(array $ride): ?int
{
    if (!rb_demo_on()) return null;
    $a = (int)rb_cfg('demo_autodispatch_seconds', 20);
    if ($a <= 0 || !empty($ride['synthetic'])) return null;
    $now = rb_now();
    if (!empty($ride['preferred_driver_id'])) {
        $p = rb_user_row((int)$ride['preferred_driver_id']);
        if ($p && !rb_is_sim_driver($p)) return $now + max($a, 120);
        return $now + $a;
    }
    if (rb_demo_human_driver_ready($ride)) return $now + max($a, 60);
    return $now + $a;
}

function rb_demo_t0(array $r): int
{
    if ($r['demo_go'] !== null) return (int)$r['demo_go'];
    if ($r['demo_t0'] !== null) return (int)$r['demo_t0'];
    $d = $r['demo_dispatch_at'] !== null ? (int)$r['demo_dispatch_at'] : (int)$r['accepted_at'];
    return max($d, (int)($r['scheduled_at'] ?? 0));
}

/**
 * Can the simulation run this relay delivery's hand-off? It needs two different simulated drivers whose vehicles serve the tier
 * (standard and xl have several; lux and cargo have one each). Otherwise the relay is skipped and the delivery runs as a
 * single leg, which is legal: a relay that never handed off still pays the estimate (SPEC 5.4).
 */
function rb_demo_relay_possible(array $ride): bool
{
    $n = 0;
    foreach (rb_demo_sim_defs() as $d) {
        if (rb_vehicle_serves((string)$d[2], (string)$ride['tier'])) $n++;
    }
    return $n >= 2;
}

/** The next due step of a simulated-driver ride: ['name'=>..., 'at'=>int] or null. */
function rb_demo_next_step(array $r): ?array
{
    $s = rb_demo_speed();
    if ($r['status'] === 'requested') {
        if ($r['demo_dispatch_at'] === null || !empty($r['synthetic'])) return null;
        return ['name' => 'dispatch', 'at' => (int)$r['demo_dispatch_at']];
    }
    if ($r['demo_driver_id'] === null) return null;
    $t0 = rb_demo_t0($r);
    if ($r['status'] === 'accepted') return ['name' => 'arriving', 'at' => $t0 + (int)round(15 / $s)];
    if ($r['status'] === 'arriving') return ['name' => 'start', 'at' => $t0 + (int)round(30 / $s)];
    if ($r['status'] === 'in_progress') {
        if ($r['kind'] === 'delivery' && (int)$r['relay'] === 1 && rb_demo_relay_possible($r)) {
            $legs = (int)rb_val('SELECT COUNT(*) FROM ride_legs WHERE ride_id=?', [$r['id']]);
            if ($legs < 2) {
                if ((int)$r['handoff_open'] === 0) return ['name' => 'handoff_offer', 'at' => $t0 + (int)round(50 / $s)];
                return ['name' => 'handoff_accept', 'at' => $t0 + (int)round(52 / $s)];
            }
        }
        return ['name' => 'complete', 'at' => $t0 + (int)round(75 / $s)];
    }
    return null;
}

function rb_demo_tick(int $id): void
{
    if (!rb_demo_on() || rb_in_tx()) return;
    $r = rb_one('SELECT * FROM rides WHERE id=?', [$id]);
    if ($r) rb_demo_tick_row($r);
}

/** @param array<int> $ids */
function rb_demo_tick_many(array $ids, int $max = 10): void
{
    if (!rb_demo_on() || rb_in_tx() || !$ids) return;
    $ids = array_values(array_unique(array_map('intval', $ids)));
    $in = implode(',', array_fill(0, count($ids), '?'));
    $n = 0;
    foreach (rb_all("SELECT * FROM rides WHERE id IN ($in) AND status IN ('requested','accepted','arriving','in_progress')", $ids) as $r) {
        if ($n >= $max) break;
        if (rb_demo_tick_row($r)) $n++;
    }
}

/** @return bool whether work was due */
function rb_demo_tick_row(array $r): bool
{
    $now = rb_now();
    if (rb_hook_has('demo.tick')) rb_hook_run('demo.tick', $r, $now);
    if (!in_array($r['status'], ['requested', 'accepted', 'arriving', 'in_progress'], true)) return false;
    $step = rb_demo_next_step($r);
    if ($step === null || $step['at'] > $now) return false;
    try {
        rb_tx(function () use ($r) {
            for ($i = 0; $i < 8; $i++) {
                $cur = rb_one('SELECT * FROM rides WHERE id=?', [$r['id']]);
                if (!$cur) return;
                $st = rb_demo_next_step($cur);
                if ($st === null || $st['at'] > rb_now()) return;
                if (!rb_demo_run_step($cur, $st)) return;
            }
        });
    } catch (RbApiError $e) {
        // a human action won the race: leave it
    }
    return true;
}

function rb_demo_pick_driver(array $ride): ?array
{
    if (!empty($ride['preferred_driver_id'])) {
        $p = rb_user_row((int)$ride['preferred_driver_id']);
        if ($p && rb_is_sim_driver($p)) return $p;
    }
    foreach ([1, 2, 3, 4, 5] as $slot) {
        $d = rb_sim_driver($slot);
        if (!$d) continue;
        foreach (rb_driver_vehicles((int)$d['id']) as $v) {
            if ($v['tier'] === $ride['tier'] && rb_vehicle_fits($v, $ride)) return $d;
        }
    }
    foreach ([1, 2, 3, 4, 5] as $slot) {
        $d = rb_sim_driver($slot);
        if ($d && rb_pick_vehicle((int)$d['id'], $ride)) return $d;
    }
    return null;
}

/** Execute one due step inside the tick's transaction. Returns false to stop the loop. */
function rb_demo_run_step(array $r, array $step): bool
{
    $id = (int)$r['id'];
    $at = (int)$step['at'];
    $now = rb_now();
    $sim = $r['demo_driver_id'] !== null ? rb_user_row((int)$r['demo_driver_id']) : null;
    switch ($step['name']) {
        case 'dispatch':
            rb_demo_seed();
            $d = rb_demo_pick_driver($r);
            if (!$d) return false;
            $veh = rb_pick_vehicle((int)$d['id'], $r);
            if (!$veh) return false;
            $t0 = max($at, (int)($r['scheduled_at'] ?? 0));
            $n = rb_exec("UPDATE rides SET status='accepted', driver_id=?, accepted_at=?, activity_at=?, updated_at=?, demo_driver_id=?, demo_t0=?, preferred_driver_id=NULL
                          WHERE id=? AND status='requested' AND demo_dispatch_at IS NOT NULL AND demo_dispatch_at<=?", [(int)$d['id'], $at, $at, $now, (int)$d['id'], $t0, $id, $now]);
            if ($n !== 1) return false;
            rb_exec('INSERT INTO ride_legs(ride_id,seq,driver_id,status,from_address,to_address,vehicle_json,started_at) VALUES(?,?,?,?,?,?,?,?)',
                [$id, 1, (int)$d['id'], 'active', $r['pickup_address'], $r['dropoff_address'], json_encode(rb_vehicle_json($veh)), $at]);
            rb_event_add($id, 'accepted', $d, 'driver', '(demo driver)', false, $at);
            return true;
        case 'arriving':
            $n = rb_exec("UPDATE rides SET status='arriving', activity_at=?, updated_at=? WHERE id=? AND status='accepted' AND demo_driver_id IS NOT NULL", [$at, $now, $id]);
            if ($n !== 1) return false;
            rb_event_add($id, 'arriving', $sim, 'driver', '(demo driver)', false, $at);
            return true;
        case 'start':
            if ($r['kind'] === 'delivery') {
                if (!rb_hook_has('demo.delivery.start')) return false;
                rb_hook_run('demo.delivery.start', $r, $at);
                return true;
            }
            $n = rb_exec("UPDATE rides SET status='in_progress', started_at=?, activity_at=?, updated_at=? WHERE id=? AND status='arriving' AND demo_driver_id IS NOT NULL", [$at, $at, $now, $id]);
            if ($n !== 1) return false;
            rb_event_add($id, 'started', $sim, 'driver', '(demo driver)', false, $at);
            return true;
        case 'handoff_offer':
        case 'handoff_accept':
            $hook = 'demo.delivery.' . $step['name'];
            if (!rb_hook_has($hook)) return false;
            rb_hook_run($hook, $r, $at);
            return true;
        case 'complete':
            if ($r['kind'] === 'delivery') {
                if (!rb_hook_has('demo.delivery.complete')) return false;
                rb_hook_run('demo.delivery.complete', $r, $at);
                return true;
            }
            rb_ride_finish($r, $sim, 'driver', $at, 'completed', '(demo driver)');
            return true;
    }
    return false;
}

/** Owner-view position of a simulated driver holding a ride (SPEC 6.3). @return array{0:float,1:float} */
function rb_demo_ride_position(array $ride, array $driver): array
{
    $now = rb_now();
    $pl = (float)$ride['pickup_lat'];
    $pg = (float)$ride['pickup_lng'];
    if ($ride['demo_driver_id'] === null || (int)$ride['demo_driver_id'] !== (int)$driver['id']) {
        return rb_demo_position($driver, $now, $pl, $pg);
    }
    $s = rb_demo_speed();
    $t0 = rb_demo_t0($ride);
    $tArr = $t0 + 15 / $s;
    $tStart = $t0 + 30 / $s;
    $tEnd = $t0 + 75 / $s;
    $known = (float)$ride['dropoff_lat'] != 0.0 || (float)$ride['dropoff_lng'] != 0.0;
    $dl = $known ? (float)$ride['dropoff_lat'] : $pl + 0.012;
    $dg = $known ? (float)$ride['dropoff_lng'] : $pg + 0.012;
    $lerp = static fn(float $a, float $b, float $p): float => $a + ($b - $a) * max(0.0, min(1.0, $p));
    if ($ride['status'] === 'in_progress') {
        $p = ($now - $tStart) / max(1.0, $tEnd - $tStart);
        return [round($lerp($pl, $dl, $p), 5), round($lerp($pg, $dg, $p), 5)];
    }
    if ($ride['status'] === 'arriving') return [round($pl, 5), round($pg, 5)];
    $acc = $ride['accepted_at'] !== null ? (int)$ride['accepted_at'] : $now;
    [$sl, $sg] = rb_demo_position($driver, $acc, $pl, $pg);
    $p = ($now - $acc) / max(1.0, $tArr - $acc);
    return [round($lerp($sl, $pl, $p), 5), round($lerp($sg, $pg, $p), 5)];
}

/* ------------------------------------------------------------ demo market (SPEC 6.5) */

function rb_demo_market_templates(): array
{
    return [
        ['kind' => 'ride', 'tier' => 'standard', 'pickup' => 'Ferry Building, San Francisco, CA', 'dropoff' => 'Oracle Park, San Francisco, CA', 'dlat' => 0.018, 'dlng' => 0.012, 'scheduled' => true],
        ['kind' => 'delivery', 'tier' => 'standard', 'pickup' => '350 Fell St, San Francisco, CA', 'dropoff' => '1200 Folsom St, San Francisco, CA', 'dlat' => -0.012, 'dlng' => 0.02, 'item' => 'Box of books', 'size' => 'small', 'to' => 'Jordan P.', 'relay' => false],
        ['kind' => 'delivery', 'tier' => 'standard', 'pickup' => '88 Townsend St, San Francisco, CA', 'dropoff' => '2100 Webster St, Oakland, CA', 'dlat' => 0.05, 'dlng' => 0.17, 'item' => 'Framed artwork', 'size' => 'medium', 'to' => 'Riley S.', 'relay' => true],
        ['kind' => 'freight', 'tier' => 'cargo', 'pickup' => '1 Warehouse Way, San Francisco, CA', 'dropoff' => '900 Park Ave, San Jose, CA', 'dlat' => -0.4, 'dlng' => 0.45, 'item' => 'Two flat-pack bookcases'],
    ];
}

/** Keep a few labelled simulated requests visible to a human demo driver. */
function rb_demo_market_fill(array $driver): void
{
    if (!rb_demo_on() || rb_is_sim_driver($driver) || !rb_driver_live($driver) || rb_in_tx()) return;
    $pair = (string)$driver['demo_pair'];
    $open = (int)rb_val("SELECT COUNT(*) FROM rides WHERE synthetic=1 AND status='requested' AND demo_pair=?", [$pair]);
    $recent = (int)rb_val('SELECT COUNT(*) FROM rides WHERE synthetic=1 AND demo_pair=? AND created_at>?', [$pair, rb_now() - 3600]);
    if ($open >= 3 || $recent >= 6) return;
    rb_demo_seed();
    $sender = rb_sim_driver(0);
    if (!$sender) return;
    rb_tx(function () use ($pair, $driver, $sender) {
        $now = rb_now();
        $open = (int)rb_val("SELECT COUNT(*) FROM rides WHERE synthetic=1 AND status='requested' AND demo_pair=?", [$pair]);
        $recent = (int)rb_val('SELECT COUNT(*) FROM rides WHERE synthetic=1 AND demo_pair=? AND created_at>?', [$pair, $now - 3600]);
        $need = min(3 - $open, 6 - $recent);
        if ($need <= 0) return;
        $tpls = rb_demo_market_templates();
        $baseLat = $driver['current_lat'] !== null ? (float)$driver['current_lat'] : 37.7749;
        $baseLng = $driver['current_lng'] !== null ? (float)$driver['current_lng'] : -122.4194;
        for ($i = 0; $i < $need; $i++) {
            $t = $tpls[($recent + $i) % count($tpls)];
            rb_demo_market_insert($t, $pair, $sender, $baseLat + 0.004 * ($i + 1), $baseLng - 0.003 * ($i + 1), $now);
        }
    });
}

function rb_demo_market_insert(array $t, string $pair, array $sender, float $plat, float $plng, int $now): void
{
    $dlat = $plat + $t['dlat'];
    $dlng = $plng + $t['dlng'];
    $kind = $t['kind'];
    $in = [
        'kind' => $kind, 'mode' => 'dropoff', 'tier' => $t['tier'],
        'pickup_lat' => $plat, 'pickup_lng' => $plng, 'dropoff_lat' => $dlat, 'dropoff_lng' => $dlng,
        'item_size' => $t['size'] ?? 'small', 'relay' => $t['relay'] ?? false, 'distance_miles' => 5,
    ];
    $norm = rb_fare_prepare($in);
    $q = rb_fare_compute($norm);
    $sched = null;
    $schedTxt = '';
    if (!empty($t['scheduled'])) {
        $sched = gmmktime(9, 0, 0, (int)gmdate('n', $now), (int)gmdate('j', $now) + 1, (int)gmdate('Y', $now));
        $schedTxt = rb_iso($sched);
    }
    $p1 = $p2 = null;
    $instr = '';
    if ($kind === 'delivery') {
        $p1 = rb_pin();
        do {
            $p2 = rb_pin();
        } while ($p2 === $p1);
        $instr = "Demo - pickup PIN $p1, delivery PIN $p2";
    }
    for ($i = 0; $i < 5; $i++) {
        try {
            rb_exec('INSERT INTO rides(rider_id,kind,mode,tier,status,pickup_address,pickup_lat,pickup_lng,dropoff_address,dropoff_lat,dropoff_lng,
                       scheduled_time,scheduled_at,distance_miles,distance_source,est_minutes,passengers,item_desc,item_size,recipient_name,handoff_instructions,
                       leave_with,relay,consent,share_phone,pickup_pin,delivery_pin,share_token,fare_estimate,fare_json,payment_method,demo_pair,synthetic,
                       queued_at,activity_at,created_at,updated_at)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)', [
                (int)$sender['id'], $kind, 'dropoff', $t['tier'], 'requested', $t['pickup'], $plat, $plng, $t['dropoff'], $dlat, $dlng,
                $schedTxt, $sched, $q['distance_miles'], 'coordinates', $q['est_minutes'], $kind === 'ride' ? 1 : 0,
                $t['item'] ?? '', $kind === 'ride' ? '' : ($t['size'] ?? 'small'), $t['to'] ?? '', $instr,
                $kind === 'delivery' ? 'recipient' : '', !empty($t['relay']) ? 1 : 0, $kind === 'ride' ? 1 : 0, 0, $p1, $p2,
                rb_hex(8), $q['total'], json_encode($q), 'cash', $pair, $now, $now, $now, $now,
            ]);
            break;
        } catch (PDOException $e) {
            if ((string)$e->getCode() !== '23000' || $i === 4) throw $e;
        }
    }
    $id = rb_last_id();
    rb_event_add($id, 'created', $sender, 'rider', '', false, $now);
}
