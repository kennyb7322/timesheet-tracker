<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Payment method availability (SPEC 5.5, API 3.7).
 * Real payment rails exist only when demo mode is off. While demo is on every non-cash method is simulated
 * whatever the configuration holds, so "Demo - no money moves" is always true and no handle is ever exposed.
 */

const RB_DEMO_COPY = 'Demo - no money moves';
const RB_PAY_METHODS = ['stripe', 'cashapp', 'venmo', 'paypal', 'zelle', 'cash'];

function rb_pay_label(string $m): string
{
    return [
        'stripe' => 'Credit / Debit Card', 'cashapp' => 'Cash App', 'venmo' => 'Venmo',
        'paypal' => 'PayPal', 'zelle' => 'Zelle', 'cash' => 'Cash',
    ][$m] ?? ucfirst($m);
}

/** A configured handle, or '' when missing/invalid. Never call this from a demo-facing response. */
function rb_pay_handle_raw(string $m): string
{
    if (!in_array($m, ['cashapp', 'venmo', 'paypal', 'zelle'], true)) return '';
    $h = (string)rb_cfg('handles.' . $m, '');
    return preg_match('/^[A-Za-z0-9._@$+-]{1,64}$/D', $h) ? $h : '';
}

function rb_stripe_secret(): string
{
    $s = (string)rb_cfg('stripe_secret', '');
    return str_starts_with($s, 'sk_') && strlen($s) < 200 && preg_match('/^[A-Za-z0-9_]+$/D', $s) ? $s : '';
}

/** Real rail configured and live (demo off). Cash is always enabled. */
function rb_pay_enabled(string $m): bool
{
    if ($m === 'cash') return true;
    if (rb_demo_on()) return false;
    if ($m === 'stripe') return rb_stripe_secret() !== '' && function_exists('curl_init');   // card payments need curl
    return rb_pay_handle_raw($m) !== '';
}

function rb_pay_selectable(string $m): bool
{
    return in_array($m, RB_PAY_METHODS, true) && (rb_pay_enabled($m) || rb_demo_on());
}

/** The handle to show to a payer: only when the method is enabled (real rail, demo off). */
function rb_pay_handle(string $m): string
{
    return rb_pay_enabled($m) ? rb_pay_handle_raw($m) : '';
}

/** Six items in the fixed order stripe, cashapp, venmo, paypal, zelle, cash. Handles are never returned. */
function rb_pay_methods(): array
{
    $out = [];
    foreach (RB_PAY_METHODS as $m) {
        $enabled = rb_pay_enabled($m);
        $out[] = [
            'method' => $m,
            'label' => rb_pay_label($m),
            'enabled' => $enabled,
            'live' => $enabled,
            'selectable' => rb_pay_selectable($m),
            'note' => (!$enabled && rb_demo_on()) ? 'Demo - simulated' : '',
            'handle_hidden' => true,
        ];
    }
    return $out;
}

/** Deeplink for a configured handle (SPEC 5.5). Zelle has none. */
function rb_pay_deeplink(string $m, string $handle, float $amount, int $rideId): string
{
    $h = ltrim($handle, '$@');
    $amt = number_format($amount, 2, '.', '');
    $note = rawurlencode('RideshareB #' . $rideId);
    switch ($m) {
        case 'cashapp': return 'https://cash.app/$' . rawurlencode($h) . '/' . $amt;
        case 'venmo': return 'https://venmo.com/' . rawurlencode($h) . '?txn=pay&amount=' . $amt . '&note=' . $note;
        case 'paypal': return 'https://paypal.me/' . rawurlencode($h) . '/' . $amt;
    }
    return '';
}
