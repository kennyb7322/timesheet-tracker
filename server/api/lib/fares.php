<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Pricing (SPEC 5). The client never sends a price; quote and create share this one validator. */

const RB_BOOKING_FEE = 2.50;
const RB_MIN_FARE = 7.00;
const RB_SERVICE_FEE_RATE = 0.15;
const RB_BASE_HOURLY = 45.00;
const RB_STOP_FEE = 1.50;
const RB_RELAY_LEG_FEE = 2.00;
const RB_ROAD_FACTOR = 1.25;
const RB_AVG_MPH = 22.0;
const RB_MIN_HOURLY_BILL = 1.0;
const RB_MIN_TRIP_SECONDS = 30;
const RB_MAX_STOPS = 8;

const RB_KINDS = ['ride', 'delivery', 'freight'];
const RB_MODES = ['dropoff', 'hourly'];
const RB_TIERS = ['standard', 'xl', 'lux', 'cargo'];
const RB_ITEM_SIZES = ['small', 'medium', 'large'];

function rb_tier_table(): array
{
    return [
        'standard' => ['base' => 2.50, 'per_mile' => 1.40, 'per_min' => 0.30, 'hourly_mult' => 1.00],
        'xl' => ['base' => 4.00, 'per_mile' => 2.10, 'per_min' => 0.45, 'hourly_mult' => 1.35],
        'lux' => ['base' => 7.00, 'per_mile' => 3.40, 'per_min' => 0.70, 'hourly_mult' => 1.80],
        'cargo' => ['base' => 5.00, 'per_mile' => 2.00, 'per_min' => 0.40, 'hourly_mult' => 1.50],
    ];
}

function rb_size_fee(string $size): float
{
    return ['small' => 0.0, 'medium' => 3.0, 'large' => 8.0][$size] ?? 0.0;
}

/** Passenger capacity per ride tier at booking. */
function rb_tier_capacity(string $tier): int
{
    return ['standard' => 3, 'xl' => 5, 'lux' => 3][$tier] ?? 0;
}

/**
 * Validate and normalise the fare inputs shared by /rides/quote and POST /rides.
 * Input keys (all optional): kind, mode, tier, distance_miles, pickup_lat/lng, dropoff_lat/lng, duration_hours,
 * stops (int count or list), item_size, relay, hourly_rate (server supplied, never a client value).
 * @return array normalised parameters (see keys below)
 */
