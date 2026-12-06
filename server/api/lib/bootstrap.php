<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* Bootstrap: error policy, module loading, exception rendering, front-controller entry. */

error_reporting(E_ALL);
@ini_set('display_errors', '0');
@ini_set('html_errors', '0');

foreach (['config', 'util', 'http', 'db', 'schema', 'validate', 'ratelimit', 'auth', 'fares', 'paycfg', 'stripe', 'rides', 'expiry', 'demo', 'demo_dispatch', 'housekeeping'] as $m) {
    require_once __DIR__ . '/' . $m . '.php';
}

/** Turn any throwable into a clean JSON response (no stack traces, no internals). */
function rb_render_throwable(Throwable $e): never
{
    if ($e instanceof RbApiError) rb_render_error($e);
    if ($e instanceof RbDbUnavailable) {
        $demo = true;
        try {
            $demo = rb_demo_on();
        } catch (Throwable $e2) {
        }
        rb_send(503, ['ok' => false, 'detail' => 'Database unavailable', 'db' => false, 'demo' => $demo]);
    }
    if (rb_is_busy($e)) rb_send(503, ['detail' => 'Busy, retry'], ['Retry-After' => '1']);
    @error_log('[rideshareb] ' . get_class($e) . ': ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
    rb_send(500, ['detail' => 'Internal server error']);
}

function rb_bootstrap(): void
{
    $GLOBALS['rb_started'] = microtime(true);
    ob_start();
    @header_remove('X-Powered-By');
    set_exception_handler('rb_render_throwable');
    register_shutdown_function(static function () {
        $err = error_get_last();
        if ($err && in_array($err['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true) && !headers_sent()) {
            while (ob_get_level() > 0) @ob_end_clean();
            http_response_code(500);
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store');
            echo '{"detail":"Internal server error"}';
            @error_log('[rideshareb] fatal: ' . $err['message']);
            return;
        }
        if (isset($GLOBALS['rb_response_status'])) {
            rb_log_request((float)$GLOBALS['rb_started']);
            rb_housekeeping_after_response();
        }
    });
}

/** Load a module file if present and call its rb_register_<name>(). */
function rb_load_module(string $name): void
{
    $file = __DIR__ . '/' . $name . '.php';
    if (!is_file($file)) return;
    require_once $file;
    $fn = 'rb_register_' . $name;
    if (function_exists($fn)) $fn();
}

/** Route modules, in order. Part 2 adds delivery.php and fuel.php (and may add the optional names below). */
function rb_modules(): array
{
    return ['routes_system', 'routes_auth', 'routes_quote', 'routes_drivers', 'routes_payments', 'routes_rides',
        'routes_ratings', 'routes_payflow', 'delivery', 'fuel', 'routes_custody', 'routes_track', 'routes_fuel', 'routes_earnings'];
}

function rb_run(): void
{
    rb_bootstrap();
    foreach (rb_modules() as $m) rb_load_module($m);
    rb_dispatch();
}
