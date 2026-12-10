<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

const RB_LOGIN_FAMILIAR_DAYS = 14;

function rb_auth_response(array $user, int $status = 200): never
{
    rb_send($status, ['token' => rb_token_for($user), 'user' => rb_user_json($user), 'expires_in' => rb_token_ttl_for($user)]);
}

/**
 * A password hash or verify is about to run. Spend the per-client budget first (30 a minute, strictly below the shared cap), then the
 * shared one (120 a minute: protects the CPU of a shared host from a distributed flood). Called only when the work really happens, after every
 * cheap check, so a client that is refused earlier (validation, per-user or per-email limits) never feeds the shared counter and one
 * address can never fill it on its own.
 */
function rb_hash_budget(): void
{
    rb_rate_limit('hash_ip', 30, 60);
    rb_rate_limit('auth_global', 120, 60, 'global');
}

/** Wrong-password bookkeeping shared by DELETE /auth/me and PUT /auth/password (API 1.4). Peeks only; the hash budget is spent just before the verify. */
function rb_pwcheck_assert(array $user): void
{
    rb_rate_peek('pwcheck', 5, 900, rb_user_key($user), 'Too many password attempts. Try again later.');
}

function rb_pwcheck_fail(array $user): never
{
    rb_rate_hit('pwcheck', 5, 900, rb_user_key($user));
    rb_rate_hit('login', 10, 600);
    rb_fail(403, 'Incorrect password');
}

/** Release a driver's upcoming accepted jobs back to the queue (role switch, account deletion). */
function rb_release_upcoming(array $driver, string $note): void
{
    $rows = rb_all("SELECT * FROM rides WHERE driver_id=? AND status='accepted' AND scheduled_at IS NOT NULL AND scheduled_at - ? > 3600", [(int)$driver['id'], rb_now()]);
    foreach ($rows as $r) rb_ride_requeue($r, $driver, $note);
}

function rb_account_delete(array $user, bool $cancelActive): void
{
    $uid = (int)$user['id'];
    $files = [];
    for ($attempt = 0; $attempt < 3; $attempt++) {
        try {
            $files = rb_tx(function () use ($uid, $cancelActive) {
                $u = rb_user_row($uid);
                if (!$u || $u['deleted_at'] !== null) rb_fail(401, 'Invalid or expired token');
                $now = rb_now();
                $riderOpen = rb_all("SELECT * FROM rides WHERE rider_id=? AND status IN ('requested','accepted','arriving','in_progress')", [$uid]);
                $liveJobs = rb_all("SELECT * FROM rides WHERE driver_id=? AND (status IN ('arriving','in_progress') OR (status='accepted' AND NOT " . rb_upcoming_sql() . '))', [$uid, $now]);
                if (!$cancelActive && ($riderOpen || $liveJobs)) rb_fail(409, 'Finish or cancel your active rides first');
                if ($cancelActive) {
                    foreach ($riderOpen as $r) rb_ride_cancel_terminal($r, null, 'system', 'Account deleted');
                    foreach ($liveJobs as $r) {
                        $r = rb_one('SELECT * FROM rides WHERE id=?', [$r['id']]);
                        if (!$r || in_array($r['status'], ['completed', 'cancelled'], true)) continue;
                        if ($r['status'] === 'in_progress') rb_ride_cancel_terminal($r, null, 'system', 'Account deleted');
                        else rb_ride_requeue($r, $u, 'Account deleted');
                    }
                }
                rb_release_upcoming($u, 'Account deleted');
                return rb_account_anonymise($u);
            });
            break;
        } catch (PDOException $e) {
            if ((string)$e->getCode() !== '23000' || $attempt === 2) throw $e;
        }
    }
    foreach ($files as $f) rb_proof_delete((string)$f);
}

