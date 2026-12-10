<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

const RB_NEARBY_MAX_MI = 15.0;          // drivers farther than this from the query point are never listed
const RB_HANDLE_WINDOW = 1800;          // an opaque driver handle is valid for this window and the one before it

/** A per-viewer, per-window handle for a driver: all that /rides/nearby reveals about who a car is. Stateless (HMAC), unlinkable across windows. */
function rb_driver_handle(int $driverId, int $callerId, int $window): string
{
    return 'h' . substr(hash_hmac('sha256', $driverId . '|' . $callerId . '|' . $window, rb_secret_bin()), 0, 20);
}

/** The driver a handle was issued for to this caller, or null. */
function rb_resolve_driver_handle(array $caller, string $handle): ?int
{
    if (!preg_match('/^h[0-9a-f]{20}$/D', $handle)) return null;
    $w = intdiv(rb_now(), RB_HANDLE_WINDOW);
    foreach (rb_all("SELECT id FROM users WHERE role IN ('driver','both') AND deleted_at IS NULL AND (is_online=1 OR demo_slot IS NOT NULL) LIMIT 2000") as $row) {
        $id = (int)$row['id'];
        foreach ([$w, $w - 1] as $win) {
            if (hash_equals(rb_driver_handle($id, (int)$caller['id'], $win), $handle)) return $id;
        }
    }
    return null;
}

/**
 * Preferred driver ("find a car"): live, serves the tier, in the caller's partition, not the caller.
 * Every failure is the same generic 422 so ids cannot be probed.
 */
function rb_preferred_driver(array $caller, mixed $id, string $tier): array
{
    $fail = static fn() => rb_fail(422, 'Driver unavailable', 'preferred_driver_id');
    if (is_string($id)) $id = rb_resolve_driver_handle($caller, $id) ?? 0;     // the opaque handle from /rides/nearby
    if (!is_int($id) || $id <= 0) $fail();
    $d = rb_user_row($id);
    if (!$d || $d['deleted_at'] !== null || !rb_is_driver($d) || (int)$d['id'] === (int)$caller['id']) $fail();
    if ((int)$d['is_demo'] === 1 && !rb_demo_on()) $fail();
    if (!rb_is_sim_driver($d) && (string)$d['demo_pair'] !== (string)$caller['demo_pair']) $fail();
    if (!rb_driver_live($d)) $fail();
    $serves = false;
    foreach (rb_driver_vehicles((int)$d['id']) as $v) {
        if (rb_vehicle_serves((string)$v['tier'], $tier)) { $serves = true; break; }
    }
    if (!$serves) $fail();
    return $d;
}

/** Default tier for a kind (before validation), used to check a preferred driver against the right tier. */
function rb_default_tier(array $b): string
{
    $kind = is_string($b['kind'] ?? null) ? $b['kind'] : 'ride';
    $tier = $b['tier'] ?? null;
    if (is_string($tier) && in_array($tier, RB_TIERS, true)) return $tier;
    return $kind === 'freight' ? 'cargo' : 'standard';
}

/** Numeric query parameter with a default; 422 when present but not a number. */
function rb_query_float(string $key, float $default): float
{
    $v = rb_query($key);
    if ($v === null || $v === '') return $default;
    if (!is_numeric($v) || !is_finite((float)$v)) rb_fail(422, ucfirst($key) . ' must be a number', $key);
    return (float)$v;
}

function rb_register_routes_quote(): void
{
    rb_route('POST', '/rides/quote', function () {
        $b = rb_body();
        $in = $b;
        unset($in['hourly_rate']);                 // the client never sends a rate
        if (rb_has($b, 'preferred_driver_id')) {
            $caller = rb_auth();
            $d = rb_preferred_driver($caller, $b['preferred_driver_id'], rb_default_tier($b));
            $in['hourly_rate'] = (float)$d['hourly_rate'];
        }
        return rb_quote_fare($in);
    });

    rb_route('GET', '/rides/nearby', function () {
        $user = rb_auth();
        rb_rate_limit('browse_nearby_u', 10, 60, rb_key16('u' . $user['id']));          // a sweep of the map is slow...
        rb_rate_limit('browse_nearby_h', 120, 3600, rb_key16('u' . $user['id']));       // ...and bounded per hour
        $lat = rb_query_float('lat', 37.7749);
        $lng = rb_query_float('lng', -122.4194);
        if ($lat < -90 || $lat > 90) rb_fail(422, 'Lat must be between -90 and 90', 'lat');
        if ($lng < -180 || $lng > 180) rb_fail(422, 'Lng must be between -180 and 180', 'lng');
        $tier = rb_query('tier');
        if ($tier !== null && $tier !== '' && !in_array($tier, RB_TIERS, true)) rb_fail(400, 'Invalid tier', 'tier');
        if ($tier === '') $tier = null;
        $now = rb_now();
        $cands = rb_all("SELECT * FROM users WHERE demo_slot IS NULL AND deleted_at IS NULL AND is_online=1 AND position_at>=? AND role IN ('driver','both')
                         AND demo_pair=? AND id!=? AND current_lat IS NOT NULL AND current_lng IS NOT NULL AND (is_demo=0 OR ?=1) LIMIT 300",
            [$now - 300, (string)$user['demo_pair'], (int)$user['id'], rb_demo_on() ? 1 : 0]);
        if (rb_demo_on()) {
            rb_demo_seed();
            foreach (rb_all('SELECT * FROM users WHERE demo_slot BETWEEN 1 AND 5 ORDER BY demo_slot') as $s) $cands[] = $s;
        }
        $out = [];
        foreach ($cands as $d) {
            [$dlat, $dlng] = rb_is_sim_driver($d) ? rb_demo_position($d, $now, $lat, $lng) : [(float)$d['current_lat'], (float)$d['current_lng']];
            $veh = null;
            foreach (rb_driver_vehicles((int)$d['id']) as $v) {
                if ($tier === null || rb_vehicle_serves((string)$v['tier'], $tier)) { $veh = $v; break; }
            }
            if ($veh === null) continue;
            $vj = rb_vehicle_json($veh);
            $vj['plate'] = '';
            // Position, distance and ETA all come from the ~1 km grid cell, never from the exact point: distances to the exact point
            // from several query points would otherwise give it away again.
            $dlat = round($dlat, 2);
            $dlng = round($dlng, 2);
            $mi = round(rb_haversine_miles($lat, $lng, $dlat, $dlng), 1);
            if ($mi > RB_NEARBY_MAX_MI) continue;
            $out[] = [
                'id' => rb_driver_handle((int)$d['id'], (int)$user['id'], intdiv($now, RB_HANDLE_WINDOW)), 'name' => rb_short_name((string)$d['name']), 'rating' => round((float)$d['rating'], 2),
                'rating_count' => (int)$d['rating_count'], 'avatar_color' => (string)$d['avatar_color'],
                'lat' => $dlat, 'lng' => $dlng, 'hourly_rate' => (float)$d['hourly_rate'],
                'eta_min' => max(2, (int)round($mi / 0.4)), 'distance_mi' => $mi, 'vehicle' => $vj, 'is_demo' => (bool)$d['is_demo'],
            ];
        }
        usort($out, static fn($a, $b) => [$a['distance_mi'], $a['name']] <=> [$b['distance_mi'], $b['name']]);
        return array_slice($out, 0, 20);
    });
}
