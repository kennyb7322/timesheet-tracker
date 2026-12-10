<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Rides core: loading, visibility (API 1.6), the Ride JSON builder, and the shared lifecycle helpers.
 *
 * EXTENSION POINTS for part 2 (delivery.php / fuel.php), all documented where they are defined:
 *   rb_route(...)                         register endpoints (pickup, handoff/*, deliver, exception, pins/rotate, custody, proof, track, fuel...)
 *   rb_ride_load($id, true)               load with ticks (never inside rb_tx); rb_ride_load($id, false) is the plain loader
 *   rb_ride_view / rb_ride_json           the single place that implements API 1.6 (all delivery fields are already built from the row)
 *   rb_driver_can_take($user,$ride,$mode) 4.6 eligibility ('browse' or 'accept'); returns null or the 409 message ('Ride not found' = not visible)
 *   rb_event_add(...)                     append a custody event
 *   rb_ride_finish(...) / rb_ride_cancel_system(...) / rb_ride_cancel_terminal(...)   shared completion and cancel helpers (call inside rb_tx)
 *   rb_pin_guard_* (ratelimit.php)        PIN attempt accounting; call the failure recorder outside rb_tx
 *   rb_hook_register('demo.delivery.start'|'demo.delivery.handoff_offer'|'demo.delivery.handoff_accept'|'demo.delivery.complete', fn(array $ride, int $at): void)
 *   rb_hook_register('demo.tick', fn(array $ride, int $now): void)       extra lazy demo work (e.g. a simulated driver accepting a human's hand-off offer)
 *   rb_hook_register('ride.json', fn(array $json, array $ride, array $viewer, string $view): array)   last-chance decoration of a Ride JSON
 *   rb_hook_register('account.delete', fn(array $user): void)           extra anonymisation inside the deletion transaction
 */

function rb_event_add(int $rideId, string $type, ?array $actor, string $role, string $note = '', bool $verified = false, ?int $ts = null): int
{
    rb_exec('INSERT INTO custody_events(ride_id,ts,type,actor_id,actor_name,actor_role,note,verified) VALUES(?,?,?,?,?,?,?,?)', [
        $rideId, $ts ?? rb_now(), $type, $actor ? (int)$actor['id'] : null,
        $actor ? (string)$actor['name'] : 'System', $role, $note, $verified ? 1 : 0,
    ]);
    return rb_last_id();
}

/** Run the lazy ticks (demo timeline, expiry) for one ride. Never inside a transaction. */
function rb_ride_tick(int $id): void
{
    if (rb_in_tx()) return;
    rb_demo_tick($id);
    rb_expire_tick($id);
}

function rb_ride_load(int $id, bool $tick = true): ?array
{
    if ($tick) rb_ride_tick($id);
    return rb_one('SELECT * FROM rides WHERE id=?', [$id]);
}

function rb_ride_legs(int $rideId): array
{
    return rb_all('SELECT * FROM ride_legs WHERE ride_id=? ORDER BY seq', [$rideId]);
}

function rb_ride_stops(array $ride): array
{
    $s = json_decode((string)$ride['stops_json'], true);
    return is_array($s) ? array_values($s) : [];
}

function rb_ride_prefs(array $ride): array
{
    $s = json_decode((string)$ride['preferences_json'], true);
    return is_array($s) ? array_values($s) : [];
}

function rb_user_row(int $id): ?array
{
    return rb_one('SELECT * FROM users WHERE id=?', [$id]);
}

/* ------------------------------------------------------------ eligibility (SPEC 4.6) */

/** Vehicles of a driver (cached per request; call rb_driver_vehicles_forget after writes). */
function rb_driver_vehicles(int $driverId): array
{
    static $cache = [];
    if (!isset($cache[$driverId])) {
        $cache[$driverId] = rb_all('SELECT * FROM vehicles WHERE driver_id=? ORDER BY is_default DESC, id ASC', [$driverId]);
    }
    return $cache[$driverId];
}

function rb_vehicle_fits(array $veh, array $ride): bool
{
    if (!rb_vehicle_serves((string)$veh['tier'], (string)$ride['tier'])) return false;
    if ($ride['kind'] === 'ride' && (int)$veh['seats'] < (int)$ride['passengers'] + 1) return false;
    return true;
}

/** First vehicle that fits: explicit id, else default, else lowest id. */
function rb_pick_vehicle(int $driverId, array $ride, ?int $vehicleId = null): ?array
{
    $all = rb_driver_vehicles($driverId);
    if ($vehicleId !== null) {
        foreach ($all as $v) {
            if ((int)$v['id'] === $vehicleId) return rb_vehicle_fits($v, $ride) ? $v : null;
        }
        return null;
    }
    foreach ($all as $v) {
        if ((int)$v['is_default'] === 1 && rb_vehicle_fits($v, $ride)) return $v;
    }
    usort($all, static fn($a, $b) => (int)$a['id'] <=> (int)$b['id']);
    foreach ($all as $v) {
        if (rb_vehicle_fits($v, $ride)) return $v;
    }
    return null;
}

/** Partition rule (API 1.6 D): same demo_pair; simulated drivers cross partitions while demo is on. */
function rb_same_partition(array $user, array $ride): bool
{
    if (rb_is_sim_driver($user)) return rb_demo_on();
    return (string)$user['demo_pair'] === (string)$ride['demo_pair'];
}

function rb_upcoming_sql(): string
{
    return "(status='accepted' AND scheduled_at IS NOT NULL AND scheduled_at - ? > 3600)";
}

function rb_ride_is_upcoming(array $ride): bool
{
    return $ride['status'] === 'accepted' && $ride['scheduled_at'] !== null && (int)$ride['scheduled_at'] - rb_now() > 3600;
}

/** Number of live jobs (custodian, accepted/arriving/in_progress, not upcoming). */
function rb_driver_live_jobs(int $uid): int
{
    return (int)rb_val("SELECT COUNT(*) FROM rides WHERE driver_id=? AND (status IN ('arriving','in_progress') OR (status='accepted' AND NOT " . rb_upcoming_sql() . '))', [$uid, rb_now()]);
}

function rb_driver_upcoming_jobs(int $uid): int
{
    return (int)rb_val('SELECT COUNT(*) FROM rides WHERE driver_id=? AND ' . rb_upcoming_sql(), [$uid, rb_now()]);
}

function rb_driver_cancel_quota_assert(int $uid): void
{
    [$c, $oldest] = rb_ledger_stats('driver_cancel', rb_user_key($uid), 3600);
    if ($c >= 3 && rb_cfg('rate_limit_scale', 1.0) > 0) {
        rb_fail_retry('Too many cancellations. Try again later.', ($oldest ?? rb_now()) + 3600 - rb_now());
    }
}

/**
 * 4.6 single implementation. $mode 'browse' = rules 1-5, 'accept' = rules 1-7 (the cancel quota is
 * rb_driver_cancel_quota_assert). Returns null when allowed, else the message; 'Ride not found' means the
 * ride is not visible to this user (404 for the caller), anything else is a 409 message.
 */
function rb_driver_can_take(array $user, array $ride, string $mode): ?string
{
    if (!rb_same_partition($user, $ride)) return 'Ride not found';
    if (!rb_is_driver($user)) return 'Ride not found';
    if ((int)$user['id'] === (int)$ride['rider_id']) return 'Ride not found';
    if ($ride['status'] === 'in_progress' && $ride['driver_id'] !== null && (int)$ride['driver_id'] === (int)$user['id']) return 'Ride not found';
    // reservation window (rule 5): only the preferred driver sees it for 120 s
    if ($ride['status'] === 'requested' && $ride['preferred_driver_id'] !== null
        && (int)$ride['preferred_driver_id'] !== (int)$user['id'] && rb_now() < (int)$ride['created_at'] + 120) {
        return 'Ride not found';
    }
    if ($mode === 'browse') {
        if (!rb_driver_live($user)) return 'Go online to accept jobs';
        $vehicles = rb_driver_vehicles((int)$user['id']);
        if (!$vehicles) return 'Add a vehicle before accepting jobs';
        foreach ($vehicles as $v) if (rb_vehicle_fits($v, $ride)) return null;
        return 'Your vehicle does not match this job';
    }
    // accept: eligibility preconditions in contract order
    if (!rb_driver_live($user)) return 'Go online to accept jobs';
    $vehicles = rb_driver_vehicles((int)$user['id']);
    if (!$vehicles) return 'Add a vehicle before accepting jobs';
    $fits = false;
    foreach ($vehicles as $v) if (rb_vehicle_fits($v, $ride)) { $fits = true; break; }
    if (!$fits) return 'Your vehicle does not match this job';
    if (rb_val("SELECT 1 FROM custody_events WHERE ride_id=? AND type='driver_cancelled' AND actor_id=? LIMIT 1", [$ride['id'], $user['id']])) {
        return 'You cancelled this ride earlier';
    }
    $nowUpcoming = $ride['scheduled_at'] !== null && (int)$ride['scheduled_at'] - rb_now() > 3600;
    if ($nowUpcoming) {
        if (rb_driver_upcoming_jobs((int)$user['id']) >= 10) return 'Too many upcoming jobs';
    } elseif (rb_driver_live_jobs((int)$user['id']) > 0) {
        return 'Finish your current job first';
    }
    return null;
}

/**
 * Which view of $ride the viewer gets: owner | involved | browse | null (= not visible, answer 404).
 */
function rb_ride_view(array $ride, array $viewer): ?string
{
    if ((int)$ride['rider_id'] === (int)$viewer['id']) return 'owner';
    if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$ride['id'], $viewer['id']]) !== null) return 'involved';
    if (!rb_is_driver($viewer)) return null;
    $offer = $ride['status'] === 'in_progress' && (int)$ride['handoff_open'] === 1;
    if ($ride['status'] !== 'requested' && !$offer) return null;
    return rb_driver_can_take($viewer, $ride, 'browse') === null ? 'browse' : null;
}

