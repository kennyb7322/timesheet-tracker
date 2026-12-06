<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Deliveries and freight handling (API 3.5, 3.8; SPEC 4.1-4.4, 6.4):
 *   PIN-verified pickup, relay hand-off (offer / accept / cancel), PIN or photo delivery, exceptions, PIN rotation,
 *   the chain-of-custody timeline, the authenticated proof-of-delivery image, the public tracking link,
 *   and the demo-driver hooks that let simulated drivers run a delivery (and a relay) on their own.
 *
 * Conventions shared with the core (rides.php / routes_rides.php):
 *   - the handler ticks first (outside any transaction), then does every read, check and write inside ONE rb_tx;
 *   - status-changing statements are guarded (WHERE id=? AND status=? AND driver_id=?);
 *   - a wrong PIN is recorded INSIDE the same transaction (so the count survives) and the 422/429 is thrown after commit;
 *   - evaluation order: 404 (not a party) -> 403 (wrong role or not the custodian) -> 400/422 (shape) -> 409 (state) -> secrets.
 */

const RB_PROOF_MAX_BYTES = 409600;            // decoded photo, API 3.5
const RB_PROOF_B64_MAX = 546140;              // ceil(409600 / 3) * 4 plus slack: refuse before decoding
const RB_PROOF_USER_QUOTA = 209715200;        // 200 MB of proofs per driver
const RB_PROOF_MIN_SIDE = 16;
const RB_PROOF_MAX_SIDE = 8000;
const RB_TRACK_TTL = 14 * 86400;              // tracking links die 14 days after completion or cancellation
const RB_MAX_EXCEPTIONS = 10;                 // per ride
const RB_MAX_ROTATIONS = 20;                  // PIN rotations per ride

/* ------------------------------------------------------------ small helpers */

/** The 4-digit PIN from a body; 422 (not counted as an attempt) when missing or malformed. */
function rb_dl_pin(array $b): string
{
    if (!rb_has($b, 'pin') || !is_string($b['pin']) || !preg_match('/^\d{4}$/D', trim($b['pin']))) {
        rb_fail(422, 'PIN must be 4 digits', 'pin');
    }
    return trim($b['pin']);
}

/** 404 for non-parties, 403 for the rider or for a driver who is not the current custodian. */
function rb_dl_assert_custodian(array $r, array $user): void
{
    $uid = (int)$user['id'];
    if ((int)$r['rider_id'] === $uid) rb_fail(403, 'Only the assigned driver can do that');
    if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [(int)$r['id'], $uid]) === null) rb_fail(404, 'Ride not found');
    if ($r['driver_id'] === null || (int)$r['driver_id'] !== $uid) rb_fail(403, 'Only the assigned driver can do that');
}

function rb_dl_finished(array $r): bool
{
    return in_array($r['status'], ['completed', 'cancelled'], true);
}

/**
 * Compare a PIN inside the caller's transaction (SPEC 4.4). Throws 423/429 when locked (nothing is written yet).
 * Returns null when the PIN is right; otherwise the failure has been recorded and the returned error must be thrown
 * AFTER the transaction commits (throwing inside it would roll the counter back).
 */
function rb_dl_pin_try(int $rideId, string $scope, int $uid, ?string $expected, string $given): ?RbApiError
{
    rb_pin_guard_assert($rideId, $scope, $uid);
    if ($expected !== null && $expected !== '' && hash_equals($expected, $given)) {
        rb_pin_guard_reset($rideId, $scope, $uid);
        return null;
    }
    try {
        $left = rb_pin_guard_fail($rideId, $scope, $uid);
    } catch (RbApiError $e) {
        if ($e->status === 429) return $e;
        throw $e;
    }
    return new RbApiError(422, 'Incorrect PIN. ' . $left . ' attempt' . ($left === 1 ? '' : 's') . ' left.', 'pin');
}

/** A PIN that differs from every value in $taken (the other PINs of the ride, the old value). */
function rb_dl_fresh_pin(array &$taken): string
{
    do {
        $p = rb_pin();
    } while (in_array($p, $taken, true));
    $taken[] = $p;
    return $p;
}

function rb_dl_open_pins(array $r): array
{
    return array_values(array_filter([$r['pickup_pin'], $r['delivery_pin'], $r['handoff_pin']], static fn($p) => $p !== null && $p !== ''));
}

/** Close an open hand-off offer in the ride row (the caller writes the custody event). */
const RB_DL_CLEAR_OFFER = "handoff_open=0, handoff_pin=NULL, handoff_meet_address='', handoff_note='', handoff_offered_at=NULL, handoff_offered_by=NULL";

/* ------------------------------------------------------------ proof photos */

