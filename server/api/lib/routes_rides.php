<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Ride endpoints: create, lists, get, accept, status, cancel, report, extend, stops, demo/advance. */

/** Fresh ride JSON for the caller (ticks are done before the mutation, so this is a plain read). */
function rb_ride_response(int $id, array $user, ?string $view = null): array
{
    $r = rb_ride_load($id, false);
    if (!$r) rb_fail(404, 'Ride not found');
    return rb_ride_json($r, $user, $view);
}

/** Load a ride the caller may see, with ticks; 404 otherwise. Returns [ride, view]. */
function rb_ride_for(int $id, array $user): array
{
    $r = rb_ride_load($id, true);
    if (!$r) rb_fail(404, 'Ride not found');
    $view = rb_ride_view($r, $user);
    if ($view === null) rb_fail(404, 'Ride not found');
    return [$r, $view];
}

function rb_rider_cancel_cooldown_assert(array $user): void
{
    if (rb_cfg('rate_limit_scale', 1.0) <= 0) return;
    [$c, , $newest] = rb_ledger_stats('rider_cancel', rb_user_key($user), 600);
    if ($c >= 4 && $newest !== null && rb_now() < $newest + 60) {
        rb_fail_retry('Too many cancellations. Please wait a minute before requesting again.', $newest + 60 - rb_now());
    }
}

function rb_v_stops(array $b): array
{
    if (!rb_has($b, 'stops')) return [];
    if (!is_array($b['stops']) || !array_is_list($b['stops'])) rb_fail(422, 'Stops must be a list', 'stops');
    if (count($b['stops']) > RB_MAX_STOPS) rb_fail(422, 'You can add 0 to 8 stops', 'stops');
    $out = [];
    foreach ($b['stops'] as $s) {
        if (!is_array($s)) rb_fail(422, 'Each stop needs an address', 'stops');
        $addr = rb_v_str($s, 'address', 1, 200);
        $c = rb_v_coords($s, 'lat', 'lng');
        $out[] = ['address' => $addr, 'lat' => $c ? $c[0] : 0.0, 'lng' => $c ? $c[1] : 0.0];
    }
    return $out;
}

