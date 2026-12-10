<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Demo mode (SPEC 6): simulated drivers, throwaway accounts in partitions, positions, purge. */

const RB_DEMO_SEED_VERSION = '1';
// Live throwaway accounts are capped (config demo_max_live, default 300); at the cap the oldest idle partitions make room, never a refusal.
const RB_DEMO_MAX_PAIRS_PER_IP = 6; // live partitions one client address may hold; its oldest one makes room for a new one
const RB_DEMO_COLORS = ['#5B8DEF', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6'];

function rb_demo_sim_defs(): array
{
    return [
        1 => ['Marcus Lee', 'marcus@demo.invalid', 'standard', ['Toyota', 'Camry', 2022, 'Silver', 'DEMO-101', 4], 37.7790, -122.4170, 42.0, 98, 20],
        2 => ['Priya Nair', 'priya@demo.invalid', 'xl', ['Honda', 'CR-V', 2023, 'Black', 'DEMO-102', 6], 37.7720, -122.4240, 48.0, 99, 20],
        3 => ['Diego Ramos', 'diego@demo.invalid', 'lux', ['Tesla', 'Model S', 2024, 'White', 'DEMO-103', 4], 37.7810, -122.4110, 65.0, 96, 20],
        4 => ['Tom Becker', 'tom@demo.invalid', 'cargo', ['Ford', 'Transit cargo van', 2022, 'White', 'DEMO-104', 2], 37.7755, -122.4280, 50.0, 94, 20],
        5 => ['Aisha Khan', 'aisha@demo.invalid', 'standard', ['Hyundai', 'Sonata', 2021, 'Blue', 'DEMO-105', 4], 37.7685, -122.4150, 44.0, 122, 25],
    ];
}

/** Idempotent, race-safe seeding of the simulated accounts (found by demo_slot, never by e-mail). */
function rb_demo_seed(): void
{
    static $done = false;
    if ($done || !rb_demo_on()) return;
    $have = (int)rb_val('SELECT COUNT(*) FROM users WHERE demo_slot IS NOT NULL');
    if ($have >= 6 && rb_val("SELECT v FROM meta WHERE k='demo_seed_version'") === RB_DEMO_SEED_VERSION) {
        $done = true;
        return;
    }
    rb_tx(function () {
        $now = rb_now();
        $colors = RB_DEMO_COLORS;
        foreach (rb_demo_sim_defs() as $slot => $d) {
            if (rb_val('SELECT id FROM users WHERE demo_slot=?', [$slot]) !== null) continue;
            [$name, $email, $tier, $veh, $lat, $lng, $rate, $sum, $cnt] = $d;
            rb_exec('INSERT OR IGNORE INTO users(name,email,phone,password_hash,role,default_payment_method,rating,rating_sum,rating_count,avatar_color,
                       is_online,current_lat,current_lng,position_at,hourly_rate,is_demo,demo_slot,demo_pair,created_at)
                     VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,NULL,?,1,?,?,?)',
                [$name, $email, '', '!', 'driver', 'cash', round($sum / $cnt, 2), $sum, $cnt, $colors[$slot - 1], $lat, $lng, $rate, $slot, '', $now]);
            $uid = rb_val('SELECT id FROM users WHERE demo_slot=?', [$slot]);
            if ($uid === null) continue;
            rb_exec('INSERT INTO vehicles(driver_id,make,model,year,color,plate,seats,tier,is_default,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)',
                [$uid, $veh[0], $veh[1], $veh[2], $veh[3], $veh[4], $veh[5], $tier, $now]);
        }
        if (rb_val('SELECT id FROM users WHERE demo_slot=0') === null) {
            rb_exec('INSERT OR IGNORE INTO users(name,email,phone,password_hash,role,default_payment_method,rating,rating_sum,rating_count,avatar_color,is_online,hourly_rate,is_demo,demo_slot,demo_pair,created_at)
                     VALUES(?,?,?,?,?,?,?,?,?,?,0,45.0,1,0,?,?)',
                ['Demo Sender', 'sender@demo.invalid', '', '!', 'rider', 'cash', 5.0, 0, 0, '#06B6D4', '', $now]);
        }
        rb_exec("INSERT INTO meta(k,v) VALUES('demo_seed_version',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", [RB_DEMO_SEED_VERSION]);
    });
    $done = true;
}