/* ------------------------------------------------------------ JSON */

function rb_milestones(array $ride): array
{
    $label = $ride['kind'] === 'ride' ? 'Arrived' : 'Delivered';
    $st = $ride['status'];
    $at = static fn($v) => $v !== null ? rb_iso((int)$v) : null;
    $planned = true;
    $auth = $ride['accepted_at'] !== null && $st !== 'requested';
    $trans = $ride['started_at'] !== null && $st !== 'requested';
    $done = $st === 'completed';
    if ($done) $auth = $trans = true;
    return [
        ['key' => 'planned', 'label' => 'Planned', 'done' => $planned, 'at' => $at($ride['created_at'])],
        ['key' => 'authorized', 'label' => 'Authorized', 'done' => $auth, 'at' => $auth ? $at($ride['accepted_at'] ?? $ride['started_at'] ?? $ride['completed_at']) : null],
        ['key' => 'in_transit', 'label' => 'In transit', 'done' => $trans, 'at' => $trans ? $at($ride['started_at'] ?? $ride['completed_at']) : null],
        ['key' => 'delivered', 'label' => $label, 'done' => $done, 'at' => $done ? $at($ride['completed_at']) : null],
    ];
}

function rb_milestone_key(array $ride): string
{
    return match ($ride['status']) {
        'requested' => 'planned',
        'accepted', 'arriving' => 'authorized',
        'in_progress' => 'in_transit',
        'completed' => 'delivered',
        default => 'cancelled',
    };
}