/** POST /rides: validate everything, price it on the server, insert with the open-ride cap counted in the same transaction. */
function rb_create_ride(array $user, array $b): int
{
    $in = $b;
    unset($in['hourly_rate']);
    $stops = rb_v_stops($b);
    $in['stops'] = $stops;
    $norm = rb_fare_prepare($in);
    $kind = $norm['kind'];
    $mode = $norm['mode'];
    $tier = $norm['tier'];

    $pickupAddr = rb_v_str($b, 'pickup_address', 1, 200);
    $dropAddr = $mode === 'dropoff' ? rb_v_str($b, 'dropoff_address', 1, 200) : '';
    $pk = rb_v_coords($b, 'pickup_lat', 'pickup_lng');
    $dk = rb_v_coords($b, 'dropoff_lat', 'dropoff_lng');
    [$plat, $plng] = $pk ?? [37.7749, -122.4194];
    [$dlat, $dlng] = $dk ?? [0.0, 0.0];

    // schedule
    $schedTxt = '';
    $schedAt = null;
    if (rb_has($b, 'scheduled_time')) {
        if (!is_string($b['scheduled_time'])) rb_fail(422, 'Schedule time must be text', 'scheduled_time');
        $s = trim($b['scheduled_time']);
        if ($s !== '') {
            $schedAt = rb_v_iso_future($s);
            $schedTxt = $s;
        }
    }

    // people and handling
    $passengers = 0;
    if ($kind === 'ride') $passengers = (int)rb_v_int($b, 'passengers', 1, rb_tier_capacity($tier), false, 1);
    $consent = (bool)rb_v_bool($b, 'consent', false, false);
    if ($kind === 'ride' && !$consent) rb_fail(422, 'Consent is required to share trip status with your driver', 'consent');
    $sharePhone = (bool)rb_v_bool($b, 'share_phone', false, $kind !== 'delivery');
    $notes = rb_v_str($b, 'notes', 0, 300, false, '', true);
    $contactName = rb_v_str($b, 'share_contact_name', 0, 60, false);
    $contactPhone = rb_v_phone($b, 'share_contact_phone');
    $prefs = rb_v_preferences($b, $kind);

    $itemDesc = $recipient = $recipientPhone = $instr = $leave = $itemSize = '';
    $relay = false;
    if ($kind === 'delivery') {
        $itemDesc = rb_v_str($b, 'item_desc', 1, 120);
        $recipient = rb_v_str($b, 'recipient_name', 1, 60);
        $recipientPhone = rb_v_phone($b, 'recipient_phone');
        $instr = rb_v_str($b, 'handoff_instructions', 0, 200, false);
        $leave = (string)rb_v_enum($b, 'leave_with', ['recipient', 'door'], 'recipient');
        $itemSize = $norm['item_size'];
        $relay = (bool)$norm['relay'];
    } elseif ($kind === 'freight') {
        $itemDesc = rb_v_str($b, 'item_desc', 0, 120, false);
        $recipient = rb_v_str($b, 'recipient_name', 0, 60, false);
        $recipientPhone = rb_v_phone($b, 'recipient_phone');
        $itemSize = $norm['item_size'];
    }

    // payment method
    if (rb_has($b, 'payment_method')) {
        $pm = (string)rb_v_enum($b, 'payment_method', RB_PAY_METHODS);
        if (!rb_pay_selectable($pm)) rb_fail(422, 'Payment method not available', 'payment_method');
    } else {
        $pm = (string)$user['default_payment_method'];
        if (!rb_pay_selectable($pm)) $pm = 'cash';
    }

    // preferred driver ("find a car")
    $preferred = null;
    if (rb_has($b, 'preferred_driver_id')) {
        $preferred = rb_preferred_driver($user, $b['preferred_driver_id'], $tier);
        $norm['hourly_rate'] = (float)$preferred['hourly_rate'];
    }

    $quote = rb_fare_compute($norm);
    $uid = (int)$user['id'];
    $demoUser = (int)$user['is_demo'] === 1;
    $createLimit = $demoUser ? 15 : 30;
    $key = rb_user_key($user);
    rb_rider_cancel_cooldown_assert($user);
    rb_rate_peek('ride_create', $createLimit, 86400, $key, 'Daily ride request limit reached. Try again tomorrow.');

    $now = rb_now();
    $row = [
        'rider_id' => $uid, 'kind' => $kind, 'mode' => $mode, 'tier' => $tier, 'passengers' => $passengers,
        'preferred_driver_id' => $preferred ? (int)$preferred['id'] : null, 'demo_pair' => (string)$user['demo_pair'],
        'synthetic' => 0, 'queued_at' => $now, 'created_at' => $now,
    ];
    $dispatch = rb_demo_dispatch_time($row);
    $max = $demoUser ? 3 : 5;

    return (int)rb_tx(function () use ($uid, $max, $kind, $mode, $tier, $pickupAddr, $plat, $plng, $dropAddr, $dlat, $dlng, $stops, $prefs, $schedTxt, $schedAt,
        $norm, $quote, $passengers, $notes, $itemDesc, $itemSize, $recipient, $recipientPhone, $instr, $leave, $relay, $consent, $sharePhone, $contactName,
        $contactPhone, $pm, $preferred, $user, $dispatch, $now, $createLimit, $key) {
        $open = (int)rb_val("SELECT COUNT(*) FROM rides WHERE rider_id=? AND status IN ('requested','accepted','arriving','in_progress')", [$uid]);
        if ($open >= $max) rb_fail(409, 'You have too many open requests');
        $p1 = $p2 = null;
        if ($kind === 'delivery') {
            $p1 = rb_pin();
            do { $p2 = rb_pin(); } while ($p2 === $p1);
            if ($leave === 'door') $p2 = null;
        }
        for ($i = 0; ; $i++) {
            try {
                rb_exec('INSERT INTO rides(rider_id,preferred_driver_id,kind,mode,tier,status,pickup_address,pickup_lat,pickup_lng,dropoff_address,dropoff_lat,dropoff_lng,
                           stops_json,preferences_json,scheduled_time,scheduled_at,duration_hours,hourly_rate,distance_miles,distance_source,est_minutes,passengers,notes,
                           item_desc,item_size,recipient_name,recipient_phone,handoff_instructions,leave_with,relay,consent,share_phone,share_contact_name,share_contact_phone,
                           pickup_pin,delivery_pin,share_token,fare_estimate,fare_json,payment_method,demo_pair,demo_dispatch_at,queued_at,activity_at,created_at,updated_at)
                         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
                    $uid, $preferred ? (int)$preferred['id'] : null, $kind, $mode, $tier, 'requested', $pickupAddr, $plat, $plng, $dropAddr, $dlat, $dlng,
                    json_encode($stops, JSON_UNESCAPED_UNICODE), json_encode($prefs), $schedTxt, $schedAt,
                    $mode === 'hourly' ? $norm['duration_hours'] : 0.0, $mode === 'hourly' ? $norm['hourly_rate'] : 0.0,
                    $mode === 'dropoff' ? $norm['distance_miles'] : 0.0, $mode === 'dropoff' ? $norm['distance_source'] : '',
                    $mode === 'dropoff' ? $quote['est_minutes'] : 0, $passengers, $notes,
                    $itemDesc, $itemSize, $recipient, $recipientPhone, $instr, $leave, $relay ? 1 : 0, $consent ? 1 : 0, $sharePhone ? 1 : 0, $contactName, $contactPhone,
                    $p1, $p2, rb_hex(8), $quote['total'], json_encode($quote), $pm, (string)$user['demo_pair'], $dispatch, $now, $now, $now, $now,
                ]);
                break;
            } catch (PDOException $e) {
                if ((string)$e->getCode() !== '23000' || $i >= 4) throw $e;   // share_token collision: draw again
            }
        }
        $id = rb_last_id();
        rb_event_add($id, 'created', $user, 'rider', '', false, $now);
        rb_rate_hit('ride_create', $createLimit, 86400, $key);
        return $id;
    });
}

