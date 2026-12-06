<?php
/*
 * RideshareB configuration sample. Copy to config.php (git-ignored) or, better on shared hosting, keep the real file
 * OUTSIDE every public_html and point to it with the RB_CONFIG environment variable, or make api/config.php a two-line stub:
 *     <?php if (!defined('RB_APP')) { http_response_code(404); exit; }
 *     return require '/home/ACCOUNT/rb-config.php';
 * Environment variables (RB_DEMO, RB_DATA_DIR, ...) override this file.
 */
if (!defined('RB_APP')) { http_response_code(404); exit; }

return [
    // Demo mode: this public build is a proof of concept. While true, every payment method other than cash is SIMULATED
    // ("Demo - no money moves") whatever handles or keys are set below, and no payment handle is ever shown.
    // Set to false only after configuring real payment details and re-checking the README post-deploy list.
    'demo' => true,

    // REQUIRED and absolute: where the database, secret key and proof photos live. It must be OUTSIDE every public_html
    // and outside the application folder, for example /home/ACCOUNT/rb-data  (the app refuses to start otherwise).
    'data_dir' => '/home/ACCOUNT/rb-data',

    // File names inside data_dir (letters, digits, . _ -). Use long random names in production so they are not guessable.
    'db_file' => 'rideshareb.sqlite',
    'secret_file' => 'secret.key',

    // Payment handles. Leave empty unless demo is false and you really accept that rail. An empty handle = method not configured.
    'handles' => ['cashapp' => '', 'venmo' => '', 'paypal' => '', 'zelle' => ''],

    // Stripe secret key (starts with sk_). Empty = card payments not configured. Never commit a real key.
    'stripe_secret' => '',

    // Canonical origin used for Stripe return links, e.g. https://rideshareb.youseesolutions.com (empty = derive from the request).
    'public_url' => '',

    // Behind a proxy or CDN that appends the visitor address to X-Forwarded-For, set both (see README post-deploy check).
    'trust_proxy' => false,
    'trust_proxy_hops' => 1,

    // Demo timings (seconds) and speed; tests only: rate_limit_scale, now_offset. Leave as is in production.
    'demo_autodispatch_seconds' => 20,
    'demo_handoff_accept_seconds' => 30,
    'demo_speed' => 1.0,
    'rate_limit_scale' => 1.0,
    'now_offset' => 0,

    // Stored proof-photo cap (MB) for the whole site.
    'proof_quota_mb' => 1024,
];