function rb_fare_prepare(array $in): array
{
    $kind = rb_v_enum($in, 'kind', RB_KINDS, 'ride');
    $mode = rb_v_enum($in, 'mode', RB_MODES, 'dropoff');
    $tier = rb_v_enum($in, 'tier', RB_TIERS, $kind === 'freight' ? 'cargo' : 'standard');
    $itemSize = rb_v_enum($in, 'item_size', RB_ITEM_SIZES, 'small');
    if (rb_has($in, 'relay') && !is_bool($in['relay'])) rb_fail(422, 'Relay must be true or false', 'relay');
    $relay = (bool)($in['relay'] ?? false);

    if ($kind === 'delivery' && $mode === 'hourly') rb_fail(422, 'Deliveries are priced per trip, not by the hour', 'mode');
    if ($kind === 'freight' && $tier !== 'cargo') rb_fail(422, 'Freight uses the cargo van tier', 'tier');
    if ($kind === 'ride' && $tier === 'cargo') rb_fail(422, 'Cargo vans carry freight and deliveries, not passengers', 'tier');

    $stops = 0;
    if (rb_has($in, 'stops')) {
        if (is_array($in['stops'])) {
            if (!array_is_list($in['stops'])) rb_fail(422, 'Stops must be a list', 'stops');
            $stops = count($in['stops']);
        } elseif (is_int($in['stops'])) {
            $stops = $in['stops'];
        } elseif (is_float($in['stops']) && floor($in['stops']) === $in['stops']) {
            $stops = (int)$in['stops'];
        } else {
            rb_fail(422, 'Stops must be a number from 0 to 8', 'stops');
        }
    }
    if ($stops < 0 || $stops > RB_MAX_STOPS) rb_fail(422, 'You can add 0 to 8 stops', 'stops');
    if ($kind === 'delivery' && $stops > 0) rb_fail(422, 'Deliveries cannot have extra stops', 'stops');

    $hourlyRate = isset($in['hourly_rate']) ? (float)$in['hourly_rate'] : RB_BASE_HOURLY;
    $norm = [
        'kind' => $kind, 'mode' => $mode, 'tier' => $tier, 'stops' => $stops, 'item_size' => $itemSize,
        'relay' => $relay, 'hourly_rate' => $hourlyRate,
        'distance_miles' => 0.0, 'distance_source' => '', 'duration_hours' => 0.0,
        'pickup_known' => false, 'dropoff_known' => false,
    ];

    if ($mode === 'hourly') {
        $h = rb_v_num($in, 'duration_hours', 0.0, 1000.0, true);
        if ($h < 1 || $h > 24 || abs($h * 2 - round($h * 2)) > 1e-9) {
            rb_fail(422, 'Hire time must be 1 to 24 hours in half-hour steps', 'duration_hours');
        }
        $norm['duration_hours'] = (float)$h;
        return $norm;
    }

    $pk = rb_v_coords($in, 'pickup_lat', 'pickup_lng');
    $dk = rb_v_coords($in, 'dropoff_lat', 'dropoff_lng');
    $norm['pickup_known'] = $pk !== null;
    $norm['dropoff_known'] = $dk !== null && !($dk[0] == 0.0 && $dk[1] == 0.0);
    if ($norm['pickup_known'] && $norm['dropoff_known']) {
        $d = round(rb_haversine_miles($pk[0], $pk[1], $dk[0], $dk[1]) * RB_ROAD_FACTOR, 1);
        if ($d > 500) rb_fail(422, 'Trip is too long', 'dropoff_address');
        $norm['distance_miles'] = max($d, 0.0);
        $norm['distance_source'] = 'coordinates';
    } else {
        $d = rb_v_num($in, 'distance_miles', 0.5, 500.0, true);
        $norm['distance_miles'] = round($d, 1);
        $norm['distance_source'] = 'estimate';
    }
    return $norm;
}