/** Rider's cancel, assigned driver's cancel (re-queue) and in-progress cancel, shared by /status and /cancel. */
function rb_ride_cancel_action(array $user, int $id, string $reason): array
{
    rb_ride_tick($id);
    return rb_tx(function () use ($user, $id, $reason) {
        $r = rb_ride_load($id, false);
        if (!$r) rb_fail(404, 'Ride not found');
        $uid = (int)$user['id'];
        if ((int)$r['rider_id'] === $uid) {
            if (in_array($r['status'], ['completed', 'cancelled'], true)) rb_fail(409, 'Ride already finished');
            if ($r['status'] === 'in_progress' && !rb_rider_may_cancel_in_progress($r)) {
                rb_fail(409, 'Trip in progress. Report a problem if your driver is not responding.');
            }
            rb_ride_cancel_terminal($r, $user, 'rider', $reason);
            if ($r['status'] === 'requested') rb_ledger_add('rider_cancel', rb_user_key($user));
            return ['requeued' => false, 'view' => 'owner'];
        }
        $leg = rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]);
        if ($leg === null) rb_fail(404, 'Ride not found');
        if ($r['driver_id'] === null || (int)$r['driver_id'] !== $uid) {
            if (in_array($r['status'], ['completed', 'cancelled'], true)) rb_fail(409, 'Ride already finished');
            rb_fail(403, 'Only the assigned driver can do that');
        }
        if (in_array($r['status'], ['completed', 'cancelled'], true)) rb_fail(409, 'Ride already finished');
        if (in_array($r['status'], ['accepted', 'arriving'], true)) {
            rb_ride_requeue($r, $user, $reason);
            rb_ledger_add('driver_cancel', rb_user_key($user));
            return ['requeued' => true];
        }
        rb_ride_cancel_terminal($r, $user, 'driver', $reason);
        return ['requeued' => false, 'view' => 'involved'];
    });
}