/** The instant a request auto-cancels (SPEC 4.5), for status=requested. */
function rb_ride_expires_at(array $ride): ?int
{
    if ($ride['status'] !== 'requested') return null;
    return $ride['scheduled_at'] !== null ? (int)$ride['scheduled_at'] + 1800 : (int)$ride['queued_at'] + 1800;
}

function rb_ride_finished_at(array $ride): ?int
{
    if ($ride['status'] === 'completed') return $ride['completed_at'] !== null ? (int)$ride['completed_at'] : null;
    if ($ride['status'] === 'cancelled') return $ride['cancelled_at'] !== null ? (int)$ride['cancelled_at'] : (int)$ride['updated_at'];
    return null;
}

/** Simulated or real position of the driver for the owner's view (rule C). */
function rb_driver_position_for_owner(array $ride, array $driver): array
{
    if (!in_array($ride['status'], ['accepted', 'arriving', 'in_progress'], true)) return [0.0, 0.0];
    if (rb_is_sim_driver($driver)) {
        return rb_demo_ride_position($ride, $driver);
    }
    if (!rb_driver_live($driver) || $driver['current_lat'] === null || $driver['current_lng'] === null) return [0.0, 0.0];
    return [(float)$driver['current_lat'], (float)$driver['current_lng']];
}

