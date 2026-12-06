<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

const RB_TOKEN_TTL = 604800;        // 7 days
const RB_DEMO_TOKEN_TTL = 86400;    // 24 hours
const RB_TOKEN_MAX_LEN = 300;
const RB_AVATAR_PALETTE = ['#5B8DEF', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6', '#06B6D4'];

/* ------------------------------------------------------------ passwords */

function rb_hash_password(string $pw): string
{
    if (defined('PASSWORD_ARGON2ID')) {
        return password_hash($pw, PASSWORD_ARGON2ID, ['memory_cost' => 19456, 'time_cost' => 2, 'threads' => 1]);
    }
    return password_hash($pw, PASSWORD_BCRYPT, ['cost' => 10]);
}

/** Verify against $hash; an unknown account verifies against a stored dummy hash so timing is similar. */
function rb_verify_password(string $pw, ?string $hash): bool
{
    if ($hash === null || $hash === '' || $hash === '!') {
        $dummy = (string)rb_val("SELECT v FROM meta WHERE k='dummy_hash'");
        if ($dummy !== '') password_verify($pw, $dummy);
        return false;
    }
    return password_verify($pw, $hash);
}

/* ------------------------------------------------------------ tokens (API 1.2) */

function rb_token_make(int $uid, ?int $exp = null): string
{
    $exp ??= rb_now() + RB_TOKEN_TTL;
    $payload = rb_b64url_encode(json_encode(['uid' => $uid, 'exp' => $exp]));
    return $payload . '.' . rb_b64url_encode(hash_hmac('sha256', $payload, rb_secret_bin(), true));
}

/** @return array{uid:int,exp:int}|null */
function rb_token_verify(string $t): ?array
{
    if (strlen($t) > RB_TOKEN_MAX_LEN || substr_count($t, '.') !== 1) return null;
    [$p, $s] = explode('.', $t, 2);
    $payloadJson = rb_b64url_decode($p);
    $sig = rb_b64url_decode($s);
    if ($payloadJson === null || $sig === null) return null;
    $expect = hash_hmac('sha256', $p, rb_secret_bin(), true);
    if (!hash_equals($expect, $sig)) return null;
    $data = json_decode($payloadJson, true);
    if (!is_array($data) || count($data) !== 2 || !array_key_exists('uid', $data) || !array_key_exists('exp', $data)) return null;
    if (!is_int($data['uid']) || !is_int($data['exp'])) return null;
    if ($data['exp'] <= rb_now()) return null;
    return ['uid' => $data['uid'], 'exp' => $data['exp']];
}

/**
 * Token for a user row. 7 days (demo throwaways 24 h). When the account has a revocation mark at or after
 * "now", exp is pushed to valid_after + 604801 so the derived issue time is strictly later (API 1.2).
 */
function rb_token_for(array $user): string
{
    if (!empty($user['is_demo'])) return rb_token_make((int)$user['id'], rb_now() + RB_DEMO_TOKEN_TTL);
    $exp = max(rb_now() + RB_TOKEN_TTL, (int)$user['tokens_valid_after'] + RB_TOKEN_TTL + 1);
    return rb_token_make((int)$user['id'], $exp);
}

function rb_token_ttl_for(array $user): int
{
    return !empty($user['is_demo']) ? RB_DEMO_TOKEN_TTL : RB_TOKEN_TTL;
}

/** First header source whose value is "Bearer <token>" (a Basic value injected by a host or WAF is skipped). */
function rb_bearer_token(): ?string
{
    $cands = [];
    if (function_exists('getallheaders')) {
        foreach ((array)getallheaders() as $k => $v) {
            if (strcasecmp((string)$k, 'Authorization') === 0) {
                $cands[] = (string)$v;
                break;
            }
        }
    }
    $cands[] = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    $cands[] = (string)($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
    $cands[] = (string)($_SERVER['HTTP_X_RB_AUTHORIZATION'] ?? '');
    foreach ($cands as $c) {
        if ($c !== '' && preg_match('/^Bearer\s+(\S+)$/Di', $c, $m)) return $m[1];
    }
    return null;
}

/** Full user row for the caller, or 401. */
function rb_auth(): array
{
    $tok = rb_bearer_token();
    if ($tok === null) rb_fail(401, 'Not authenticated');
    $payload = rb_token_verify($tok);
    if ($payload === null) rb_fail(401, 'Invalid or expired token');
    $u = rb_one('SELECT * FROM users WHERE id=?', [$payload['uid']]);
    if (!$u || $u['deleted_at'] !== null) rb_fail(401, 'Invalid or expired token');
    $iat = $payload['exp'] - RB_TOKEN_TTL;
    if ($iat <= (int)$u['tokens_valid_after']) rb_fail(401, 'Invalid or expired token');
    if ((int)$u['is_demo'] === 1) {
        if (!rb_demo_on() || $u['demo_slot'] !== null) rb_fail(401, 'Invalid or expired token');
        if ($u['expires_at'] !== null && (int)$u['expires_at'] <= rb_now()) rb_fail(401, 'Invalid or expired token');
    }
    return $u;
}

function rb_auth_optional(): ?array
{
    return rb_bearer_token() === null ? null : rb_auth();
}

function rb_is_driver(array $u): bool
{
    return $u['role'] === 'driver' || $u['role'] === 'both';
}

function rb_require_driver(array $user): void
{
    if (!rb_is_driver($user)) rb_fail(403, 'Switch your account to driver mode first');
}

/** Simulated demo drivers (slots 1-5) are always live and cross partitions. */
function rb_is_sim_driver(array $u): bool
{
    return $u['demo_slot'] !== null && (int)$u['demo_slot'] >= 1;
}

/* ------------------------------------------------------------ JSON shapes */

function rb_user_json(array $u): array
{
    return [
        'id' => (int)$u['id'],
        'name' => (string)$u['name'],
        'email' => (string)$u['email'],
        'phone' => (string)$u['phone'],
        'role' => (string)$u['role'],
        'default_payment_method' => (string)$u['default_payment_method'],
        'rating' => round((float)$u['rating'], 2),
        'rating_count' => (int)$u['rating_count'],
        'avatar_color' => (string)$u['avatar_color'],
        'is_online' => (bool)$u['is_online'],
        'hourly_rate' => (float)$u['hourly_rate'],
        'is_demo' => (bool)$u['is_demo'],
    ];
}

function rb_vehicle_json(array $v): array
{
    return [
        'id' => (int)$v['id'],
        'driver_id' => (int)$v['driver_id'],
        'make' => (string)$v['make'],
        'model' => (string)$v['model'],
        'year' => (int)$v['year'],
        'color' => (string)$v['color'],
        'plate' => (string)$v['plate'],
        'seats' => (int)$v['seats'],
        'tier' => (string)$v['tier'],
        'is_default' => (bool)$v['is_default'],
    ];
}

/** The driver's default vehicle (else lowest id), as a Vehicle object, or null. */
function rb_driver_vehicle(int $driverId): ?array
{
    $v = rb_one('SELECT * FROM vehicles WHERE driver_id=? ORDER BY is_default DESC, id ASC LIMIT 1', [$driverId]);
    return $v ? rb_vehicle_json($v) : null;
}

/** Driver presence (API 1.7): online with a heartbeat in the last 300 s; simulated drivers always. */
function rb_driver_live(array $u): bool
{
    if ($u['deleted_at'] !== null) return false;
    if (rb_is_sim_driver($u)) return rb_demo_on();
    return (int)$u['is_online'] === 1 && $u['position_at'] !== null && (int)$u['position_at'] >= rb_now() - 300;
}

/** Table in SPEC 4.6. */
function rb_vehicle_serves(string $vehicleTier, string $rideTier): bool
{
    switch ($rideTier) {
        case 'standard': return in_array($vehicleTier, ['standard', 'xl', 'lux'], true);
        case 'xl': return in_array($vehicleTier, ['xl', 'lux'], true);
        case 'lux': return $vehicleTier === 'lux';
        case 'cargo': return $vehicleTier === 'cargo';
    }
    return false;
}

/** Throwaway tokens/accounts of a user: client-side hash used as a limiter key. */
function rb_user_key(array|int $u): string
{
    return rb_key16('u' . (is_array($u) ? $u['id'] : $u));
}

function rb_avatar_for(int $n): string
{
    return RB_AVATAR_PALETTE[$n % count(RB_AVATAR_PALETTE)];
}