/** The assigned driver advances the ride one step (arriving, in_progress, completed). Rider handling is in the route. */
function rb_ride_advance(array $user, array $r, string $to): void
{
    $now = rb_now();
    $id = (int)$r['id'];
    $from = $r['status'];
    $order = ['accepted' => 'arriving', 'arriving' => 'in_progress', 'in_progress' => 'completed'];
    if (in_array($from, ['completed', 'cancelled'], true)) rb_fail(409, 'Invalid status transition: ' . $from . ' -> ' . $to);
    if ($r['kind'] === 'delivery' && in_array($to, ['in_progress', 'completed'], true)) {
        rb_fail(409, 'Deliveries must be advanced with the pickup and delivery PIN');
    }
    if (($order[$from] ?? null) !== $to) rb_fail(409, 'Invalid status transition: ' . $from . ' -> ' . $to);
    $gated = $r['scheduled_at'] !== null && $r['demo_go'] === null;
    if ($to === 'arriving' && $gated && $now < (int)$r['scheduled_at'] - 3600) rb_fail(409, 'Too early for this scheduled trip');
    if ($to === 'in_progress' && $gated && $now < (int)$r['scheduled_at'] - 900) rb_fail(409, 'Too early for this scheduled trip');
    if ($to === 'completed' && $r['started_at'] !== null && $now - (int)$r['started_at'] < RB_MIN_TRIP_SECONDS) rb_fail(409, 'The trip has only just started');
    if ($to === 'arriving') {
        $n = rb_exec("UPDATE rides SET status='arriving', activity_at=?, updated_at=? WHERE id=? AND status='accepted' AND driver_id=?", [$now, $now, $id, (int)$user['id']]);
        if ($n !== 1) rb_state_conflict($id, $to);
        rb_event_add($id, 'arriving', $user, 'driver', '', false, $now);
    } elseif ($to === 'in_progress') {
        $n = rb_exec("UPDATE rides SET status='in_progress', started_at=?, activity_at=?, updated_at=? WHERE id=? AND status='arriving' AND driver_id=?", [$now, $now, $now, $id, (int)$user['id']]);
        if ($n !== 1) rb_state_conflict($id, $to);
        rb_event_add($id, 'started', $user, 'driver', '', false, $now);
    } else {
        $fresh = rb_one('SELECT * FROM rides WHERE id=? AND driver_id=?', [$id, (int)$user['id']]);
        if (!$fresh || $fresh['status'] !== 'in_progress') rb_state_conflict($id, $to);
        rb_ride_finish($fresh, $user, 'driver', $now, 'completed');
    }
}

