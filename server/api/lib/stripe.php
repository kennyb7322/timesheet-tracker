<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Stripe Checkout (SPEC 5.6). Used only when demo is off and a secret key is configured. */

/** Validated API base: https anywhere, or http://127.0.0.1|localhost:<port> (tests only). */
function rb_stripe_base(): string
{
    $b = rtrim((string)rb_cfg('stripe_api_base', 'https://api.stripe.com'), '/');
    if (preg_match('#^https://[A-Za-z0-9.-]+(:\d+)?$#D', $b)) return $b;
    if (preg_match('#^http://(127\.0\.0\.1|localhost):\d{2,5}$#D', $b)) return $b;
    return 'https://api.stripe.com';
}

/** Canonical origin for return URLs. */
function rb_public_origin(): string
{
    $u = rtrim((string)rb_cfg('public_url', ''), '/');
    if ($u !== '' && preg_match('#^https?://[A-Za-z0-9.-]+(:\d+)?$#D', $u)) return $u;
    $host = (string)($_SERVER['HTTP_HOST'] ?? 'localhost');
    if (!preg_match('/^[A-Za-z0-9.-]+(:[0-9]+)?$/D', $host)) $host = 'localhost';
    return (rb_is_https() ? 'https' : 'http') . '://' . $host;
}

/** Pure: the Checkout Session request for a ride. @return array{url:string,headers:array,body:string} */
function rb_stripe_build_session_request(array $ride, int $cents, array $cfg): array
{
    $id = (int)$ride['id'];
    $origin = rtrim((string)($cfg['origin'] ?? rb_public_origin()), '/');
    $base = rtrim((string)($cfg['api_base'] ?? rb_stripe_base()), '/');
    $params = [
        'mode' => 'payment',
        'line_items' => [[
            'price_data' => [
                'currency' => 'usd',
                'unit_amount' => $cents,
                'product_data' => ['name' => 'RideshareB trip #' . $id],
            ],
            'quantity' => 1,
        ]],
        'client_reference_id' => (string)$id,
        'metadata' => ['ride_id' => (string)$id],
        'success_url' => $origin . '/?paid=' . $id . '&session_id={CHECKOUT_SESSION_ID}',
        'cancel_url' => $origin . '/?pay_cancelled=' . $id,
    ];
    return [
        'url' => $base . '/v1/checkout/sessions',
        'headers' => [
            'Authorization: Bearer ' . (string)($cfg['secret'] ?? rb_stripe_secret()),
            'Content-Type: application/x-www-form-urlencoded',
            'Idempotency-Key: rb-ride-' . $id . '-' . $cents,
        ],
        'body' => http_build_query($params, '', '&', PHP_QUERY_RFC3986),
    ];
}

/** @return array{0:int,1:?array} HTTP status and decoded JSON (null on transport failure). */
function rb_stripe_http(string $method, string $url, array $headers, ?string $body): array
{
    if (!function_exists('curl_init')) return [0, null];
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
    ]);
    if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if ($resp === false) return [0, null];
    $j = json_decode((string)$resp, true);
    return [$code, is_array($j) ? $j : null];
}

function rb_stripe_auth_header(): array
{
    return ['Authorization: Bearer ' . rb_stripe_secret()];
}

/** Create a Checkout Session. @return array{session_id:string,checkout_url:string} ; 502 on any failure. */
function rb_stripe_create_session(array $ride, int $cents): array
{
    $req = rb_stripe_build_session_request($ride, $cents, []);
    [$code, $j] = rb_stripe_http('POST', $req['url'], $req['headers'], $req['body']);
    if ($code < 200 || $code >= 300 || !is_array($j) || !is_string($j['id'] ?? null) || !is_string($j['url'] ?? null)) {
        @error_log('[rideshareb] stripe session create failed with status ' . $code);
        rb_fail(502, 'Card payment could not be started. Please try again.');
    }
    if (!preg_match('#^https://#', $j['url']) && !preg_match('#^http://(127\.0\.0\.1|localhost)#', $j['url'])) {
        rb_fail(502, 'Card payment could not be started. Please try again.');
    }
    return ['session_id' => $j['id'], 'checkout_url' => $j['url']];
}

/** Fetch a session by id. @return array decoded session ; 502 on transport/API failure. */
function rb_stripe_fetch_session(string $sessionId): array
{
    if (!preg_match('/^[A-Za-z0-9_]{5,200}$/D', $sessionId)) rb_fail(422, 'Invalid session', 'session_id');
    [$code, $j] = rb_stripe_http('GET', rb_stripe_base() . '/v1/checkout/sessions/' . rawurlencode($sessionId), rb_stripe_auth_header(), null);
    if ($code < 200 || $code >= 300 || !is_array($j)) {
        @error_log('[rideshareb] stripe session fetch failed with status ' . $code);
        rb_fail(502, 'Could not reach the card processor. Please try again.');
    }
    return $j;
}

/** Best-effort expire of an abandoned session (never throws). */
function rb_stripe_expire_session(string $sessionId): void
{
    try {
        if (!preg_match('/^[A-Za-z0-9_]{5,200}$/D', $sessionId)) return;
        rb_stripe_http('POST', rb_stripe_base() . '/v1/checkout/sessions/' . rawurlencode($sessionId) . '/expire',
            array_merge(rb_stripe_auth_header(), ['Content-Type: application/x-www-form-urlencoded']), '');
    } catch (Throwable $e) {
    }
}