function rb_leg_json(array $leg, array $exact, ?array $driverRow = null): array
{
    $veh = json_decode((string)$leg['vehicle_json'], true);
    $name = $driverRow['name'] ?? (rb_val('SELECT name FROM users WHERE id=?', [$leg['driver_id']]) ?? '');
    return [
        'seq' => (int)$leg['seq'],
        'driver_id' => (int)$leg['driver_id'],
        'driver_name' => (string)$name,
        'status' => (string)$leg['status'],
        'from' => $exact['from'] ? (string)$leg['from_address'] : rb_area((string)$leg['from_address']),
        'to' => $exact['to'] ? (string)$leg['to_address'] : rb_area((string)$leg['to_address']),
        'vehicle' => is_array($veh) ? $veh : null,
    ];
}

function rb_event_json(array $e): array
{
    return [
        'id' => (int)$e['id'],
        'ts' => rb_iso((int)$e['ts']),
        'type' => (string)$e['type'],
        'actor_id' => $e['actor_id'] !== null ? (int)$e['actor_id'] : null,
        'actor_name' => (string)$e['actor_name'],
        'actor_role' => (string)$e['actor_role'],
        'note' => (string)$e['note'],
        'verified' => (bool)$e['verified'],
    ];
}

function rb_coord(float $v, bool $exact, int $dec = 2): float
{
    return $exact ? $v : round($v, $dec);
}

/**
 * The Ride JSON for $viewer (API 2.10). 404 when the ride is not visible.
 * @param string|null $view force a view (callers that already resolved it); null = rb_ride_view()
 */