/** Quote object (API 2.9) from normalised parameters. */
function rb_fare_compute(array $n): array
{
    $t = rb_tier_table()[$n['tier']];
    $lines = [];
    if ($n['mode'] === 'hourly') {
        $hours = max((float)$n['duration_hours'], RB_MIN_HOURLY_BILL);
        $rate = rb_money($n['hourly_rate'] * $t['hourly_mult']);
        $timeChg = rb_money($rate * $hours);
        $stopChg = rb_money($n['stops'] * RB_STOP_FEE);
        $total = rb_money($timeChg + $stopChg + RB_BOOKING_FEE);
        $lines[] = ['key' => 'hourly', 'label' => 'Hire (' . rb_num_label($hours) . ' h at $' . number_format($rate, 2, '.', '') . '/h)', 'amount' => $timeChg];
        if ($stopChg > 0) $lines[] = ['key' => 'stops', 'label' => 'Extra stops (' . $n['stops'] . ')', 'amount' => $stopChg];
        $lines[] = ['key' => 'booking_fee', 'label' => 'Booking fee', 'amount' => RB_BOOKING_FEE];
        return [
            'kind' => $n['kind'], 'mode' => 'hourly', 'tier' => $n['tier'],
            'hourly_rate' => $rate, 'hours' => $hours, 'time_charge' => $timeChg, 'stop_charge' => $stopChg,
            'size_charge' => 0.0, 'relay_charge' => 0.0, 'booking_fee' => RB_BOOKING_FEE, 'min_fare_adjustment' => 0.0,
            'total' => $total, 'lines' => $lines,
        ];
    }

    $dist = (float)$n['distance_miles'];
    $minutes = max($dist / RB_AVG_MPH * 60.0, 3.0);
    $distChg = rb_money($dist * $t['per_mile']);
    $timeChg = rb_money($minutes * $t['per_min']);
    $subtotal = $t['base'] + $distChg + $timeChg;
    $floorTot = max($subtotal + RB_BOOKING_FEE, RB_MIN_FARE);
    $minAdj = rb_money($floorTot - ($subtotal + RB_BOOKING_FEE));
    $stopChg = rb_money($n['stops'] * RB_STOP_FEE);
    $sizeChg = $n['kind'] === 'delivery' ? rb_size_fee($n['item_size']) : 0.0;
    $relayChg = ($n['kind'] === 'delivery' && $n['relay']) ? RB_RELAY_LEG_FEE : 0.0;
    $total = rb_money($floorTot + $stopChg + $sizeChg + $relayChg);
    $estMin = (int)round($minutes);

    $lines[] = ['key' => 'base', 'label' => 'Base fare', 'amount' => (float)$t['base']];
    $lines[] = ['key' => 'distance', 'label' => 'Distance (' . rb_num_label($dist) . ' mi)', 'amount' => $distChg];
    $lines[] = ['key' => 'time', 'label' => 'Time (' . $estMin . ' min)', 'amount' => $timeChg];
    if ($minAdj > 0) $lines[] = ['key' => 'min_fare_adjustment', 'label' => 'Minimum fare adjustment', 'amount' => $minAdj];
    if ($stopChg > 0) $lines[] = ['key' => 'stops', 'label' => 'Extra stops (' . $n['stops'] . ')', 'amount' => $stopChg];
    if ($sizeChg > 0) $lines[] = ['key' => 'size', 'label' => 'Item size (' . $n['item_size'] . ')', 'amount' => $sizeChg];
    if ($relayChg > 0) $lines[] = ['key' => 'relay', 'label' => 'Relay hand-off', 'amount' => $relayChg];
    $lines[] = ['key' => 'booking_fee', 'label' => 'Booking fee', 'amount' => RB_BOOKING_FEE];
    return [
        'kind' => $n['kind'], 'mode' => 'dropoff', 'tier' => $n['tier'],
        'base' => (float)$t['base'], 'distance_miles' => $dist, 'distance_source' => $n['distance_source'],
        'distance_charge' => $distChg, 'est_minutes' => $estMin, 'time_charge' => $timeChg, 'stop_charge' => $stopChg,
        'size_charge' => (float)$sizeChg, 'relay_charge' => (float)$relayChg, 'booking_fee' => RB_BOOKING_FEE,
        'min_fare_adjustment' => $minAdj, 'total' => $total, 'lines' => $lines,
    ];
}

/** Validate raw input then price it. Shared by /rides/quote and POST /rides. */
function rb_quote_fare(array $in): array
{
    return rb_fare_compute(rb_fare_prepare($in));
}

/**
 * Final fare for a completed ride (SPEC 5.4). $at = completion instant.
 * Hourly: billed by time used (1 h minimum, half-hour steps, never above the booked hours).
 * @return array{0:float,1:?array} final fare and, for hourly rides, the replacement receipt line
 */
function rb_final_fare(array $ride, int $at): array
{
    if ($ride['mode'] !== 'hourly') return [(float)$ride['fare_estimate'], null];
    $t = rb_tier_table()[$ride['tier']];
    $rate = rb_money((float)$ride['hourly_rate'] * $t['hourly_mult']);
    $booked = max((float)$ride['duration_hours'], RB_MIN_HOURLY_BILL);
    $started = $ride['started_at'] !== null ? (int)$ride['started_at'] : $at;
    $elapsed = max(0, $at - $started);
    $billed = min($booked, max(RB_MIN_HOURLY_BILL, ceil($elapsed / 1800) / 2));
    $stops = count(json_decode((string)$ride['stops_json'], true) ?: []);
    $timeChg = rb_money($rate * $billed);
    $final = rb_money($timeChg + rb_money($stops * RB_STOP_FEE) + RB_BOOKING_FEE);
    $line = [
        'key' => 'hourly_actual',
        'label' => 'Hire time (' . rb_num_label($billed) . ' h billed of ' . rb_num_label($booked) . ' h booked)',
        'amount' => $timeChg,
    ];
    return [min($final, (float)$ride['fare_estimate']), $line];
}
