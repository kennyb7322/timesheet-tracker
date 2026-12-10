<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Payment flow (API 3.7, SPEC 4.3 / 5.5). Cents are computed once, stored on the Payment row and never recomputed. */

/** Cash is auto-paid at completion (also used by a method switch to cash). Inside rb_tx. */
function rb_pay_cash_settle(int $rideId, int $riderId, float $amount): void
{
    $now = rb_now();
    try {
        rb_exec("INSERT INTO payments(ride_id,user_id,amount,cents,method,status,reference,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
            [$rideId, $riderId, round($amount, 2), (int)round($amount * 100), 'cash', 'paid', 'cash', $now, $now]);
    } catch (PDOException $e) {
        if ((string)$e->getCode() !== '23000') throw $e;   // an open payment already exists: keep it
        return;
    }
    rb_exec("UPDATE rides SET payment_status='paid', payment_reference='cash', updated_at=? WHERE id=?", [$now, $rideId]);
}

function rb_pay_instructions(string $m, string $handle, float $amount, int $rideId): string
{
    $amt = '$' . number_format($amount, 2, '.', '');
    $label = rb_pay_label($m);
    $h = ltrim($handle, '$@');
    $note = 'RideshareB #' . $rideId;
    if ($m === 'zelle') return "Send $amt with Zelle to $handle and add the note \"$note\". Then tap \"I paid\".";
    $show = $m === 'cashapp' ? '$' . $h : $handle;
    return "Send $amt to $show on $label with the note \"$note\". Then tap \"I paid\".";
}

function rb_pay_response(array $ride, array $pay, array $extra = []): array
{
    $m = (string)$pay['method'];
    $amount = round((float)$pay['amount'], 2);
    $isDemo = $pay['reference'] === 'demo';
    $handle = '';
    $deeplink = '';
    $instructions = '';
    if ($isDemo) {
        $instructions = RB_DEMO_COPY;
    } elseif ($m === 'cash') {
        $instructions = 'Pay your driver in cash.';
    } elseif ($pay['status'] === 'pending' && $pay['reference'] === 'reported') {
        $instructions = 'You said you paid. Your driver confirms when it arrives; until then the trip shows as awaiting payment.';
    } elseif ($pay['status'] === 'pending' && in_array($m, ['cashapp', 'venmo', 'paypal', 'zelle'], true)) {
        $handle = rb_pay_handle($m);
        $deeplink = $handle !== '' ? rb_pay_deeplink($m, $handle, $amount, (int)$ride['id']) : '';
        $instructions = rb_pay_instructions($m, $handle, $amount, (int)$ride['id']);
    } elseif ($pay['status'] === 'pending' && $m === 'stripe') {
        $instructions = 'Complete your card payment in the secure Stripe window, then come back to the app.';
    } elseif ($pay['status'] === 'paid') {
        $instructions = 'Payment recorded.';
    }
    return array_merge([
        'ride_id' => (int)$ride['id'], 'amount' => $amount, 'method' => $m, 'label' => rb_pay_label($m),
        'payment_status' => (string)$pay['status'], 'demo' => $isDemo, 'handle' => $handle, 'deeplink' => $deeplink,
        'instructions' => $instructions, 'already_paid' => false, 'reported' => $pay['status'] === 'pending' && $pay['reference'] === 'reported',
    ], $extra);
}

/** The rider's ride for a payment call, with ticks. Drivers with a leg get 403, everyone else 404. */
function rb_ride_for_rider(int $id, array $user): array
{
    $r = rb_ride_load($id, true);
    if (!$r) rb_fail(404, 'Ride not found');
    if ((int)$r['rider_id'] !== (int)$user['id']) {
        if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
        rb_fail(403, 'Only the rider can do that');
    }
    return $r;
}

function rb_pay_assert_payable(array $r): void
{
    if ($r['status'] === 'cancelled') rb_fail(409, 'Cancelled trips are not charged in this version');
    if ($r['status'] !== 'completed') rb_fail(409, 'Payment is available after the trip is completed');
}