/**
 * Validate a `data:image/jpeg|png;base64,...` photo (API 3.5). The type is decided by the bytes, never by the client.
 * JPEG metadata (Exif, XMP: these can carry GPS) is dropped; the stored file is the pixels only.
 * @return array{bytes:string, ext:string}
 */
function rb_dl_photo(mixed $v): array
{
    if (!is_string($v)) rb_fail(422, 'Photo must be a JPEG or PNG data URL', 'photo');
    if (strlen($v) > RB_PROOF_B64_MAX + 40) rb_fail(422, 'Photo is too large (400 KB at most)', 'photo');
    $b64 = null;
    foreach (['data:image/jpeg;base64,', 'data:image/png;base64,'] as $prefix) {
        if (str_starts_with($v, $prefix)) $b64 = substr($v, strlen($prefix));
    }
    if ($b64 === null || $b64 === '') rb_fail(422, 'Photo must be a JPEG or PNG data URL', 'photo');
    $bin = base64_decode($b64, true);
    if ($bin === false || $bin === '') rb_fail(422, 'Photo is not valid base64', 'photo');
    if (strlen($bin) > RB_PROOF_MAX_BYTES) rb_fail(422, 'Photo is too large (400 KB at most)', 'photo');
    $info = @getimagesizefromstring($bin);
    if (!is_array($info) || !in_array($info[2] ?? 0, [IMAGETYPE_JPEG, IMAGETYPE_PNG], true)) {
        rb_fail(422, 'Photo must be a real JPEG or PNG image', 'photo');
    }
    $w = (int)$info[0];
    $h = (int)$info[1];
    if ($w < RB_PROOF_MIN_SIDE || $h < RB_PROOF_MIN_SIDE || $w > RB_PROOF_MAX_SIDE || $h > RB_PROOF_MAX_SIDE) {
        rb_fail(422, 'Photo must be between ' . RB_PROOF_MIN_SIDE . ' and ' . RB_PROOF_MAX_SIDE . ' pixels on each side', 'photo');
    }
    $isJpeg = $info[2] === IMAGETYPE_JPEG;
    if ($isJpeg) $bin = rb_dl_jpeg_strip($bin);
    return ['bytes' => $bin, 'ext' => $isJpeg ? 'jpg' : 'png'];
}

/** Remove APP1 (Exif / XMP) segments from a JPEG. Any structural surprise returns the input unchanged. */
function rb_dl_jpeg_strip(string $b): string
{
    $n = strlen($b);
    if ($n < 4 || $b[0] !== "\xFF" || $b[1] !== "\xD8") return $b;
    $out = "\xFF\xD8";
    $i = 2;
    while ($i < $n) {
        if ($b[$i] !== "\xFF") return $b;
        while ($i < $n && $b[$i] === "\xFF") $i++;       // fill bytes
        if ($i >= $n) return $b;
        $m = ord($b[$i]);
        $i++;
        if ($m === 0xD9) {                                // EOI
            $out .= "\xFF\xD9";
            return $out . substr($b, $i);
        }
        if ($m === 0x01 || ($m >= 0xD0 && $m <= 0xD8)) {  // standalone markers
            $out .= "\xFF" . chr($m);
            continue;
        }
        if ($i + 2 > $n) return $b;
        $len = (ord($b[$i]) << 8) | ord($b[$i + 1]);
        if ($len < 2 || $i + $len > $n) return $b;
        if ($m !== 0xE1) $out .= "\xFF" . chr($m) . substr($b, $i, $len);
        $i += $len;
        if ($m === 0xDA) {                                // start of scan: the rest is entropy-coded data
            return $out . substr($b, $i);
        }
    }
    return $b;
}

function rb_dl_proof_write(int $rideId, string $bytes, string $ext): string
{
    $dir = rb_data_dir() . '/proof';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) throw new RuntimeException('cannot create the proof directory');
    $name = $rideId . '-' . rb_hex(8) . '.' . $ext;
    $path = $dir . '/' . $name;
    if (@file_put_contents($path, $bytes, LOCK_EX) !== strlen($bytes)) {
        @unlink($path);
        throw new RuntimeException('cannot write the proof file');
    }
    @chmod($path, 0600);
    return $name;
}

/** Storage caps (API 3.5): 200 MB per driver and the global quota. 422 when a new photo would not fit. */
function rb_dl_proof_quota_assert(int $driverId, int $size): void
{
    $mine = (int)rb_val('SELECT COALESCE(SUM(proof_bytes),0) FROM rides WHERE driver_id=? AND proof_bytes>0', [$driverId]);
    $all = (int)rb_val('SELECT COALESCE(SUM(proof_bytes),0) FROM rides WHERE proof_bytes>0');
    $cap = max(0, (int)rb_cfg('proof_quota_mb', 1024)) * 1048576;
    if ($mine + $size > RB_PROOF_USER_QUOTA || $all + $size > $cap) rb_fail(422, 'Photo storage is full', 'photo');
}