function rb_sim_driver(int $slot): ?array
{
    return rb_one('SELECT * FROM users WHERE demo_slot=?', [$slot]);
}

/** Position of a simulated driver orbiting an anchor point (SPEC 6.3). @return array{0:float,1:float} */
function rb_demo_position(array $driver, int $now, float $anchorLat, float $anchorLng): array
{
    $slot = (int)$driver['demo_slot'];
    $def = rb_demo_sim_defs()[$slot] ?? null;
    $bl = $def ? $def[4] : 37.7749;
    $bg = $def ? $def[5] : -122.4194;
    $lat = $anchorLat + ($bl - 37.7749) + 0.004 * sin(2 * M_PI * ($now / 120 + $slot / 5));
    $lng = $anchorLng + ($bg + 122.4194) + 0.004 * cos(2 * M_PI * ($now / 150 + $slot / 5));
    return [round($lat, 5), round($lng, 5)];
}

function rb_demo_valid_pair(string $p): bool
{
    return (bool)preg_match('/^[0-9a-f]{16}$/D', $p);
}

/** Live throwaway accounts (the simulated drivers and the demo sender have no expiry and are not counted). */
function rb_demo_live_count(): int
{
    return (int)rb_val('SELECT COUNT(*) FROM users WHERE is_demo=1 AND demo_slot IS NULL AND deleted_at IS NULL AND expires_at > ?', [rb_now()]);
}

/**
 * Delete the oldest live partitions to make room. Partitions with a trip in progress go last. $ip limits the choice to one client
 * address; $keep is the partition being minted into (never evicted). @return int partitions deleted
 */