/** SPEC 7.3. Returns proof files to delete after commit. Runs inside rb_tx. */
function rb_account_anonymise(array $u): array
{
    $uid = (int)$u['id'];
    $now = rb_now();
    $files = [];
    rb_exec("UPDATE users SET name='Deleted user', email=?, phone='', password_hash='!', is_online=0, current_lat=NULL, current_lng=NULL, position_at=NULL,
             avatar_color='#5E6E80', role='rider', tokens_valid_after=?, deleted_at=? WHERE id=?",
        ['deleted-' . $uid . '-' . rb_hex(4) . '@deleted.invalid', $now, $now, $uid]);
    rb_exec('DELETE FROM vehicles WHERE driver_id=?', [$uid]);
    rb_exec('DELETE FROM fuel_logs WHERE driver_id=?', [$uid]);
    rb_exec('DELETE FROM pin_attempts WHERE user_id=?', [$uid]);

    // rides the user owned as rider
    foreach (rb_all('SELECT * FROM rides WHERE rider_id=?', [$uid]) as $r) {
        $rid = (int)$r['id'];
        $stops = [];
        foreach (rb_ride_stops($r) as $s) {
            $stops[] = ['address' => rb_area((string)($s['address'] ?? '')), 'lat' => round((float)($s['lat'] ?? 0), 2), 'lng' => round((float)($s['lng'] ?? 0), 2)];
        }
        if ($r['proof_file']) $files[] = (string)$r['proof_file'];
        rb_exec("UPDATE rides SET notes='', recipient_name='', recipient_phone='', handoff_instructions='', handoff_note='', share_contact_name='', share_contact_phone='',
                 flag=NULL, item_desc='Item', preferences_json='[]', pickup_address=?, dropoff_address=?, handoff_meet_address=?, stops_json=?,
                 pickup_lat=?, pickup_lng=?, dropoff_lat=?, dropoff_lng=?, pickup_pin=NULL, delivery_pin=NULL, handoff_pin=NULL, share_token=?,
                 proof_file=NULL, proof_bytes=0, demo_driver_id=NULL, demo_dispatch_at=NULL, demo_go=NULL, demo_t0=NULL, updated_at=? WHERE id=?",
            [rb_area((string)$r['pickup_address']), $r['dropoff_address'] === '' ? '' : rb_area((string)$r['dropoff_address']),
             $r['handoff_meet_address'] === '' ? '' : rb_area((string)$r['handoff_meet_address']), json_encode($stops),
             round((float)$r['pickup_lat'], 2), round((float)$r['pickup_lng'], 2), round((float)$r['dropoff_lat'], 2), round((float)$r['dropoff_lng'], 2),
             rb_hex(8), $now, $rid]);
        foreach (rb_ride_legs($rid) as $l) {
            rb_exec('UPDATE ride_legs SET from_address=?, to_address=? WHERE id=?', [rb_area((string)$l['from_address']), rb_area((string)$l['to_address']), $l['id']]);
        }
        rb_exec("UPDATE custody_events SET note='' WHERE ride_id=?", [$rid]);
    }
    // rides the user drove
    foreach (rb_all('SELECT r.id, r.flag, l.id AS lid, l.vehicle_json FROM ride_legs l JOIN rides r ON r.id=l.ride_id WHERE l.driver_id=?', [$uid]) as $r) {
        $v = json_decode((string)$r['vehicle_json'], true);
        if (is_array($v)) {
            $v['plate'] = '';
            rb_exec('UPDATE ride_legs SET vehicle_json=? WHERE id=?', [json_encode($v), $r['lid']]);
        }
        if (rb_val("SELECT 1 FROM custody_events WHERE ride_id=? AND type='exception' AND actor_id=? LIMIT 1", [$r['id'], $uid]) !== null && $r['flag'] !== null) {
            rb_exec("UPDATE rides SET flag='Problem reported' WHERE id=?", [$r['id']]);
        }
    }
    rb_exec("UPDATE custody_events SET note='' WHERE actor_id=?", [$uid]);
    rb_exec("UPDATE custody_events SET actor_name='Deleted user' WHERE actor_id=?", [$uid]);
    rb_exec("UPDATE ratings SET comment='' WHERE rater_id=?", [$uid]);
    rb_exec("UPDATE payments SET reference='' WHERE user_id=?", [$uid]);
    rb_hook_run('account.delete', $u);
    return $files;
}