/** The bundled 64x64 PNG a simulated driver attaches to a door delivery (SPEC 6.4). */
function rb_demo_proof_png(): string
{
    return (string)base64_decode(
        'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAABBElEQVR42u3asQ3CQBBE0euCFNEC/dAtxTghdUqARIDsxSwzy6wZ6XL/JxnubO84HM+t1zDAAAP+BjDd5rKFBFR2JyRDNn0jY+jXx4adAtTqA4MBggDN+jWDAQYYoAE4XS+P1RLwrH9rUAS81McGOcBifRvAWn0PQKJeCJCrbwDosQ+k6yUA39T/HpC+9fGATy8MqYcBEpeH1GMAiQhUPREQpADruYDFIGw96zewlgWvp/wLBXHwevA+EBsY9fiNLDAw6ik7cXvAdoP0W4maeu5hrqCefhpl11ccp6n1Rc8DvHq/GzXAgNlfKQ0oAnhWQgDQftxmDwNPOxk589SiAQYYwFx3mjBHSU4Z9vkAAAAASUVORK5CYII=',
        true
    );
}

/* ------------------------------------------------------------ custody transfer (relay hand-off) */

/**
 * Hand a delivery to $new (inside rb_tx): leg 1 ends `handed_off`, leg 2 starts, the offer closes, custody moves.
 * $simT0 is set only when a simulated driver takes over (the demo clock then finishes the delivery).
 */
function rb_dl_transfer(array $ride, array $new, array $vehicle, int $at, string $note, bool $verified, ?int $simT0): void
{
    $id = (int)$ride['id'];
    $now = rb_now();
    $meet = (string)$ride['handoff_meet_address'];
    $clear = RB_DL_CLEAR_OFFER;
    if ($simT0 !== null) {
        $n = rb_exec("UPDATE rides SET driver_id=?, {$clear}, activity_at=?, updated_at=?, demo_driver_id=?, demo_go=NULL, demo_t0=?
                      WHERE id=? AND status='in_progress' AND handoff_open=1 AND driver_id=?",
            [(int)$new['id'], $at, $now, (int)$new['id'], $simT0, $id, (int)$ride['driver_id']]);
    } else {
        $n = rb_exec("UPDATE rides SET driver_id=?, {$clear}, activity_at=?, updated_at=?, demo_driver_id=NULL
                      WHERE id=? AND status='in_progress' AND handoff_open=1 AND driver_id=?",
            [(int)$new['id'], $at, $now, $id, (int)$ride['driver_id']]);
    }
    if ($n !== 1) rb_fail(409, 'This hand-off is no longer available');
    rb_exec("UPDATE ride_legs SET status='handed_off', to_address=?, ended_at=? WHERE ride_id=? AND status='active'", [$meet, $at, $id]);
    rb_conflict(function () use ($id, $new, $meet, $ride, $vehicle, $at) {
        rb_exec('INSERT INTO ride_legs(ride_id,seq,driver_id,status,from_address,to_address,vehicle_json,started_at) VALUES(?,?,?,?,?,?,?,?)',
            [$id, 2, (int)$new['id'], 'active', $meet, (string)$ride['dropoff_address'], json_encode(rb_vehicle_json($vehicle)), $at]);
    }, 'The ride just changed. Please retry.');
    rb_event_add($id, 'handoff_accepted', $new, 'driver', $note, $verified, $at);
    rb_pin_guard_clear($id, 'handoff');
}

/** The offer is withdrawn once 30 wrong tries have been made on it (SPEC 4.4). Runs inside rb_tx. Returns true when withdrawn. */
function rb_dl_offer_cap(array $r): bool
{
    $id = (int)$r['id'];
    if (rb_pin_guard_total($id, 'handoff') < RB_PIN_OFFER_MAX) return false;
    $n = rb_exec('UPDATE rides SET ' . RB_DL_CLEAR_OFFER . ", updated_at=? WHERE id=? AND handoff_open=1 AND status='in_progress'", [rb_now(), $id]);
    if ($n === 1) rb_event_add($id, 'handoff_cancelled', null, 'system', 'Too many wrong PIN attempts', false, rb_now());
    rb_pin_guard_clear($id, 'handoff');
    return $n === 1;
}

/* ------------------------------------------------------------ public tracking (API 3.8) */