function rb_ride_json(array $ride, array $viewer, ?string $view = null): array
{
    $view ??= rb_ride_view($ride, $viewer);
    if ($view === null) rb_fail(404, 'Ride not found');
    $now = rb_now();
    $id = (int)$ride['id'];
    $vid = (int)$viewer['id'];
    $owner = $view === 'owner';
    $involved = $view === 'involved';
    $browse = $view === 'browse';
    $status = (string)$ride['status'];

    $legsRows = $owner || $involved ? rb_ride_legs($id) : [];
    $myLeg = null;
    foreach ($legsRows as $l) if ((int)$l['driver_id'] === $vid) $myLeg = $l;

    // address exactness (rule A) and the 7-day reduction
    $exPick = $exDrop = $owner;
    $old = false;
    if ($involved && $myLeg) {
        $fin = rb_ride_finished_at($ride);
        $old = $fin !== null && $now - $fin > 7 * 86400;
        if (!$old) {
            $exPick = (int)$myLeg['seq'] === 1;
            $exDrop = $myLeg['status'] !== 'handed_off';
        }
    }
    $isCustodian = $ride['driver_id'] !== null && (int)$ride['driver_id'] === $vid;
    // Staged release to the custodian (accepting is open to anyone who signs up, so a job does not hand over a person's details at once):
    //   upcoming = accepted more than an hour before its scheduled time: areas only;
    //   enroute  = accepted and on the way: the exact pickup (needed to get there), the drop-off as an area;
    //   from "I've arrived" (arriving, in_progress): exact addresses, stops, notes, names and phone numbers.
    $stage = null;
    if ($involved && $isCustodian) {
        if (rb_ride_is_upcoming($ride)) $stage = 'upcoming';
        elseif ($status === 'accepted') $stage = 'enroute';
    }
    if ($stage === 'upcoming') $exPick = false;
    if ($stage !== null) $exDrop = false;
    $contact = $owner || ($involved && $isCustodian && in_array($status, ['arriving', 'in_progress'], true));

    $pickupAddr = $exPick ? (string)$ride['pickup_address'] : rb_area((string)$ride['pickup_address']);
    $dropAddr = $exDrop ? (string)$ride['dropoff_address'] : ($ride['dropoff_address'] === '' ? '' : rb_area((string)$ride['dropoff_address']));
    $stops = [];
    if ($owner || ($involved && $exPick && $exDrop)) {
        foreach (rb_ride_stops($ride) as $s) {
            $stops[] = ['address' => (string)($s['address'] ?? ''), 'lat' => (float)($s['lat'] ?? 0), 'lng' => (float)($s['lng'] ?? 0)];
        }
    }

    $pickDist = $pickEta = null;
    if ($browse && $viewer['current_lat'] !== null && $viewer['current_lng'] !== null) {
        $mi = rb_haversine_miles((float)$viewer['current_lat'], (float)$viewer['current_lng'], round((float)$ride['pickup_lat'], 2), round((float)$ride['pickup_lng'], 2));
        $pickDist = round($mi, 1);
        $pickEta = max(2, (int)round($mi / 0.4));
    }

    $reservedUntil = null;
    $reservedForMe = false;
    if ($ride['preferred_driver_id'] !== null && $status === 'requested' && $now < (int)$ride['created_at'] + 120) {
        if ($owner) $reservedUntil = rb_iso((int)$ride['created_at'] + 120);
        if ($browse && (int)$ride['preferred_driver_id'] === $vid) $reservedForMe = true;
    }

    $j = [
        'id' => $id,
        'kind' => (string)$ride['kind'],
        'mode' => (string)$ride['mode'],
        'tier' => (string)$ride['tier'],
        'status' => $status,
        'milestone' => rb_milestone_key($ride),
        'milestones' => rb_milestones($ride),
        'rider_id' => (int)$ride['rider_id'],
        'driver_id' => $browse || $ride['driver_id'] === null ? null : (int)$ride['driver_id'],
        'custodian_id' => $browse || $ride['driver_id'] === null ? null : (int)$ride['driver_id'],
        'preferred_driver_id' => $owner && $ride['preferred_driver_id'] !== null ? (int)$ride['preferred_driver_id'] : null,
        'reserved_until' => $reservedUntil,
        'reserved_for_me' => $reservedForMe,
        'pickup_address' => $pickupAddr,
        'pickup_lat' => rb_coord((float)$ride['pickup_lat'], $exPick),
        'pickup_lng' => rb_coord((float)$ride['pickup_lng'], $exPick),
        'dropoff_address' => $dropAddr,
        'dropoff_lat' => rb_coord((float)$ride['dropoff_lat'], $exDrop),
        'dropoff_lng' => rb_coord((float)$ride['dropoff_lng'], $exDrop),
        'pickup_distance_mi' => $pickDist,
        'pickup_eta_min' => $pickEta,
        'stops' => $stops,
        'stops_count' => count(rb_ride_stops($ride)),
        'stops_done' => (int)$ride['stops_done'],
        'preferences' => rb_ride_prefs($ride),
        'scheduled_time' => (string)$ride['scheduled_time'],
        'scheduled_at' => $ride['scheduled_at'] !== null ? rb_iso((int)$ride['scheduled_at']) : null,
        'expires_at' => rb_iso(rb_ride_expires_at($ride)),
        'upcoming' => rb_ride_is_upcoming($ride),
        'duration_hours' => (float)$ride['duration_hours'],
        'distance_miles' => (float)$ride['distance_miles'],
        'distance_source' => (string)$ride['distance_source'],
        'est_minutes' => (int)$ride['est_minutes'],
        'passengers' => (int)$ride['passengers'],
        'notes' => $contact ? (string)$ride['notes'] : '',
        'item_desc' => $browse ? '' : (string)$ride['item_desc'],
        'item_size' => (string)$ride['item_size'],
        'recipient_name' => $contact ? (string)$ride['recipient_name'] : '',
        'recipient_phone' => $contact ? (string)$ride['recipient_phone'] : '',
        'handoff_instructions' => $contact ? (string)$ride['handoff_instructions'] : '',
        'leave_with' => (string)$ride['leave_with'],
        'relay' => (bool)$ride['relay'],
        'consent' => $contact ? (bool)$ride['consent'] : false,
        'share_phone' => (bool)$ride['share_phone'],
        'share_contact_name' => $contact ? (string)$ride['share_contact_name'] : '',
        'share_contact_phone' => $contact ? (string)$ride['share_contact_phone'] : '',
        'fare_estimate' => (float)$ride['fare_estimate'],
        'final_fare' => (float)$ride['final_fare'],
        'tip' => (float)$ride['tip'],
        'payment_method' => (string)$ride['payment_method'],
        'payment_status' => (string)$ride['payment_status'],
        'payment_reference' => (string)$ride['payment_reference'],
        'end_requested_at' => $ride['end_requested_at'] !== null ? rb_iso((int)$ride['end_requested_at']) : null,
        'created_at' => rb_iso((int)$ride['created_at']),
        'accepted_at' => $ride['accepted_at'] !== null ? rb_iso((int)$ride['accepted_at']) : null,
        'started_at' => $ride['started_at'] !== null ? rb_iso((int)$ride['started_at']) : null,
        'completed_at' => $ride['completed_at'] !== null ? rb_iso((int)$ride['completed_at']) : null,
        'legs' => [],
        'custody_events' => [],
        'flag' => $ride['flag'] !== null && $ride['flag'] !== '' ? (string)$ride['flag'] : null,
        'handoff_open' => (int)$ride['handoff_open'] === 1,
        'handoff' => null,
        'has_proof' => $ride['proof_file'] !== null && $ride['proof_file'] !== '',
        'driver' => null,
        'my_rating' => null,
    ];
    // leg-scoped address detail (exact only on the viewer's own leg; areas otherwise)
    foreach ($legsRows as $l) {
        $isFirst = (int)$l['seq'] === 1;
        $exact = ['from' => false, 'to' => false];
        if ($owner) {
            $exact = ['from' => true, 'to' => true];
        } elseif ((int)$l['driver_id'] === $vid && !$old) {
            $exact['from'] = $isFirst ? $exPick : true;
            $exact['to'] = $l['status'] === 'handed_off' ? true : $exDrop;
            if ($stage !== null && (int)$ride['driver_id'] === $vid) {
                $exact['to'] = false;
                if ($stage === 'upcoming') $exact['from'] = false;
            }
        }
        $j['legs'][] = rb_leg_json($l, $exact);
    }
    if ($owner || $involved) {
        foreach (rb_all('SELECT * FROM custody_events WHERE ride_id=? ORDER BY id', [$id]) as $e) $j['custody_events'][] = rb_event_json($e);
    }

    // hand-off offer
    if ((int)$ride['handoff_open'] === 1) {
        $h = [
            'open' => true,
            'meet_address' => (string)$ride['handoff_meet_address'],
            'note' => (string)$ride['handoff_note'],
            'offered_at' => $ride['handoff_offered_at'] !== null ? rb_iso((int)$ride['handoff_offered_at']) : null,
            'offered_by_id' => $ride['handoff_offered_by'] !== null ? (int)$ride['handoff_offered_by'] : null,
        ];
        if ($involved && $ride['handoff_offered_by'] !== null && (int)$ride['handoff_offered_by'] === $vid && $ride['handoff_pin'] !== null) {
            $h['pin'] = (string)$ride['handoff_pin'];
        }
        $j['handoff'] = $h;
    }

    // driver object (owner: live position per rule C; involved: no position)
    if (($owner || $involved) && $ride['driver_id'] !== null) {
        $d = rb_user_row((int)$ride['driver_id']);
        if ($d) {
            $veh = null;
            foreach ($legsRows as $l) if ((int)$l['driver_id'] === (int)$d['id']) $veh = json_decode((string)$l['vehicle_json'], true);
            [$lat, $lng] = $owner ? rb_driver_position_for_owner($ride, $d) : [0.0, 0.0];
            $j['driver'] = [
                'id' => (int)$d['id'], 'name' => (string)$d['name'], 'rating' => round((float)$d['rating'], 2),
                'rating_count' => (int)$d['rating_count'], 'avatar_color' => (string)$d['avatar_color'],
                'current_lat' => $lat, 'current_lng' => $lng, 'hourly_rate' => (float)$d['hourly_rate'],
                'vehicle' => is_array($veh) ? $veh : null, 'is_demo' => (bool)$d['is_demo'],
            ];
        }
    }

    // rider object (involved and browse only)
    if (!$owner) {
        $r = rb_user_row((int)$ride['rider_id']);
        if ($r) {
            $rm = [
                'id' => (int)$r['id'], 'name' => $browse || $stage !== null ? rb_first_name((string)$r['name']) : (string)$r['name'],
                'rating' => round((float)$r['rating'], 2), 'rating_count' => (int)$r['rating_count'],
                'avatar_color' => (string)$r['avatar_color'], 'is_demo' => (bool)$r['is_demo'],
            ];
            if ($involved) $rm['phone'] = ($contact && (int)$ride['share_phone'] === 1) ? (string)$r['phone'] : '';
            $j['rider'] = $rm;
        }
    }

    if (!$browse) {
        $mr = rb_one('SELECT stars,tip,comment,created_at FROM ratings WHERE ride_id=? AND rater_id=?', [$id, $vid]);
        if ($mr) $j['my_rating'] = ['stars' => (int)$mr['stars'], 'tip' => (float)$mr['tip'], 'comment' => (string)$mr['comment'], 'at' => rb_iso((int)$mr['created_at'])];
    }

    if ($owner) {
        $pins = null;
        if ($ride['kind'] === 'delivery' && in_array($status, ['requested', 'accepted', 'arriving', 'in_progress'], true)) {
            $pins = ['pickup' => $ride['pickup_pin'], 'delivery' => $ride['leave_with'] === 'door' ? null : $ride['delivery_pin']];
        }
        $j['pins'] = $pins;
        $j['share_token'] = (string)$ride['share_token'];
    }

    return rb_hook_filter('ride.json', $j, $ride, $viewer, $view);
}

