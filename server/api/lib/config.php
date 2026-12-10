<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/**
 * Configuration (SPEC 2.3). Resolution, later wins:
 *   built-in defaults -> config file (RB_CONFIG, else server/api/config.php) -> environment variables.
 * The file is re-read on every request (every request is a fresh PHP process/request context), which the
 * contract tests rely on to change `now_offset`, `rate_limit_scale` and the demo knobs between calls.
 */

const RB_VERSION = '1.1.0';

function rb_cfg_defaults(): array
{
    return [
        'demo' => true,
        'data_dir' => '',
        'db_file' => 'rideshareb.sqlite',
        'secret_file' => 'secret.key',
        'handles' => ['cashapp' => '', 'venmo' => '', 'paypal' => '', 'zelle' => ''],
        'stripe_secret' => '',
        'stripe_api_base' => 'https://api.stripe.com',
        'public_url' => '',
        'demo_autodispatch_seconds' => 20,
        'demo_handoff_accept_seconds' => 30,
        'demo_speed' => 1.0,
        'rate_limit_scale' => 1.0,
        'now_offset' => 0,
        'trust_proxy' => false,
        'trust_proxy_hops' => 1,
        'proof_quota_mb' => 1024,
        'demo_max_live' => 300,
    ];
}

/** env var name => [config key (dot path), type] */
function rb_cfg_env_map(): array
{
    return [
        'RB_DEMO' => ['demo', 'bool'],
        'RB_DATA_DIR' => ['data_dir', 'string'],
        'RB_DB_FILE' => ['db_file', 'string'],
        'RB_SECRET_FILE' => ['secret_file', 'string'],
        'RB_HANDLE_CASHAPP' => ['handles.cashapp', 'string'],
        'RB_HANDLE_VENMO' => ['handles.venmo', 'string'],
        'RB_HANDLE_PAYPAL' => ['handles.paypal', 'string'],
        'RB_HANDLE_ZELLE' => ['handles.zelle', 'string'],
        'RB_STRIPE_SECRET' => ['stripe_secret', 'string'],
        'RB_STRIPE_API_BASE' => ['stripe_api_base', 'string'],
        'RB_PUBLIC_URL' => ['public_url', 'string'],
        'RB_DEMO_AUTODISPATCH_SECONDS' => ['demo_autodispatch_seconds', 'int'],
        'RB_DEMO_HANDOFF_ACCEPT_SECONDS' => ['demo_handoff_accept_seconds', 'int'],
        'RB_DEMO_SPEED' => ['demo_speed', 'float'],
        'RB_RATE_LIMIT_SCALE' => ['rate_limit_scale', 'float'],
        'RB_NOW_OFFSET' => ['now_offset', 'int'],
        'RB_TRUST_PROXY' => ['trust_proxy', 'bool'],
        'RB_TRUST_PROXY_HOPS' => ['trust_proxy_hops', 'int'],
        'RB_PROOF_QUOTA_MB' => ['proof_quota_mb', 'int'],
        'RB_DEMO_MAX_LIVE' => ['demo_max_live', 'int'],
    ];
}

function rb_cfg_cast(mixed $v, string $type): mixed
{
    switch ($type) {
        case 'bool':
            if (is_bool($v)) return $v;
            if (is_int($v) || is_float($v)) return $v != 0;
            $s = strtolower(trim((string)$v));
            return in_array($s, ['1', 'true', 'yes', 'on'], true);
        case 'int':
            return is_numeric($v) ? (int)$v : 0;
        case 'float':
            return is_numeric($v) ? (float)$v : 0.0;
        default:
            return is_scalar($v) ? trim((string)$v) : '';
    }
}

function rb_cfg_all(): array
{
    static $cfg = null;
    if ($cfg !== null) return $cfg;
    $cfg = rb_cfg_defaults();

    $path = getenv('RB_CONFIG');
    if (!is_string($path) || $path === '') $path = dirname(__DIR__) . '/config.php';
    if (is_file($path)) {
        // opcache would serve a stale compiled copy for up to revalidate_freq seconds (the built-in server enables it too);
        // the config is tiny, so always read the current file.
        if (function_exists('opcache_invalidate')) @opcache_invalidate($path, true);
        $loaded = (static function (string $__p) { return require $__p; })($path);
        if (is_array($loaded)) {
            foreach ($loaded as $k => $v) {
                if (!array_key_exists($k, $cfg)) continue;
                if ($k === 'handles' && is_array($v)) {
                    foreach ($v as $hk => $hv) {
                        if (array_key_exists($hk, $cfg['handles']) && is_scalar($hv)) $cfg['handles'][$hk] = trim((string)$hv);
                    }
                    continue;
                }
                $type = gettype($cfg[$k]);
                $cfg[$k] = rb_cfg_cast($v, $type === 'double' ? 'float' : ($type === 'integer' ? 'int' : ($type === 'boolean' ? 'bool' : 'string')));
            }
        }
    }
    foreach (rb_cfg_env_map() as $env => [$key, $type]) {
        $v = getenv($env);
        if ($v === false || $v === '') continue;
        $v = rb_cfg_cast($v, $type);
        if (str_contains($key, '.')) {
            [$a, $b] = explode('.', $key, 2);
            $cfg[$a][$b] = $v;
        } else {
            $cfg[$key] = $v;
        }
    }
    return $cfg;
}

/** Config value; dot paths allowed (handles.venmo). */
function rb_cfg(string $key, mixed $default = null): mixed
{
    $cur = rb_cfg_all();
    foreach (explode('.', $key) as $part) {
        if (!is_array($cur) || !array_key_exists($part, $cur)) return $default;
        $cur = $cur[$part];
    }
    return $cur;
}

function rb_demo_on(): bool
{
    return (bool)rb_cfg('demo', true);
}

/** The only clock the application reads. */
function rb_now(): int
{
    return time() + (int)rb_cfg('now_offset', 0);
}

function rb_iso(?int $ts): ?string
{
    return $ts === null ? null : gmdate('Y-m-d\TH:i:s\Z', $ts);
}