function rb_dl_eta_text(array $r): string
{
    $st = (string)$r['status'];
    if ($st === 'completed') return $r['kind'] === 'delivery' ? 'Delivered' : 'Completed';
    if ($st === 'cancelled') return 'Cancelled';
    if ($r['flag'] !== null && $r['flag'] !== '') return 'Delivery issue reported';
    switch ($st) {
        case 'requested':
            return $r['scheduled_at'] !== null ? 'Scheduled - waiting for a driver' : 'Waiting for a driver';
        case 'accepted':
            return 'Driver assigned';
        case 'arriving':
            return 'Driver arriving at pickup';
    }
    if ($r['mode'] === 'hourly') return 'In progress';
    $elapsed = max(0, rb_now() - ($r['started_at'] !== null ? (int)$r['started_at'] : rb_now()));
    $est = (int)$r['est_minutes'];
    if ($elapsed > $est * 60) return 'In transit - arriving shortly';
    return 'In transit - about ' . max(1, $est - intdiv($elapsed, 60)) . ' min left';
}

/** Exactly the public keys, nothing else: no ids, PINs, phones, plates, item text, notes, proof or exact addresses. */
function rb_dl_track_json(array $r): array
{
    $st = (string)$r['status'];
    $legs = rb_ride_legs((int)$r['id']);
    $last = $legs ? $legs[count($legs) - 1] : null;
    $first = $vehicle = null;
    if ($r['driver_id'] !== null && $st !== 'requested' && $st !== 'cancelled') {
        $d = rb_user_row((int)$r['driver_id']);
        if ($d && $d['deleted_at'] === null) $first = rb_first_name((string)$d['name']);
        foreach ($legs as $l) {
            if ((int)$l['driver_id'] === (int)$r['driver_id']) {
                $v = json_decode((string)$l['vehicle_json'], true);
                if (is_array($v)) {
                    $parts = array_filter([trim((string)($v['color'] ?? '')), trim((string)($v['make'] ?? '')), trim((string)($v['model'] ?? ''))], static fn($x) => $x !== '');
                    $vehicle = $parts ? implode(' ', $parts) : null;
                }
            }
        }
        if ($first === null) $vehicle = null;
    }
    return [
        'kind' => (string)$r['kind'],
        'milestone' => rb_milestone_key($r),
        'milestones' => rb_milestones($r),
        'status' => $st,
        'eta_text' => rb_dl_eta_text($r),
        'driver_first_name' => $first,
        'vehicle_summary' => $vehicle,
        'pickup_area' => rb_area((string)$r['pickup_address']),
        'dropoff_area' => (string)$r['dropoff_address'] === '' ? '' : rb_area((string)$r['dropoff_address']),
        'scheduled_for' => $r['scheduled_at'] !== null ? rb_iso((int)$r['scheduled_at']) : null,
        'flagged' => $r['flag'] !== null && $r['flag'] !== '',
        'leg' => $last ? (int)$last['seq'] : null,
        'legs_total' => ($r['kind'] === 'delivery' && (int)$r['relay'] === 1) ? 2 : 1,
        'updated_at' => rb_iso((int)$r['updated_at']),
    ];
}

/* ------------------------------------------------------------ demo drivers (SPEC 6.4) */

/** @return array{0:array,1:array}|null a simulated driver other than the current custodian, with a vehicle that serves the ride */
function rb_dl_demo_second_driver(array $ride): ?array
{
    $cur = $ride['driver_id'] !== null ? (int)$ride['driver_id'] : 0;
    foreach ([true, false] as $sameTier) {
        foreach ([1, 2, 3, 4, 5] as $slot) {
            $d = rb_sim_driver($slot);
            if (!$d || (int)$d['id'] === $cur) continue;
            $veh = rb_pick_vehicle((int)$d['id'], $ride);
            if (!$veh || ($sameTier && $veh['tier'] !== $ride['tier'])) continue;
            return [$d, $veh];
        }
    }
    return null;
}

/** demo.tick: a hand-off offered by a human driver is taken by a simulated driver after demo_handoff_accept_seconds. */
function rb_dl_demo_offer_tick(array $r, int $now): void
{
    if ($r['status'] !== 'in_progress' || (int)$r['handoff_open'] !== 1 || $r['kind'] !== 'delivery' || $r['handoff_offered_at'] === null) return;
    $delay = (int)rb_cfg('demo_handoff_accept_seconds', 30);
    if ($delay <= 0) return;
    $due = (int)$r['handoff_offered_at'] + $delay;
    if ($now < $due) return;
    $by = $r['handoff_offered_by'] !== null ? rb_user_row((int)$r['handoff_offered_by']) : null;
    if (!$by || rb_is_sim_driver($by)) return;                 // simulated offers belong to the timeline
    rb_demo_seed();
    try {
        rb_tx(function () use ($r, $due) {
            $cur = rb_one('SELECT * FROM rides WHERE id=?', [(int)$r['id']]);
            if (!$cur || $cur['status'] !== 'in_progress' || (int)$cur['handoff_open'] !== 1 || (int)$cur['handoff_offered_by'] !== (int)$r['handoff_offered_by']
                || (int)$cur['handoff_offered_at'] !== (int)$r['handoff_offered_at']) return;
            $pick = rb_dl_demo_second_driver($cur);
            if (!$pick) return;
            $t0 = $due - (int)round(52 / rb_demo_speed());
            rb_dl_transfer($cur, $pick[0], $pick[1], $due, '(demo driver)', true, $t0);
        });
    } catch (RbApiError $e) {
        // a human accepted or withdrew first: nothing to do
    }
}

