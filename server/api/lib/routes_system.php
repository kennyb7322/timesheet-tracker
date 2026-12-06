<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

function rb_register_routes_system(): void
{
    rb_route('GET', '/health', function () {
        $demo = rb_demo_on();
        try {
            rb_db();
        } catch (RbDbUnavailable $e) {
            rb_send(503, ['ok' => false, 'status' => 'error', 'service' => 'rideshareb', 'version' => RB_VERSION, 'db' => false, 'demo' => $demo]);
        }
        return ['ok' => true, 'status' => 'ok', 'service' => 'rideshareb', 'version' => RB_VERSION, 'db' => true, 'demo' => $demo];
    });

    rb_route('POST', '/demo/login', function () {
        if (!rb_demo_on()) rb_fail(404, 'Not found');
        rb_rate_limit('demo', 20, 3600);
        $b = rb_body();
        $as = rb_v_enum($b, 'as', ['rider', 'driver']);
        if ($as === null) rb_fail(400, 'Invalid as', 'as');
        $pair = null;
        if (rb_has($b, 'pair')) {
            if (!is_string($b['pair']) || !rb_demo_valid_pair($b['pair'])) rb_fail(400, 'Invalid pair', 'pair');
            $pair = $b['pair'];
        }
        return rb_demo_login($as, $pair);
    });
}