function rb_register_routes_auth(): void
{
    rb_route('POST', '/auth/signup', function () {
        rb_rate_limit('signup', 5, 3600);
        $b = rb_body();
        $name = rb_v_str($b, 'name', 1, 60);
        $email = rb_v_email($b['email'] ?? null);
        $phone = rb_v_phone($b, 'phone');
        $pw = rb_v_password($b['password'] ?? null);
        $role = rb_v_enum($b, 'role', ['rider', 'driver', 'both'], 'rider');
        if (rb_val('SELECT 1 FROM users WHERE email=?', [$email]) !== null) rb_fail(409, 'An account with that email already exists');
        rb_hash_budget();
        $hash = rb_hash_password($pw);
        $uid = rb_conflict(fn() => rb_tx(function () use ($name, $email, $phone, $hash, $role) {
            rb_exec('INSERT INTO users(name,email,phone,password_hash,role,avatar_color,created_at) VALUES(?,?,?,?,?,?,?)',
                [$name, $email, $phone, $hash, $role, rb_avatar_for((int)rb_val('SELECT COUNT(*) FROM users')), rb_now()]);
            return rb_last_id();
        }), 'An account with that email already exists');
        rb_auth_response(rb_user_row((int)$uid), 201);
    });

    rb_route('POST', '/auth/login', function () {
        rb_rate_limit('login', 10, 600);
        $b = rb_body();
        if (!is_string($b['email'] ?? null) || !is_string($b['password'] ?? null)) rb_fail(422, 'Email and password are required');
        $email = rb_lower(trim($b['email']));
        $pw = $b['password'];
        // The hard lock is per (email, client address): someone who knows an address can lock out only their own source, never the owner.
        // A much higher email-only cap slows guessing spread over many addresses; it never applies to a client address that has logged in
        // to this account before (a familiar source is never refused because of failures from elsewhere).
        $ek = rb_key16('e' . $email . '|' . rb_ip_hash());
        $ea = rb_key16('e' . $email);
        rb_rate_peek('login_email', 10, 900, $ek);
        $familiar = rb_ledger_stats('login_ok', $ek, RB_LOGIN_FAMILIAR_DAYS * 86400)[0] > 0;
        if (!$familiar) rb_rate_peek('login_email_all', 60, 3600, $ea);
        rb_hash_budget();
        $u = strlen($pw) <= 1024 ? rb_one('SELECT * FROM users WHERE email=?', [$email]) : null;
        $ok = false;
        if ($u && $u['deleted_at'] === null && (int)$u['is_demo'] === 0) {
            $ok = rb_verify_password($pw, (string)$u['password_hash']);
        } else {
            rb_verify_password($pw, null);
        }
        if (!$ok) {
            rb_rate_hit('login_email', 10, 900, $ek);
            rb_rate_hit('login_email_all', 60, 3600, $ea);
            rb_fail(401, 'Incorrect email or password');
        }
        if (rb_ledger_stats('login_ok', $ek, 6 * 3600)[0] === 0) rb_ledger_add('login_ok', $ek);
        rb_auth_response($u);
    });

    rb_route('POST', '/auth/logout-all', function () {
        $u = rb_auth();
        if ((int)$u['is_demo'] === 1) rb_fail(403, 'Demo accounts cannot do that');
        rb_exec('UPDATE users SET tokens_valid_after=? WHERE id=?', [rb_now(), $u['id']]);
        return ['ok' => true];
    });

    rb_route('PUT', '/auth/password', function () {
        $u = rb_auth();
        if ((int)$u['is_demo'] === 1) rb_fail(403, 'Demo accounts cannot do that');
        $b = rb_body();
        rb_pwcheck_assert($u);
        if (!is_string($b['current_password'] ?? null)) rb_fail(422, 'Current password is required', 'current_password');
        $new = rb_v_password($b['new_password'] ?? null, 'new_password');
        rb_hash_budget();
        if (!rb_verify_password($b['current_password'], (string)$u['password_hash'])) rb_pwcheck_fail($u);
        if ($new === $b['current_password']) rb_fail(422, 'New password must be different', 'new_password');
        rb_exec('UPDATE users SET password_hash=?, tokens_valid_after=? WHERE id=?', [rb_hash_password($new), rb_now(), $u['id']]);
        rb_auth_response(rb_user_row((int)$u['id']));
    });

    rb_route('GET', '/auth/me', function () {
        return rb_user_json(rb_auth());
    });

    rb_route('PUT', '/auth/me', function () {
        $u = rb_auth();
        $b = rb_body();
        $demo = (int)$u['is_demo'] === 1;
        foreach (['name', 'phone', 'role'] as $k) {
            if ($demo && array_key_exists($k, $b)) rb_fail(403, 'Demo accounts cannot change that');
        }
        $set = [];
        $args = [];
        if (rb_has($b, 'name')) { $set[] = 'name=?'; $args[] = rb_v_str($b, 'name', 1, 60); }
        if (rb_has($b, 'phone')) { $set[] = 'phone=?'; $args[] = rb_v_phone($b, 'phone'); }
        if (rb_has($b, 'default_payment_method')) {
            $set[] = 'default_payment_method=?';
            $args[] = rb_v_enum($b, 'default_payment_method', RB_PAY_METHODS);
        }
        if (rb_has($b, 'hourly_rate')) { $set[] = 'hourly_rate=?'; $args[] = round((float)rb_v_num($b, 'hourly_rate', 30.0, 100.0), 2); }
        $role = rb_has($b, 'role') ? rb_v_enum($b, 'role', ['rider', 'driver', 'both']) : null;
        $uid = (int)$u['id'];
        rb_tx(function () use ($uid, $set, $args, $role) {
            $cur = rb_user_row($uid);
            if ($role !== null) {
                $set[] = 'role=?';
                $args[] = $role;
                if ($role === 'rider' && $cur['role'] !== 'rider') {
                    if (rb_driver_live_jobs($uid) > 0) rb_fail(409, 'Finish your current job first');
                    rb_release_upcoming($cur, 'Driver switched to rider');
                    $set[] = 'is_online=0';
                    $set[] = 'current_lat=NULL';
                    $set[] = 'current_lng=NULL';
                    $set[] = 'position_at=NULL';
                }
            }
            if ($set) {
                $args[] = $uid;
                rb_exec('UPDATE users SET ' . implode(', ', $set) . ' WHERE id=?', $args);
            }
        });
        return rb_user_json(rb_user_row($uid));
    });

    rb_route('DELETE', '/auth/me', function () {
        $u = rb_auth();
        $b = rb_body();
        if ((int)$u['is_demo'] === 1) rb_fail(403, 'Demo accounts cannot be deleted');
        rb_pwcheck_assert($u);
        if (!is_string($b['password'] ?? null)) rb_fail(422, 'Password is required', 'password');
        $cancel = rb_v_bool($b, 'cancel_active', false, false);
        rb_hash_budget();
        if (!rb_verify_password($b['password'], (string)$u['password_hash'])) rb_pwcheck_fail($u);
        // stale rides resolve on their own (SPEC 4.5), so erasure never depends on another party
        $open = array_column(rb_all("SELECT id FROM rides WHERE (rider_id=? OR driver_id=?) AND status IN ('requested','accepted','arriving','in_progress') LIMIT 60", [$u['id'], $u['id']]), 'id');
        rb_demo_tick_many($open);
        rb_expire_many($open, 60);
        rb_account_delete($u, (bool)$cancel);
        return ['ok' => true];
    });
}