function rb_dl_register_demo_hooks(): void
{
    rb_hook_register('demo.tick', 'rb_dl_demo_offer_tick');

    rb_hook_register('demo.delivery.start', function (array $r, int $at): void {
        $sim = rb_user_row((int)$r['demo_driver_id']);
        $now = rb_now();
        $n = rb_exec("UPDATE rides SET status='in_progress', started_at=?, activity_at=?, updated_at=? WHERE id=? AND status='arriving' AND demo_driver_id IS NOT NULL",
            [$at, $at, $now, (int)$r['id']]);
        if ($n !== 1) rb_fail(409, 'The ride just changed');
        rb_event_add((int)$r['id'], 'pickup_verified', $sim, 'driver', '(demo driver)', true, $at);
    });

    rb_hook_register('demo.delivery.handoff_offer', function (array $r, int $at): void {
        $sim = rb_user_row((int)$r['demo_driver_id']);
        $taken = rb_dl_open_pins($r);
        $pin = rb_dl_fresh_pin($taken);
        $meet = 'Midpoint hand-off point';
        $n = rb_exec("UPDATE rides SET handoff_open=1, handoff_pin=?, handoff_meet_address=?, handoff_note='', handoff_offered_at=?, handoff_offered_by=?, updated_at=?
                      WHERE id=? AND status='in_progress' AND handoff_open=0 AND driver_id=?",
            [$pin, $meet, $at, (int)$sim['id'], rb_now(), (int)$r['id'], (int)$sim['id']]);
        if ($n !== 1) rb_fail(409, 'The ride just changed');
        rb_pin_guard_clear((int)$r['id'], 'handoff');
        rb_event_add((int)$r['id'], 'handoff_offered', $sim, 'driver', $meet, false, $at);
    });

    rb_hook_register('demo.delivery.handoff_accept', function (array $r, int $at): void {
        $pick = rb_dl_demo_second_driver($r);
        if (!$pick) rb_fail(409, 'No second simulated driver is available');
        rb_dl_transfer($r, $pick[0], $pick[1], $at, '(demo driver)', true, $at - (int)round(52 / rb_demo_speed()));
    });

    rb_hook_register('demo.delivery.complete', function (array $r, int $at): void {
        $sim = rb_user_row((int)$r['demo_driver_id']);
        $door = $r['leave_with'] === 'door';
        rb_ride_finish($r, $sim, 'driver', $at, 'delivered', '(demo driver)', !$door);
        if ($door) {
            $png = rb_demo_proof_png();
            $name = rb_dl_proof_write((int)$r['id'], $png, 'png');
            rb_exec('UPDATE rides SET proof_file=?, proof_bytes=? WHERE id=?', [$name, strlen($png), (int)$r['id']]);
        }
    });

    // account deletion: a driver's free-text hand-off details must not outlive the account
    rb_hook_register('account.delete', function (array $user): void {
        rb_exec("UPDATE rides SET handoff_note='', handoff_meet_address='' WHERE handoff_offered_by=?", [(int)$user['id']]);
    });
}

/* ------------------------------------------------------------ routes */