function rb_register_routes_payflow(): void
{
    rb_route('POST', '/rides/{id}/pay', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        $r = rb_ride_for_rider($id, $user);
        $method = rb_v_enum($b, 'method', RB_PAY_METHODS);
        rb_pay_assert_payable($r);

        $plan = rb_tx(function () use ($id, $user, $method) {
            $r = rb_ride_load($id, false);
            if (!$r) rb_fail(404, 'Ride not found');
            rb_pay_assert_payable($r);
            $now = rb_now();
            $paid = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='paid'", [$id]);
            if ($paid) return ['pay' => $paid, 'ride' => $r, 'already' => true];
            $expire = [];
            if ($method !== null && $method !== $r['payment_method']) {
                if (!rb_pay_selectable($method)) rb_fail(422, 'Payment method not available', 'method');
                foreach (rb_all("SELECT * FROM payments WHERE ride_id=? AND status='pending'", [$id]) as $old) {
                    if ($old['provider_ref'] !== '') $expire[] = (string)$old['provider_ref'];
                }
                rb_exec("UPDATE payments SET status='failed', updated_at=? WHERE ride_id=? AND status='pending'", [$now, $id]);
                rb_exec('UPDATE rides SET payment_method=?, payment_status=\'pending\', payment_reference=\'\', updated_at=? WHERE id=?', [$method, $now, $id]);
                $r['payment_method'] = $method;
            }
            $m = (string)$r['payment_method'];
            $pending = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='pending' AND method=?", [$id, $m]);
            if (!$expire && $pending && $pending['reference'] === 'reported') return ['pay' => $pending, 'ride' => $r, 'already' => false, 'expire' => []];
            if ($pending) {
                if ($m === 'stripe' && $pending['provider_ref'] === '') {
                    if ($now - (int)$pending['created_at'] < 30) rb_fail(409, 'Payment is being prepared. Please retry in a moment.');
                    rb_exec("UPDATE payments SET status='failed', updated_at=? WHERE id=?", [$now, $pending['id']]);
                    $pending = null;
                } else {
                    return ['pay' => $pending, 'ride' => $r, 'already' => false, 'expire' => $expire];
                }
            }
            if (!rb_pay_enabled($m) && !rb_demo_on()) rb_fail(409, 'This payment method is not available');
            $amount = round((float)$r['final_fare'] + (float)$r['tip'], 2);
            $cents = (int)round($amount * 100);
            $rider = (int)$r['rider_id'];
            $ins = static function (string $status, string $ref) use ($id, $rider, $amount, $cents, $m, $now) {
                rb_conflict(function () use ($id, $rider, $amount, $cents, $m, $status, $ref, $now) {
                    rb_exec('INSERT INTO payments(ride_id,user_id,amount,cents,method,status,reference,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
                        [$id, $rider, $amount, $cents, $m, $status, $ref, $now, $now]);
                }, 'Payment already started. Please retry.');
                return rb_one('SELECT * FROM payments WHERE id=?', [rb_last_id()]);
            };
            if ($m === 'cash') {
                $pay = $ins('paid', 'cash');
                rb_exec("UPDATE rides SET payment_status='paid', payment_reference='cash', updated_at=? WHERE id=?", [$now, $id]);
                return ['pay' => $pay, 'ride' => $r, 'already' => false, 'expire' => $expire];
            }
            if (rb_demo_on()) {
                $pay = $ins('paid', 'demo');
                rb_exec("UPDATE rides SET payment_status='paid', payment_reference='demo', updated_at=? WHERE id=?", [$now, $id]);
                return ['pay' => $pay, 'ride' => $r, 'already' => false, 'expire' => $expire];
            }
            $pay = $ins('pending', '');
            rb_exec("UPDATE rides SET payment_status='pending', payment_reference='', updated_at=? WHERE id=?", [$now, $id]);
            return ['pay' => $pay, 'ride' => $r, 'already' => false, 'expire' => $expire, 'stripe' => $m === 'stripe'];
        });
        foreach ($plan['expire'] ?? [] as $sid) rb_stripe_expire_session($sid);
        $pay = $plan['pay'];
        if (!empty($plan['stripe'])) {
            try {
                $s = rb_stripe_create_session($plan['ride'], (int)$pay['cents']);
            } catch (RbApiError $e) {
                rb_exec("UPDATE payments SET status='failed', updated_at=? WHERE id=? AND status='pending'", [rb_now(), $pay['id']]);
                throw $e;
            }
            rb_exec('UPDATE payments SET provider_ref=?, checkout_url=?, updated_at=? WHERE id=?', [$s['session_id'], $s['checkout_url'], rb_now(), $pay['id']]);
            $pay = rb_one('SELECT * FROM payments WHERE id=?', [$pay['id']]);
        }
        $extra = [];
        if ($plan['already']) $extra['already_paid'] = true;
        if ($pay['method'] === 'cash' && $pay['status'] === 'paid') $extra['already_paid'] = true;
        if ($pay['status'] === 'pending' && $pay['reference'] !== 'reported') {
            $extra['confirm_required'] = true;
            if ($pay['method'] === 'stripe') {
                $extra['checkout_url'] = (string)$pay['checkout_url'];
                $extra['session_id'] = (string)$pay['provider_ref'];
            }
        }
        return rb_pay_response(rb_ride_load($id, false), $pay, $extra);
    });

    rb_route('POST', '/rides/{id}/pay/confirm', function (array $p) {
        $user = rb_auth();
        $b = rb_body();
        $id = $p['id'];
        $r = rb_ride_for_rider($id, $user);
        rb_pay_assert_payable($r);
        $done = static function () use ($id) {
            $r = rb_ride_load($id, false);
            $pay = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='paid'", [$id]);
            return ['ride_id' => $id, 'amount' => round((float)$pay['amount'], 2), 'method' => (string)$pay['method'],
                'label' => rb_pay_label((string)$pay['method']), 'payment_status' => 'paid'];
        };
        if (rb_one("SELECT 1 AS x FROM payments WHERE ride_id=? AND status='paid'", [$id])) return $done();
        $pend = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [$id]);
        if (!$pend) rb_fail(409, 'Start payment first');
        if ($pend['method'] !== 'stripe') {
            // Cash App, Venmo, PayPal and Zelle money moves outside this app and cannot be verified here: the rider's "I paid" only records
            // that they say so. The trip stays awaiting payment (and out of the driver's paid earnings) until the driver confirms receipt.
            rb_tx(function () use ($id, $pend) {
                $now = rb_now();
                $n = rb_exec("UPDATE payments SET reference='reported', updated_at=? WHERE id=? AND status='pending'", [$now, $pend['id']]);
                if ($n === 1) rb_exec("UPDATE rides SET payment_reference='reported', updated_at=? WHERE id=? AND payment_status='pending'", [$now, $id]);
            });
            return ['ride_id' => $id, 'amount' => round((float)$pend['amount'], 2), 'method' => (string)$pend['method'],
                'label' => rb_pay_label((string)$pend['method']), 'payment_status' => 'pending', 'reported' => true,
                'message' => 'Thanks. Your driver confirms when the money arrives.'];
        }
        if ($pend['method'] === 'stripe') {
            $sid = $b['session_id'] ?? null;
            if (!is_string($sid) || $sid === '' || $pend['provider_ref'] === '' || !hash_equals((string)$pend['provider_ref'], $sid)) rb_fail(422, 'Invalid session', 'session_id');
            $s = rb_stripe_fetch_session($sid);
            $okPaid = ($s['payment_status'] ?? '') === 'paid' && (string)($s['client_reference_id'] ?? '') === (string)$id
                && strtolower((string)($s['currency'] ?? '')) === 'usd' && (int)($s['amount_total'] ?? -1) === (int)$pend['cents'];
            if (!$okPaid) rb_fail(409, 'Payment not completed yet');
            $ref = 'stripe';
        }
        rb_tx(function () use ($id, $pend, $ref) {
            $now = rb_now();
            $n = rb_exec("UPDATE payments SET status='paid', reference=?, updated_at=? WHERE id=? AND status='pending'", [$ref, $now, $pend['id']]);
            if ($n === 1) rb_exec("UPDATE rides SET payment_status='paid', payment_reference=?, updated_at=? WHERE id=?", [$ref, $now, $id]);
        });
        if (!rb_one("SELECT 1 AS x FROM payments WHERE ride_id=? AND status='paid'", [$id])) rb_fail(409, 'Payment not completed yet');
        return $done();
    });

    // The driver confirms the money reached them (Cash App, Venmo, PayPal, Zelle). Only a driver who drove a leg can; Stripe is verified by Stripe.
    rb_route('POST', '/rides/{id}/pay/received', function (array $p) {
        $user = rb_auth();
        $id = $p['id'];
        if (rb_val('SELECT 1 FROM ride_legs WHERE ride_id=? AND driver_id=? LIMIT 1', [$id, $user['id']]) === null) rb_fail(404, 'Ride not found');
        $r = rb_ride_load($id, true);
        if (!$r) rb_fail(404, 'Ride not found');
        rb_pay_assert_payable($r);
        $out = static fn(array $pay) => ['ride_id' => $id, 'amount' => round((float)$pay['amount'], 2), 'method' => (string)$pay['method'],
            'label' => rb_pay_label((string)$pay['method']), 'payment_status' => 'paid'];
        $paid = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='paid'", [$id]);
        $pend = $paid ? null : rb_one("SELECT * FROM payments WHERE ride_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [$id]);
        $method = $paid ? (string)$paid['method'] : ($pend ? (string)$pend['method'] : (string)$r['payment_method']);
        if ($method === 'stripe') rb_fail(409, 'Card payments are confirmed automatically');
        if ($method === 'cash') rb_fail(409, 'Cash payments are recorded automatically');
        if (!in_array($method, ['cashapp', 'venmo', 'paypal', 'zelle'], true)) rb_fail(409, 'Nothing to confirm');
        if ($paid) return $out($paid);
        rb_tx(function () use ($id, $r, $pend, $method) {
            $now = rb_now();
            if ($pend) {
                rb_exec("UPDATE payments SET status='paid', reference='driver-confirmed', updated_at=? WHERE id=? AND status='pending'", [$now, $pend['id']]);
            } else {
                $amount = round((float)$r['final_fare'] + (float)$r['tip'], 2);
                rb_conflict(function () use ($id, $r, $amount, $method, $now) {
                    rb_exec("INSERT INTO payments(ride_id,user_id,amount,cents,method,status,reference,created_at,updated_at) VALUES(?,?,?,?,?,'paid','driver-confirmed',?,?)",
                        [$id, (int)$r['rider_id'], $amount, (int)round($amount * 100), $method, $now, $now]);
                }, 'Payment already started. Please retry.');
            }
            rb_exec("UPDATE rides SET payment_status='paid', payment_reference='driver-confirmed', updated_at=? WHERE id=?", [$now, $id]);
        });
        $pay = rb_one("SELECT * FROM payments WHERE ride_id=? AND status='paid'", [$id]);
        if (!$pay) rb_fail(409, 'Payment not completed yet');
        return $out($pay);
    });
}