function rb_demo_evict(int $count, ?string $ip = null, string $keep = ''): int
{
    $args = [rb_now(), $keep];
    $ipSql = '';
    if ($ip !== null) {
        $ipSql = ' AND u.demo_ip=?';
        $args[] = $ip;
    }
    $rows = rb_all("SELECT u.demo_pair AS p, MAX(u.created_at) AS newest,
                    (SELECT COUNT(*) FROM rides r WHERE r.demo_pair=u.demo_pair AND r.status IN ('requested','accepted','arriving','in_progress')) AS busy
                    FROM users u WHERE u.is_demo=1 AND u.demo_slot IS NULL AND u.demo_pair!='' AND u.deleted_at IS NULL AND u.expires_at > ? AND u.demo_pair!=?$ipSql
                    GROUP BY u.demo_pair ORDER BY (busy > 0), newest ASC, MIN(u.id) ASC LIMIT " . max(1, $count), $args);
    foreach ($rows as $r) rb_demo_delete_pair((string)$r['p']);
    return count($rows);
}

/** Mint a throwaway account in a partition (SPEC 6.2). A full pool never refuses a visitor: the oldest idle partitions are deleted instead. */
function rb_demo_login(string $as, ?string $pair): array
{
    if (!rb_demo_on()) rb_fail(404, 'Not found');
    $now = rb_now();
    $ip = rb_ip_hash();
    $mine = (int)rb_val("SELECT COUNT(DISTINCT demo_pair) FROM users WHERE is_demo=1 AND demo_slot IS NULL AND deleted_at IS NULL AND expires_at > ? AND demo_ip=? AND demo_pair!=?",
        [$now, $ip, (string)$pair]);
    $cap = rb_rate_scaled(RB_DEMO_MAX_PAIRS_PER_IP);
    if ($mine >= $cap) rb_demo_evict($mine - $cap + 1, $ip, (string)$pair);
    $max = max(2, (int)rb_cfg('demo_max_live', 300));
    $live = rb_demo_live_count();
    if ($live >= $max) {
        rb_demo_evict(max(1, (int)ceil(($live - $max + 1) / 2)) + 4, null, (string)$pair);   // frees a few at a time, oldest idle first
        if (rb_demo_live_count() >= $max) rb_fail(503, 'Demo is busy. Try again later.');
    }
    try {
        rb_demo_seed();
    } catch (RbApiError $e) {
        throw $e;
    } catch (Throwable $e) {
        @error_log('[rideshareb] demo seed failed: ' . $e->getMessage());
        rb_fail(503, 'Demo is busy. Try again later.');
    }
    $pair = $pair ?? rb_hex(8);
    $uid = rb_tx(function () use ($as, $pair, $now, $ip) {
        $color = RB_DEMO_COLORS[random_int(0, 4)];
        for ($i = 0; $i < 5; $i++) {
            $email = 'demo-' . rb_hex(6) . '@demo.invalid';
            try {
                rb_exec('INSERT INTO users(name,email,phone,password_hash,role,default_payment_method,avatar_color,is_online,hourly_rate,is_demo,demo_slot,demo_pair,demo_ip,expires_at,created_at)
                         VALUES(?,?,?,?,?,?,?,0,45.0,1,NULL,?,?,?,?)',
                    [$as === 'driver' ? 'Demo Driver' : 'Demo Rider', $email, '', '!', 'both', 'cash', $color, $pair, $ip, $now + 86400, $now]);
                break;
            } catch (PDOException $e) {
                if ((string)$e->getCode() !== '23000' || $i === 4) throw $e;
            }
        }
        $uid = rb_last_id();
        rb_exec('INSERT INTO vehicles(driver_id,make,model,year,color,plate,seats,tier,is_default,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)',
            [$uid, 'Kia', 'Telluride', 2023, 'Green', 'DEMO-200', 6, 'xl', $now]);
        return $uid;
    });
    $u = rb_user_row((int)$uid);
    return [
        'token' => rb_token_for($u),
        'user' => rb_user_json($u),
        'expires_in' => RB_DEMO_TOKEN_TTL,
        'pair' => $pair,
    ];
}

/** Delete one partition with everything in it (accounts, rides, legs, payments, ratings, proof photos). */
function rb_demo_delete_pair(string $pair): void
{
    if ($pair === '') return;
    $files = [];
    rb_tx(function () use ($pair, &$files) {
        $uids = array_map('intval', array_column(rb_all('SELECT id FROM users WHERE demo_pair=? AND is_demo=1 AND demo_slot IS NULL', [$pair]), 'id'));
        $rideIds = array_map('intval', array_column(rb_all('SELECT id FROM rides WHERE demo_pair=?', [$pair]), 'id'));
        foreach (rb_all("SELECT proof_file FROM rides WHERE demo_pair=? AND proof_file IS NOT NULL", [$pair]) as $f) $files[] = $f['proof_file'];
        foreach (array_chunk($rideIds, 200) as $c) {
            $in = implode(',', array_fill(0, count($c), '?'));
            foreach (['pin_attempts', 'custody_events', 'ride_legs', 'payments', 'ratings'] as $t) rb_exec("DELETE FROM $t WHERE ride_id IN ($in)", $c);
            rb_exec("DELETE FROM rides WHERE id IN ($in)", $c);
        }
        foreach (array_chunk($uids, 200) as $c) {
            $in = implode(',', array_fill(0, count($c), '?'));
            rb_exec("DELETE FROM ratings WHERE rater_id IN ($in) OR ratee_id IN ($in)", array_merge($c, $c));
            rb_exec("DELETE FROM fuel_logs WHERE driver_id IN ($in)", $c);
            rb_exec("DELETE FROM vehicles WHERE driver_id IN ($in)", $c);
            rb_exec("DELETE FROM pin_attempts WHERE user_id IN ($in)", $c);
            rb_exec("DELETE FROM users WHERE id IN ($in)", $c);
        }
    });
    foreach ($files as $f) rb_proof_delete((string)$f);
}

/** Delete expired partitions with everything in them (housekeeping). */
function rb_demo_purge_pairs(int $max = 20): void
{
    $now = rb_now();
    $pairs = rb_all("SELECT demo_pair, MAX(expires_at) AS m FROM users WHERE is_demo=1 AND demo_slot IS NULL AND demo_pair!=''
                     GROUP BY demo_pair HAVING m <= ? LIMIT $max", [$now]);
    foreach ($pairs as $p) rb_demo_delete_pair((string)$p['demo_pair']);
}

/** Delete a stored proof file by its recorded name (never trusts a path). */
function rb_proof_delete(string $name): void
{
    if (!preg_match('/^\d+-[0-9a-f]{16}\.(jpg|png)$/D', $name)) return;
    $path = rb_data_dir() . '/proof/' . $name;
    if (is_file($path)) @unlink($path);
}