function rb_register_delivery(): void
{
    rb_dl_register_demo_hooks();

    /* ---- pickup: the sender's PIN, given to the driver in person ---- */
    rb_route('POST', '/rides/{id}/pickup', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        $res = rb_tx(function () use ($user, $id, $uid, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            rb_dl_assert_custodian($r, $user);
            $pin = rb_dl_pin($b);
            if ($r['kind'] !== 'delivery') rb_fail(409, 'Pickup PINs are only used for deliveries');
            if (rb_dl_finished($r)) rb_fail(409, 'Ride already finished');
            if ($r['status'] === 'in_progress') rb_fail(409, 'The pickup was already verified');
            if ($r['status'] !== 'arriving') rb_fail(409, 'Mark the delivery as arriving before verifying the pickup');
            if ($r['scheduled_at'] !== null && $r['demo_go'] === null && rb_now() < (int)$r['scheduled_at'] - 900) rb_fail(409, 'Too early for this scheduled trip');
            $err = rb_dl_pin_try($id, 'pickup', $uid, $r['pickup_pin'] !== null ? (string)$r['pickup_pin'] : null, $pin);
            if ($err) return ['err' => $err];
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET status='in_progress', started_at=?, activity_at=?, updated_at=? WHERE id=? AND status='arriving' AND driver_id=?", [$now, $now, $now, $id, $uid]);
            if ($n !== 1) rb_state_conflict($id, 'in_progress');
            rb_event_add($id, 'pickup_verified', $user, 'driver', '', true, $now);
            return [];
        });
        if (isset($res['err'])) throw $res['err'];
        return rb_ride_response($id, $user, 'involved');
    });

    /* ---- relay hand-off ---- */
    rb_route('POST', '/rides/{id}/handoff/offer', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $uid, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            rb_dl_assert_custodian($r, $user);
            $meet = rb_v_str($b, 'meet_address', 1, 200);
            $note = rb_v_str($b, 'note', 0, 200, false);
            if ($r['kind'] !== 'delivery' || (int)$r['relay'] !== 1) rb_fail(409, 'Relay hand-off was not enabled for this delivery');
            if (rb_dl_finished($r)) rb_fail(409, 'Ride already finished');
            if ($r['status'] !== 'in_progress') rb_fail(409, 'The delivery must be in progress to hand off');
            if ((int)$r['handoff_open'] === 1) rb_fail(409, 'A hand-off offer is already open');
            if ((int)rb_val('SELECT COUNT(*) FROM ride_legs WHERE ride_id=?', [$id]) >= 2) rb_fail(409, 'This delivery was already handed off once');
            $taken = rb_dl_open_pins($r);
            $pin = rb_dl_fresh_pin($taken);
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET handoff_open=1, handoff_pin=?, handoff_meet_address=?, handoff_note=?, handoff_offered_at=?, handoff_offered_by=?, updated_at=?
                          WHERE id=? AND status='in_progress' AND handoff_open=0 AND driver_id=?", [$pin, $meet, $note, $now, $uid, $now, $id, $uid]);
            if ($n !== 1) rb_state_conflict($id, 'handoff offer');
            rb_pin_guard_clear($id, 'handoff');
            rb_event_add($id, 'handoff_offered', $user, 'driver', $meet, false, $now);
        });
        return rb_ride_response($id, $user, 'involved');
    });

    rb_route('POST', '/rides/{id}/handoff/accept', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        $res = rb_tx(function () use ($id, $uid, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] === $uid) rb_fail(403, 'You cannot accept a hand-off on your own delivery');
            if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]) !== null) rb_fail(403, 'Only another driver can accept this hand-off');
            $me = rb_user_row($uid);
            // the offer is invisible (404) unless it is open and this driver could take it
            if (!$me || $r['status'] !== 'in_progress' || (int)$r['handoff_open'] !== 1 || rb_ride_view($r, $me) !== 'browse') rb_fail(404, 'Ride not found');
            $pin = rb_dl_pin($b);
            $msg = rb_driver_can_take($me, $r, 'accept');
            if ($msg === 'Ride not found') rb_fail(404, 'Ride not found');
            if ($msg !== null) rb_fail(409, $msg);
            $veh = rb_pick_vehicle($uid, $r);
            if (!$veh) rb_fail(409, 'Your vehicle does not match this job');
            $err = rb_dl_pin_try($id, 'handoff', $uid, $r['handoff_pin'] !== null ? (string)$r['handoff_pin'] : null, $pin);
            if ($err) {
                if (rb_dl_offer_cap($r) && $err->status === 422) {
                    $err = new RbApiError(422, 'Incorrect PIN. This hand-off offer was withdrawn after too many wrong attempts.', 'pin');
                }
                return ['err' => $err];
            }
            rb_dl_transfer($r, $me, $veh, rb_now(), (string)$r['handoff_meet_address'], true, null);
            return [];
        });
        if (isset($res['err'])) throw $res['err'];
        return rb_ride_response($id, $user, 'involved');
    });

    rb_route('POST', '/rides/{id}/handoff/cancel', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $uid) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            rb_dl_assert_custodian($r, $user);
            if ((int)$r['handoff_open'] !== 1 || $r['status'] !== 'in_progress') rb_fail(409, 'There is no open hand-off offer');
            $now = rb_now();
            $n = rb_exec('UPDATE rides SET ' . RB_DL_CLEAR_OFFER . ", updated_at=? WHERE id=? AND handoff_open=1 AND status='in_progress' AND driver_id=?", [$now, $id, $uid]);
            if ($n !== 1) rb_fail(409, 'There is no open hand-off offer');
            rb_pin_guard_clear($id, 'handoff');
            rb_event_add($id, 'handoff_cancelled', $user, 'driver', '', false, $now);
        });
        return rb_ride_response($id, $user, 'involved');
    });

    rb_route('GET', '/rides/handoffs', function () {
        $user = rb_auth();
        rb_require_driver($user);
        rb_browse_user_limit('handoffs', $user);
        $uid = (int)$user['id'];
        $q = static fn() => rb_all("SELECT * FROM rides WHERE status='in_progress' AND handoff_open=1 AND demo_pair=? AND rider_id!=? AND driver_id!=?
                                    ORDER BY handoff_offered_at DESC, id DESC LIMIT 100", [(string)$user['demo_pair'], $uid, $uid]);
        $ids = array_column($q(), 'id');
        rb_demo_tick_many(array_slice($ids, 0, 10));
        rb_expire_many(array_slice($ids, 0, 10));
        $out = [];
        foreach ($q() as $r) {
            if (rb_driver_can_take($user, $r, 'browse') !== null) continue;
            $out[] = rb_ride_json($r, $user, 'browse');
            if (count($out) >= 50) break;
        }
        return $out;
    });

    /* ---- delivery: PIN (or photo for door drop-offs) and proof ---- */
    rb_route('POST', '/rides/{id}/deliver', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body(716800);
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        $written = null;
        try {
            $res = rb_tx(function () use ($user, $id, $uid, $b, &$written) {
                $r = rb_ride_load($id, false);
                if (!$r) rb_fail(404, 'Ride not found');
                rb_dl_assert_custodian($r, $user);
                $note = rb_v_str($b, 'note', 0, 200, false);
                $photo = rb_has($b, 'photo') ? rb_dl_photo($b['photo']) : null;
                if ($r['kind'] !== 'delivery') rb_fail(409, 'Only deliveries are completed with a delivery PIN');
                if (rb_dl_finished($r)) rb_fail(409, 'Ride already finished');
                if ($r['status'] !== 'in_progress') rb_fail(409, 'The delivery is not in progress yet');
                $door = $r['leave_with'] === 'door';
                if ($door && $photo === null) rb_fail(422, 'A proof photo is required when leaving at the door', 'photo');
                $pin = $door ? null : rb_dl_pin($b);
                if ($photo !== null) rb_dl_proof_quota_assert($uid, strlen($photo['bytes']));
                if (!$door) {
                    $err = rb_dl_pin_try($id, 'deliver', $uid, $r['delivery_pin'] !== null ? (string)$r['delivery_pin'] : null, (string)$pin);
                    if ($err) return ['err' => $err];
                }
                rb_ride_finish($r, $user, 'driver', rb_now(), 'delivered', $note, !$door);
                if ($photo !== null) {
                    $name = rb_dl_proof_write($id, $photo['bytes'], $photo['ext']);
                    $written = $name;
                    rb_exec('UPDATE rides SET proof_file=?, proof_bytes=? WHERE id=?', [$name, strlen($photo['bytes']), $id]);
                }
                rb_pin_guard_reset($id, 'deliver', $uid);
                return [];
            });
        } catch (Throwable $e) {
            if ($written !== null) rb_proof_delete($written);
            throw $e;
        }
        if (isset($res['err'])) throw $res['err'];
        return rb_ride_response($id, $user, 'involved');
    });

    /* ---- exception: the custodian logs a problem ---- */
    rb_route('POST', '/rides/{id}/exception', function (array $p) {
        $user = rb_auth();
        rb_require_driver($user);
        $b = rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $uid, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            rb_dl_assert_custodian($r, $user);
            $reason = rb_v_str($b, 'reason', 1, 200);
            if (rb_strlen($reason) < 3) rb_fail(422, 'Reason must be at least 3 characters', 'reason');
            if (!in_array($r['status'], ['accepted', 'arriving', 'in_progress'], true)) rb_fail(409, 'Problems can only be logged on a job in progress');
            if ((int)rb_val("SELECT COUNT(*) FROM custody_events WHERE ride_id=? AND type='exception'", [$id]) >= RB_MAX_EXCEPTIONS) rb_fail(409, 'Exception limit reached');
            $now = rb_now();
            $n = rb_exec("UPDATE rides SET flag=?, activity_at=?, updated_at=? WHERE id=? AND status IN ('accepted','arriving','in_progress') AND driver_id=?", [$reason, $now, $now, $id, $uid]);
            if ($n !== 1) rb_state_conflict($id, 'exception');
            rb_event_add($id, 'exception', $user, 'driver', $reason, false, $now);
        });
        return rb_ride_response($id, $user, 'involved');
    });

    /* ---- the sender issues new PINs ---- */
    rb_route('POST', '/rides/{id}/pins/rotate', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        $uid = (int)$user['id'];
        rb_ride_tick($id);
        rb_tx(function () use ($user, $id, $uid, $b) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            if ((int)$r['rider_id'] !== $uid) {
                if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $uid]) === null) rb_fail(404, 'Ride not found');
                rb_fail(403, 'Only the rider can do that');
            }
            $which = (string)rb_v_enum($b, 'which', ['pickup', 'delivery', 'both'], 'both');
            if ($r['kind'] !== 'delivery') rb_fail(409, 'Only deliveries use PINs');
            if (!in_array($r['status'], ['requested', 'accepted', 'arriving', 'in_progress'], true)) rb_fail(409, 'Ride already finished');
            $pickupOk = $r['status'] !== 'in_progress';          // once the pickup is verified its PIN is spent
            $deliveryOk = $r['leave_with'] !== 'door';           // a door drop-off has no delivery PIN
            if ($which === 'pickup' && !$pickupOk) rb_fail(409, 'The pickup was already verified');
            if ($which === 'delivery' && !$deliveryOk) rb_fail(409, 'This delivery uses a proof photo instead of a delivery PIN');
            $doPickup = $pickupOk && $which !== 'delivery';
            $doDelivery = $deliveryOk && $which !== 'pickup';
            if (!$doPickup && !$doDelivery) rb_fail(409, 'There is no PIN to rotate');
            if ((int)rb_val("SELECT COUNT(*) FROM custody_events WHERE ride_id=? AND type='pins_rotated'", [$id]) >= RB_MAX_ROTATIONS) rb_fail(409, 'PIN rotation limit reached');
            $taken = rb_dl_open_pins($r);
            $now = rb_now();
            $set = ['updated_at=?'];
            $args = [$now];
            if ($doPickup) {
                $set[] = 'pickup_pin=?';
                $args[] = rb_dl_fresh_pin($taken);
            }
            if ($doDelivery) {
                $set[] = 'delivery_pin=?';
                $args[] = rb_dl_fresh_pin($taken);
            }
            $args[] = $id;
            $n = rb_exec('UPDATE rides SET ' . implode(', ', $set) . " WHERE id=? AND status IN ('requested','accepted','arriving','in_progress')", $args);
            if ($n !== 1) rb_state_conflict($id, 'pins');
            if ($doPickup) rb_pin_guard_clear($id, 'pickup');
            if ($doDelivery) rb_pin_guard_clear($id, 'deliver');
            rb_event_add($id, 'pins_rotated', $user, 'rider', $doPickup && $doDelivery ? 'pickup and delivery' : ($doPickup ? 'pickup' : 'delivery'), false, $now);
        });
        return rb_ride_response($id, $user, 'owner');
    });

    /* ---- chain of custody and proof ---- */
    rb_route('GET', '/rides/{id}/custody', function (array $p) {
        $user = rb_auth();
        [$r, $view] = rb_ride_for($p['id'], $user);
        if ($view !== 'owner' && $view !== 'involved') rb_fail(404, 'Ride not found');
        $j = rb_ride_json($r, $user, $view);
        return [
            'ride_id' => (int)$r['id'],
            'kind' => (string)$r['kind'],
            'status' => (string)$r['status'],
            'custodian_id' => $j['custodian_id'],
            'custodian_name' => $j['driver']['name'] ?? null,
            'legs' => $j['legs'],
            'events' => $j['custody_events'],
        ];
    });

    rb_route('GET', '/rides/{id}/proof', function (array $p) {
        $user = rb_auth();
        [$r, $view] = rb_ride_for($p['id'], $user);
        if ($view !== 'owner' && $view !== 'involved') rb_fail(404, 'Ride not found');
        $name = (string)($r['proof_file'] ?? '');
        $id = (int)$r['id'];
        // the recorded name is checked against the exact pattern, so a corrupted row can never become a path
        if ($name === '' || !preg_match('/^(\d+)-[0-9a-f]{16}\.(jpg|png)$/D', $name, $m) || (int)$m[1] !== $id) rb_fail(404, 'Proof not found');
        $path = rb_data_dir() . '/proof/' . $name;
        $bytes = is_file($path) ? @file_get_contents($path) : false;
        if ($bytes === false || $bytes === '') rb_fail(404, 'Proof not found');
        rb_send_raw(200, $m[2] === 'png' ? 'image/png' : 'image/jpeg', $bytes, ['Cache-Control' => 'private, no-store']);
    });

    /* ---- public tracking link ---- */
    rb_route('GET', '/track/{token}', function (array $p) {
        $row = rb_one('SELECT id FROM rides WHERE share_token=?', [$p['token']]);
        if (!$row) rb_fail(404, 'Tracking link not found');
        $r = rb_ride_load((int)$row['id'], true);
        if (!$r || $r['share_token'] !== $p['token']) rb_fail(404, 'Tracking link not found');
        $fin = rb_ride_finished_at($r);
        if ($fin !== null && rb_now() - $fin > RB_TRACK_TTL) rb_fail(404, 'Tracking link not found');
        return rb_dl_track_json($r);
    });
    // malformed tokens answer like unknown ones (registered after the exact route, so it only catches the rest)
    rb_route('GET', '/track/[^/]+', function () {
        rb_fail(404, 'Tracking link not found');
    });
}