/* ------------------------------------------------------------ lifecycle helpers (call inside rb_tx) */

/** After a failed guarded UPDATE: the 409 that matches the state actually found. */
function rb_state_conflict(int $rideId, string $to): never
{
    $cur = rb_one('SELECT status FROM rides WHERE id=?', [$rideId]);
    if (!$cur) rb_fail(404, 'Ride not found');
    if (in_array($cur['status'], ['completed', 'cancelled'], true)) rb_fail(409, 'Ride already finished');
    rb_fail(409, 'Invalid status transition: ' . $cur['status'] . ' -> ' . $to);
}

/**
 * Complete an in_progress ride: final fare (SPEC 5.4), legs, PIN purge, cash auto-pay, event. Guarded update; 409 on a lost race.
 * $eventType is 'completed' (rides, freight) or 'delivered' (deliveries). Returns the final fare.
 */
function rb_ride_finish(array $ride, ?array $actor, string $actorRole, ?int $at = null, string $eventType = 'completed', string $note = '', bool $verified = false): float
{
    $now = rb_now();
    $at ??= $now;
    $id = (int)$ride['id'];
    [$final] = rb_final_fare($ride, $at);
    $bump = $actorRole === 'driver' ? ', activity_at=' . $now : '';
    $n = rb_exec("UPDATE rides SET status='completed', completed_at=?, final_fare=?, pickup_pin=NULL, delivery_pin=NULL, handoff_pin=NULL,
                  handoff_open=0, updated_at=?{$bump} WHERE id=? AND status='in_progress'", [$at, $final, $now, $id]);
    if ($n !== 1) rb_state_conflict($id, 'completed');
    rb_exec("UPDATE ride_legs SET status='completed', ended_at=? WHERE ride_id=? AND status='active'", [$at, $id]);
    rb_event_add($id, $eventType, $actor, $actorRole, $note, $verified, $at);
    rb_pin_guard_clear($id, 'handoff');
    if ($ride['payment_method'] === 'cash') rb_pay_cash_settle($id, (int)$ride['rider_id'], $final);
    return $final;
}

/** Terminal cancel (never charged): guarded; legs cancelled; PINs purged; hand-off closed; event `cancelled`. */
function rb_ride_cancel_terminal(array $ride, ?array $actor, string $actorRole, string $note = '', bool $flag = false, ?string $eventType = null): void
{
    $now = rb_now();
    $id = (int)$ride['id'];
    $flagSql = $flag ? ', flag=' . rb_db()->quote($note !== '' ? $note : 'Cancelled') : '';
    $n = rb_exec("UPDATE rides SET status='cancelled', cancelled_at=?, final_fare=0, pickup_pin=NULL, delivery_pin=NULL, handoff_pin=NULL,
                  handoff_open=0, updated_at=?{$flagSql} WHERE id=? AND status IN ('requested','accepted','arriving','in_progress')", [$now, $now, $id]);
    if ($n !== 1) rb_state_conflict($id, 'cancelled');
    rb_exec("UPDATE ride_legs SET status='cancelled', ended_at=? WHERE ride_id=? AND status='active'", [$now, $id]);
    rb_event_add($id, $eventType ?? 'cancelled', $actor, $actorRole, $note, false, $now);
    rb_pin_guard_clear($id, 'handoff');
    // an unpaid pending payment can never be completed now
    rb_exec("UPDATE payments SET status='failed', updated_at=? WHERE ride_id=? AND status='pending'", [$now, $id]);
}

/** System closure (expiry): actor_role 'system', actor_id NULL. */
function rb_ride_cancel_system(array $ride, string $note, bool $flag = false): void
{
    rb_ride_cancel_terminal($ride, null, 'system', $note, $flag);
}

/** Re-queue after the assigned driver cancels from accepted/arriving (SPEC 4.1). */
function rb_ride_requeue(array $ride, array $driver, string $note = '', string $roleNote = ''): void
{
    $now = rb_now();
    $id = (int)$ride['id'];
    $ride2 = $ride;
    $ride2['queued_at'] = $now;
    $ride2['preferred_driver_id'] = null;
    $dispatch = rb_demo_dispatch_time($ride2);
    $n = rb_exec("UPDATE rides SET status='requested', driver_id=NULL, preferred_driver_id=NULL, accepted_at=NULL, queued_at=?, activity_at=?,
                  updated_at=?, demo_driver_id=NULL, demo_go=NULL, demo_t0=NULL, demo_dispatch_at=?
                  WHERE id=? AND status IN ('accepted','arriving') AND driver_id=?", [$now, $now, $now, $dispatch, $id, (int)$driver['id']]);
    if ($n !== 1) rb_state_conflict($id, 'requested');
    rb_exec('DELETE FROM ride_legs WHERE ride_id=?', [$id]);
    rb_event_add($id, 'driver_cancelled', $driver, 'driver', $note, false, $now);
}

/** Is the custodian of an in_progress ride out of contact (SPEC 4.5)? */
function rb_custodian_absent(array $ride): bool
{
    if ($ride['driver_id'] === null) return true;
    $d = rb_user_row((int)$ride['driver_id']);
    if (!$d || $d['deleted_at'] !== null) return true;
    if (rb_is_sim_driver($d)) return false;
    if ((int)$d['is_online'] !== 1 || $d['position_at'] === null) return true;
    return (int)$d['position_at'] < rb_now() - 900;
}

/** Rider may cancel an in_progress ride only when stale or flagged. */
function rb_rider_may_cancel_in_progress(array $ride): bool
{
    if (rb_val("SELECT 1 FROM custody_events WHERE ride_id=? AND type='exception' AND actor_role='driver' LIMIT 1", [$ride['id']]) !== null) return true;
    return rb_now() > (int)$ride['activity_at'] + 3600 && rb_custodian_absent($ride);
}

/* ------------------------------------------------------------ preference catalogue (SPEC 5.9) */

/** key => [group, exclusive, kinds] */
function rb_pref_catalogue(): array
{
    $ride = ['ride'];
    $cargo = ['delivery', 'freight'];
    return [
        'chat' => ['conversation', true, $ride], 'quiet' => ['conversation', true, $ride],
        'music_ok' => ['music', true, $ride], 'no_music' => ['music', true, $ride],
        'food_ok' => ['food', true, $ride], 'no_food' => ['food', true, $ride],
        'no_smoking' => ['smoking', false, $ride],
        'pet' => ['pets', false, $ride], 'service_animal' => ['pets', false, $ride],
        'luggage' => ['luggage', false, $ride], 'bag_help' => ['luggage', false, $ride],
        'wheelchair_vehicle' => ['access', false, $ride], 'step_free' => ['access', false, $ride], 'mobility_aid' => ['access', false, $ride],
        'cool' => ['climate', true, $ride], 'warm' => ['climate', true, $ride],
        'child_seat' => ['child', false, $ride], 'booster' => ['child', false, $ride],
        'no_calls' => ['calls', false, $ride],
        'fragile' => ['handling', false, $cargo], 'keep_upright' => ['handling', false, $cargo],
        'stairs' => ['handling', false, $cargo], 'no_elevator' => ['handling', false, $cargo],
        'help_load' => ['handling', false, ['freight']],
    ];
}

function rb_v_preferences(array $in, string $kind): array
{
    if (!rb_has($in, 'preferences')) return [];
    $p = $in['preferences'];
    if (!is_array($p) || !array_is_list($p)) rb_fail(422, 'Preferences must be a list', 'preferences');
    if (count($p) > 20) rb_fail(422, 'At most 20 preferences', 'preferences');
    $cat = rb_pref_catalogue();
    $seen = [];
    $groups = [];
    foreach ($p as $k) {
        if (!is_string($k) || !isset($cat[$k]) || !in_array($kind, $cat[$k][2], true)) rb_fail(422, 'Unknown preference', 'preferences');
        if (isset($seen[$k])) continue;
        $seen[$k] = true;
        [$g, $excl] = $cat[$k];
        if ($excl) {
            if (isset($groups[$g])) rb_fail(422, 'Two preferences cannot be combined', 'preferences');
            $groups[$g] = true;
        }
    }
    return array_keys($seen);
}
