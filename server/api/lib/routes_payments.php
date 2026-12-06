<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

function rb_payment_json(array $p): array
{
    return [
        'id' => (int)$p['id'], 'ride_id' => (int)$p['ride_id'], 'amount' => round((float)$p['amount'], 2),
        'method' => (string)$p['method'], 'status' => (string)$p['status'], 'reference' => (string)$p['reference'],
        'created_at' => rb_iso((int)$p['created_at']),
    ];
}

function rb_register_routes_payments(): void
{
    rb_route('GET', '/payments/methods', function () {
        rb_db();   // ensures first-run creation like every other endpoint
        return rb_pay_methods();
    });

    rb_route('GET', '/payments/history', function () {
        $u = rb_auth();
        return array_map('rb_payment_json', rb_all('SELECT * FROM payments WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT 100', [$u['id']]));
    });
}