function rb_register_routes_rides(): void
{
    rb_route('POST', '/rides', function () {
        $user = rb_auth();
        $b = rb_body();
        $id = rb_create_ride($user, $b);
        rb_send(201, rb_ride_response($id, $user, 'owner'));
    });

    rb_route('GET', '/rides', function () {
        $user = rb_auth();
        $status = rb_query('status');
        $kind = rb_query('kind');
        if ($status !== null && $status !== '' && !in_array($status, ['requested', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled'], true)) rb_fail(400, 'Invalid status', 'status');
        if ($kind !== null && $kind !== '' && !in_array($kind, RB_KINDS, true)) rb_fail(400, 'Invalid kind', 'kind');
        $limit = 100;
        $lq = rb_query('limit');
        if ($lq !== null && $lq !== '') {
            if (!preg_match('/^\d{1,4}$/D', $lq) || (int)$lq < 1 || (int)$lq > 100) rb_fail(422, 'Limit must be between 1 and 100', 'limit');
            $limit = (int)$lq;
        }
        $open = array_column(rb_all("SELECT id FROM rides WHERE rider_id=? AND status IN ('requested','accepted','arriving','in_progress') ORDER BY id DESC LIMIT 60", [$user['id']]), 'id');
        rb_demo_tick_many($open);
        rb_expire_many($open);
        $sql = 'SELECT * FROM rides WHERE rider_id=?';
        $args = [(int)$user['id']];
        if ($status) { $sql .= ' AND status=?'; $args[] = $status; }
        if ($kind) { $sql .= ' AND kind=?'; $args[] = $kind; }
        $sql .= ' ORDER BY id DESC LIMIT ' . $limit;
        return array_map(fn($r) => rb_ride_json($r, $user, 'owner'), rb_all($sql, $args));
    });

    rb_route('GET', '/rides/available', function () {
        $user = rb_auth();
        rb_require_driver($user);
        rb_browse_user_limit('available', $user);
        $kind = rb_query('kind');
        $tier = rb_query('tier');
        if ($kind !== null && $kind !== '' && !in_array($kind, RB_KINDS, true)) rb_fail(400, 'Invalid kind', 'kind');
        if ($tier !== null && $tier !== '' && !in_array($tier, RB_TIERS, true)) rb_fail(400, 'Invalid tier', 'tier');
        $limit = 50;
        $lq = rb_query('limit');
        if ($lq !== null && $lq !== '') {
            if (!preg_match('/^\d{1,4}$/D', $lq) || (int)$lq < 1 || (int)$lq > 50) rb_fail(422, 'Limit must be between 1 and 50', 'limit');
            $limit = (int)$lq;
        }
        if (rb_driver_vehicles((int)$user['id'])) rb_demo_market_fill($user);
        $q = static function () use ($user, $kind, $tier) {
            $sql = "SELECT * FROM rides WHERE status='requested' AND demo_pair=? AND rider_id!=?";
            $args = [(string)$user['demo_pair'], (int)$user['id']];
            if ($kind) { $sql .= ' AND kind=?'; $args[] = $kind; }
            if ($tier) { $sql .= ' AND tier=?'; $args[] = $tier; }
            return rb_all($sql . ' ORDER BY id DESC LIMIT 200', $args);
        };
        $rows = $q();
        $ids = array_column($rows, 'id');
        rb_demo_tick_many(array_slice($ids, 0, 10));
        rb_expire_many(array_slice($ids, 0, 10));
        $out = [];
        foreach ($q() as $r) {
            if (rb_driver_can_take($user, $r, 'browse') !== null) continue;
            $out[] = rb_ride_json($r, $user, 'browse');
            if (count($out) >= $limit) break;
        }
        return $out;
    });

    rb_route('GET', '/rides/driving', function () {
        $user = rb_auth();
        $status = rb_query('status');
        $scope = rb_query('scope');
        if ($status !== null && $status !== '' && !in_array($status, ['requested', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled'], true)) rb_fail(400, 'Invalid status', 'status');
        if ($scope !== null && $scope !== '' && !in_array($scope, ['live', 'upcoming', 'past'], true)) rb_fail(400, 'Invalid scope', 'scope');
        $uid = (int)$user['id'];
        $open = array_column(rb_all("SELECT r.id FROM rides r WHERE r.status IN ('accepted','arriving','in_progress') AND r.driver_id=? ORDER BY r.id DESC LIMIT 20", [$uid]), 'id');
        rb_demo_tick_many($open);
        rb_expire_many($open);
        $sql = 'SELECT r.* FROM rides r WHERE EXISTS (SELECT 1 FROM ride_legs l WHERE l.ride_id=r.id AND l.driver_id=?)';
        $args = [$uid];
        if ($status) { $sql .= ' AND r.status=?'; $args[] = $status; }
        $out = [];
        foreach (rb_all($sql . ' ORDER BY r.id DESC LIMIT 100', $args) as $r) {
            if ($scope) {
                $mine = $r['driver_id'] !== null && (int)$r['driver_id'] === $uid;
                $up = rb_ride_is_upcoming($r);
                $isLive = $mine && in_array($r['status'], ['accepted', 'arriving', 'in_progress'], true) && !$up;
                $handed = rb_val("SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? AND status='handed_off'", [$r['id'], $uid]) !== null;
                $past = in_array($r['status'], ['completed', 'cancelled'], true) || $handed;
                if ($scope === 'live' && !$isLive) continue;
                if ($scope === 'upcoming' && !($mine && $up)) continue;
                if ($scope === 'past' && !$past) continue;
            }
            $out[] = rb_ride_json($r, $user, 'involved');
        }
        return $out;
    });

    rb_route('GET', '/rides/{id}', function (array $p) {
        $user = rb_auth();
        [$r, $view] = rb_ride_for($p['id'], $user);
        return rb_ride_json($r, $user, $view);
    });

    rb_route('POST', '/rides/{id}/accept', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body();
        $vehicleId = null;
        if (rb_has($b, 'vehicle_id')) {
            if (!is_int($b['vehicle_id'])) rb_fail(409, 'Your vehicle does not match this job');
            $vehicleId = $b['vehicle_id'];
        }
        $id = $p['id'];
        rb_ride_tick($id);
        $acceptKey = rb_key16('u' . $user['id']);
        rb_rate_peek('accept_day', 60, 86400, $acceptKey, 'You have reached the daily limit of accepted jobs. Try again tomorrow.');
        rb_tx(function () use ($user, $id, $vehicleId) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] === (int)$user['id']) rb_fail(403, 'You cannot accept your own ride');
            // fresh driver row inside the transaction (presence, role)
            $me = rb_user_row((int)$user['id']);
            $partitionOk = rb_same_partition($me, $r);
            $reserved = $r['preferred_driver_id'] !== null && (int)$r['preferred_driver_id'] !== (int)$me['id'] && $r['status'] === 'requested' && rb_now() < (int)$r['created_at'] + 120;
            if (!$partitionOk || $reserved) rb_fail(404, 'Ride not found');
            if ($r['status'] !== 'requested') rb_fail(409, 'Ride is no longer available');
            $msg = rb_driver_can_take($me, $r, 'accept');
            if ($msg === 'Ride not found') rb_fail(404, 'Ride not found');
            if ($msg !== null) rb_fail(409, $msg);
            rb_driver_cancel_quota_assert((int)$me['id']);
            $veh = rb_pick_vehicle((int)$me['id'], $r, $vehicleId);
            if (!$veh) rb_fail(409, 'Your vehicle does not match this job');
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET driver_id=?, status='accepted', accepted_at=?, activity_at=?, updated_at=?, demo_driver_id=NULL
                          WHERE id=? AND status='requested'", [(int)$me['id'], $now, $now, $now, (int)$r['id']]);
            if ($n !== 1) rb_fail(409, 'Ride is no longer available');
            rb_conflict(function () use ($r, $me, $veh, $now) {
                rb_exec('INSERT INTO ride_legs(ride_id,seq,driver_id,status,from_address,to_address,vehicle_json,started_at) VALUES(?,?,?,?,?,?,?,?)',
                    [(int)$r['id'], 1, (int)$me['id'], 'active', $r['pickup_address'], $r['dropoff_address'], json_encode(rb_vehicle_json($veh)), $now]);
            }, 'The ride just changed. Please retry.');
            rb_event_add((int)$r['id'], 'accepted', $me, 'driver', '', false, $now);
        });
        rb_rate_hit('accept_day', 60, 86400, $acceptKey);      // counted after the commit: only jobs actually taken
        return rb_ride_response($id, $user, 'involved');
    });

    rb_route('POST', '/rides/{id}/status', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $to = $b['status'] ?? null;
        $id = $p['id'];
        rb_ride_tick($id);
        $res = rb_tx(function () use ($user, $id, $to, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            $uid = (int)$user['id'];
            $isRider = (int)$r['rider_id'] === $uid;
            if (!$isRider && rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]) === null) rb_fail(404, 'Ride not found');
            if ($isRider && $to !== 'cancelled') rb_fail(403, 'Riders can only cancel');
            if (!is_string($to) || !in_array($to, ['arriving', 'in_progress', 'completed', 'cancelled', 'accepted'], true)) rb_fail(400, 'Invalid status', 'status');
            if ($to === 'cancelled') return ['cancel' => true];
            if ($r['driver_id'] === null || (int)$r['driver_id'] !== $uid) rb_fail(403, 'Only the assigned driver can do that');
            rb_ride_advance($user, $r, $to);
            return ['cancel' => false];
        });
        if ($res['cancel']) {
            $c = rb_ride_cancel_action($user, $id, '');
            if ($c['requeued']) return ['ok' => true, 'requeued' => true, 'ride_id' => $id];
        }
        return rb_ride_response($id, $user);
    });

    rb_route('POST', '/rides/{id}/cancel', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $reason = rb_v_str($b, 'reason', 0, 200, false);
        $c = rb_ride_cancel_action($user, $p['id'], $reason);
        if ($c['requeued']) return ['ok' => true, 'requeued' => true, 'ride_id' => $p['id']];
        return rb_ride_response($p['id'], $user, $c['view']);
    });

    rb_route('POST', '/rides/{id}/report', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] !== (int)$user['id']) {
                if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
                rb_fail(403, 'Only the rider can do that');
            }
            $reason = rb_v_enum($b, 'reason', ['not_completed', 'ended', 'problem']);
            if ($reason === null) rb_fail(400, 'Invalid reason', 'reason');
            $note = rb_v_str($b, 'note', 0, 200, false);
            $now = rb_now();
            if ($reason === 'ended') {
                if ($r['mode'] !== 'hourly' || $r['status'] !== 'in_progress') rb_fail(409, 'Only an hourly hire in progress can be ended');
                if ($r['end_requested_at'] !== null) return;
                if ((int)rb_val("SELECT COUNT(*) FROM custody_events WHERE ride_id=? AND type='reported'", [$id]) >= 5) rb_fail(409, 'Report limit reached');
                rb_exec('UPDATE rides SET end_requested_at=?, updated_at=? WHERE id=? AND status=\'in_progress\'', [$now, $now, $id]);
                rb_event_add($id, 'reported', $user, 'rider', 'Rider asked to end the hire' . ($note !== '' ? ': ' . $note : ''), false, $now);
                return;
            }
            if ((int)rb_val("SELECT COUNT(*) FROM custody_events WHERE ride_id=? AND type='reported'", [$id]) >= 5) rb_fail(409, 'Report limit reached');
            if ($reason === 'not_completed') {
                $okState = $r['status'] === 'in_progress' || ($r['status'] === 'completed' && $r['completed_at'] !== null && $now - (int)$r['completed_at'] <= 7 * 86400);
                if (!$okState) rb_fail(409, 'This trip cannot be reported as not completed');
                $flag = 'Rider reports the trip was not completed';
            } else {
                if ($r['status'] === 'requested') rb_fail(409, 'Nothing to report yet');
                $flag = $note !== '' ? $note : 'Rider reported a problem';
            }
            rb_exec('UPDATE rides SET flag=?, updated_at=? WHERE id=?', [$flag, $now, $id]);
            rb_event_add($id, 'reported', $user, 'rider', $reason . ($note !== '' ? ': ' . $note : ''), false, $now);
        });
        return rb_ride_response($id, $user, 'owner');
    });

    rb_route('POST', '/rides/{id}/extend', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] !== (int)$user['id']) {
                if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
                rb_fail(403, 'Only the rider can do that');
            }
            $h = rb_v_num($b, 'hours', 0.5, 12.0);
            if (abs($h * 2 - round($h * 2)) > 1e-9) rb_fail(422, 'Hours must be a multiple of 0.5', 'hours');
            if ($r['mode'] !== 'hourly') rb_fail(409, 'Only hourly hires can be extended');
            if (!in_array($r['status'], ['requested', 'accepted', 'arriving', 'in_progress'], true)) rb_fail(409, 'This hire has finished');
            $new = (float)$r['duration_hours'] + $h;
            if ($new > 24) rb_fail(422, 'A hire can be at most 24 hours', 'hours');
            $q = rb_fare_compute(['kind' => $r['kind'], 'mode' => 'hourly', 'tier' => $r['tier'], 'stops' => count(rb_ride_stops($r)), 'item_size' => 'small',
                'relay' => false, 'hourly_rate' => (float)$r['hourly_rate'], 'distance_miles' => 0.0, 'distance_source' => '', 'duration_hours' => $new]);
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET duration_hours=?, fare_estimate=?, fare_json=?, updated_at=? WHERE id=? AND status IN ('requested','accepted','arriving','in_progress')",
                [$new, $q['total'], json_encode($q), $now, $id]);
            if ($n !== 1) rb_state_conflict($id, 'extended');
            rb_event_add($id, 'extended', $user, 'rider', '+' . rb_num_label($h) . ' h', false, $now);
        });
        return rb_ride_response($id, $user, 'owner');
    });

    rb_route('POST', '/rides/{id}/stops', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] !== (int)$user['id']) {
                if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
                rb_fail(403, 'Only the rider can do that');
            }
            $addr = rb_v_str($b, 'address', 1, 200);
            $c = rb_v_coords($b, 'lat', 'lng');
            if ($r['kind'] === 'delivery') rb_fail(409, 'Deliveries cannot have extra stops');
            if (!in_array($r['status'], ['requested', 'accepted', 'arriving', 'in_progress'], true)) rb_fail(409, 'This trip has finished');
            $stops = rb_ride_stops($r);
            if (count($stops) >= RB_MAX_STOPS) rb_fail(409, 'Stop limit reached');
            $stops[] = ['address' => $addr, 'lat' => $c ? $c[0] : 0.0, 'lng' => $c ? $c[1] : 0.0];
            $norm = ['kind' => $r['kind'], 'mode' => $r['mode'], 'tier' => $r['tier'], 'stops' => count($stops), 'item_size' => 'small', 'relay' => false,
                'hourly_rate' => (float)$r['hourly_rate'], 'distance_miles' => (float)$r['distance_miles'], 'distance_source' => (string)$r['distance_source'],
                'duration_hours' => (float)$r['duration_hours']];
            $q = rb_fare_compute($norm);
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET stops_json=?, fare_estimate=?, fare_json=?, updated_at=? WHERE id=? AND status IN ('requested','accepted','arriving','in_progress')",
                [json_encode($stops, JSON_UNESCAPED_UNICODE), $q['total'], json_encode($q), $now, $id]);
            if ($n !== 1) rb_state_conflict($id, 'stop');
            rb_event_add($id, 'stop_added', $user, 'rider', rb_area($addr), false, $now);
        });
        return rb_ride_response($id, $user, 'owner');
    });

    rb_route('POST', '/rides/{id}/stops/next', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $id = $p['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            $uid = (int)$user['id'];
            if ((int)$r['rider_id'] === $uid) rb_fail(403, 'Only the assigned driver can do that');
            if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]) === null) rb_fail(404, 'Ride not found');
            if ($r['driver_id'] === null || (int)$r['driver_id'] !== $uid) rb_fail(403, 'Only the assigned driver can do that');
            if ($r['status'] !== 'in_progress') rb_fail(409, 'The trip is not in progress');
            $stops = rb_ride_stops($r);
            $done = (int)$r['stops_done'];
            if ($done >= count($stops)) rb_fail(409, 'No more stops');
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET stops_done=stops_done+1, activity_at=?, updated_at=? WHERE id=? AND status='in_progress' AND driver_id=? AND stops_done=?", [$now, $now, $id, $uid, $done]);
            if ($n !== 1) rb_fail(409, 'The ride just changed. Please retry.');
            rb_event_add($id, 'stop_reached', $user, 'driver', rb_area((string)($stops[$done]['address'] ?? '')), false, $now);
        });
        return rb_ride_response($id, $user, 'involved');
    });

    rb_route('POST', '/rides/{id}/demo/advance', function (array $p) {
        if (!rb_demo_on()) rb_fail(404, 'Not found');
        $user = rb_auth();
        $id = $p['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] !== (int)$user['id']) {
                if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
                rb_fail(403, 'Only the rider can do that');
            }
            $now = rb_now();
            if ($r['status'] === 'requested' && empty($r['synthetic'])) {
                rb_exec("UPDATE rides SET demo_dispatch_at=?, updated_at=? WHERE id=? AND status='requested'", [$now, $now, $id]);
            } elseif (in_array($r['status'], ['accepted', 'arriving'], true)) {
                rb_exec("UPDATE rides SET demo_go=?, updated_at=? WHERE id=? AND status IN ('accepted','arriving')", [$now, $now, $id]);
            } else {
                rb_fail(409, 'Nothing to fast-forward');
            }
        });
        rb_demo_tick($id);
        return rb_ride_response($id, $user, 'owner');
    });
}
