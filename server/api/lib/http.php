<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/** An error that is rendered to the client as {"detail": ...}. */
class RbApiError extends RuntimeException
{
    public int $status;
    public ?string $field;
    public array $headers;

    public function __construct(int $status, string $detail, ?string $field = null, array $headers = [])
    {
        parent::__construct($detail, $status);
        $this->status = $status;
        $this->field = $field;
        $this->headers = $headers;
    }
}

function rb_fail(int $status, string $detail, ?string $field = null): never
{
    throw new RbApiError($status, $detail, $field);
}

/** 429 with Retry-After. */
function rb_fail_retry(string $detail, int $retryAfter): never
{
    throw new RbApiError(429, $detail, null, ['Retry-After' => (string)max(1, $retryAfter)]);
}

/* ---------------------------------------------------------------- routing */

$GLOBALS['rb_routes'] = [];

/**
 * Register a route. Pattern like /rides/{id}/pickup; {id} = digits (passed as int), {token} = 16 lower-case hex.
 * Handler receives array $params and may return data (sent as 200) or call rb_send.
 * Static segments never clash with {id} because {id} is digits only.
 */
function rb_route(string $method, string $pattern, callable $handler): void
{
    $names = [];
    $regex = preg_replace_callback('/\{(\w+)\}/', static function ($m) use (&$names) {
        $names[] = $m[1];
        return $m[1] === 'token' ? '([0-9a-f]{16})' : '(\d{1,18})';
    }, $pattern);
    $GLOBALS['rb_routes'][] = [
        'method' => strtoupper($method),
        'pattern' => $pattern,
        'regex' => '#^' . $regex . '$#D',
        'names' => $names,
        'handler' => $handler,
    ];
}

/** Request path below /api, without trailing slash ("" for /api itself). */
function rb_request_path(): string
{
    $uri = (string)($_SERVER['REQUEST_URI'] ?? '/');
    $path = (string)parse_url($uri, PHP_URL_PATH);
    $path = rawurldecode($path);
    $pos = strpos($path, '/api');
    $path = $pos === false ? $path : substr($path, $pos + 4);
    if (str_starts_with($path, '/index.php')) $path = substr($path, 10);
    $path = '/' . trim($path, '/');
    return $path === '/' ? '/' : $path;
}

function rb_method(): string
{
    return strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
}

function rb_dispatch(): void
{
    $method = rb_method();
    $path = rb_request_path();
    $effective = $method === 'HEAD' ? 'GET' : $method;
    $allowed = [];
    $hit = null;
    $params = [];
    foreach ($GLOBALS['rb_routes'] as $r) {
        if (!preg_match($r['regex'], $path, $m)) continue;
        $allowed[$r['method']] = true;
        if ($r['method'] === $effective && $hit === null) {
            $hit = $r;
            foreach ($r['names'] as $i => $n) {
                $params[$n] = $n === 'token' ? $m[$i + 1] : (int)$m[$i + 1];
            }
        }
    }
    if (!$allowed) rb_fail(404, 'Not found');
    $allow = array_keys($allowed);
    if (isset($allowed['GET'])) $allow[] = 'HEAD';
    $allow[] = 'OPTIONS';
    $allowHdr = implode(', ', array_unique($allow));
    if ($method === 'OPTIONS') rb_send(204, null, ['Allow' => $allowHdr]);
    if ($hit === null) throw new RbApiError(405, 'Method not allowed', null, ['Allow' => $allowHdr]);

    $GLOBALS['rb_current_route'] = $hit['method'] . ' ' . $hit['pattern'];
    rb_rate_limit_request($method, $path);
    $out = ($hit['handler'])($params);
    rb_send(200, $out);
}

/* ---------------------------------------------------------------- output */

function rb_std_headers(): array
{
    $h = [
        'Content-Type' => 'application/json; charset=utf-8',
        'Cache-Control' => 'no-store',
        'X-Content-Type-Options' => 'nosniff',
    ];
    if (rb_is_https()) $h['Strict-Transport-Security'] = 'max-age=15552000';
    return $h;
}

function rb_emit(int $status, array $headers, string $body): never
{
    while (ob_get_level() > 0) @ob_end_clean();
    if (!headers_sent()) {
        http_response_code($status);
        foreach ($headers as $k => $v) header($k . ': ' . $v);
        if ($status !== 204 && $status !== 304) header('Content-Length: ' . strlen($body));
    }
    if (rb_method() !== 'HEAD' && $status !== 204) echo $body;
    $GLOBALS['rb_response_status'] = $status;
    if (function_exists('fastcgi_finish_request')) {
        @fastcgi_finish_request();
    } else {
        @flush();
    }
    exit(0);
}

/** Emit JSON with the standard headers. */
function rb_send(int $status, mixed $data, array $headers = []): never
{
    $headers = array_merge(rb_std_headers(), $headers);
    if ($data === null && $status === 204) {
        unset($headers['Content-Type']);
        rb_emit($status, $headers, '');
    }
    $json = json_encode($data, rb_json_flags());
    if ($json === false) {
        $status = 500;
        $json = '{"detail":"Internal server error"}';
    }
    rb_emit($status, $headers, $json);
}

/** Emit raw bytes (proof image). */
function rb_send_raw(int $status, string $contentType, string $bytes, array $headers = []): never
{
    $h = array_merge(rb_std_headers(), $headers, ['Content-Type' => $contentType]);
    rb_emit($status, $h, $bytes);
}

function rb_render_error(RbApiError $e): never
{
    $body = ['detail' => $e->getMessage()];
    if ($e->field !== null) $body['field'] = $e->field;
    rb_send($e->status, $body, $e->headers);
}

/* ---------------------------------------------------------------- input */

function rb_is_https(): bool
{
    $https = $_SERVER['HTTPS'] ?? '';
    if ($https !== '' && strtolower((string)$https) !== 'off') return true;
    if (rb_cfg('trust_proxy', false) && strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https') return true;
    return false;
}

function rb_query(string $key, ?string $default = null): ?string
{
    if (!isset($_GET[$key]) || !is_string($_GET[$key])) return $default;
    return $_GET[$key];
}

/** Parsed JSON object body. Empty body = []. 400 invalid, 413 too large. */
function rb_body(int $max = 65536): array
{
    static $cache = [];
    $len = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
    if ($len > $max) rb_fail(413, 'Request body too large');
    if (isset($cache[$max])) return $cache[$max];
    $raw = (string)file_get_contents('php://input', false, null, 0, $max + 1);
    if (strlen($raw) > $max) rb_fail(413, 'Request body too large');
    $trim = trim($raw);
    if ($trim === '') return $cache[$max] = [];
    if (!preg_match('//u', $raw)) rb_fail(400, 'Body is not valid UTF-8');
    if ($trim[0] !== '{') rb_fail(400, 'Body must be a JSON object');
    $data = json_decode($trim, true, 24);
    if (!is_array($data)) rb_fail(400, 'Body is not valid JSON');
    return $cache[$max] = $data;
}

/* ---------------------------------------------------------------- client identity (SPEC 2.7) */

function rb_client_ip(): string
{
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    if (!rb_cfg('trust_proxy', false)) return $remote;
    $xff = (string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
    if ($xff === '') return $remote;
    $parts = array_map('trim', explode(',', $xff));
    $hops = max(1, (int)rb_cfg('trust_proxy_hops', 1));
    if (count($parts) < $hops) return $remote;
    $cand = $parts[count($parts) - $hops];
    return filter_var($cand, FILTER_VALIDATE_IP) !== false ? $cand : $remote;
}

/** IPv4 as is; IPv6 reduced to its /64 prefix. */
function rb_ip_key(): string
{
    $ip = rb_client_ip();
    $bin = @inet_pton($ip);
    if ($bin === false) return $ip;
    if (strlen($bin) === 16) {
        if (str_starts_with($bin, "\0\0\0\0\0\0\0\0\0\0\xff\xff")) {
            return (string)inet_ntop(substr($bin, 12));
        }
        return 'v6:' . bin2hex(substr($bin, 0, 8));
    }
    return $ip;
}

function rb_ip_hash(): string
{
    return substr(hash('sha256', rb_ip_key() . bin2hex(rb_secret_bin())), 0, 16);
}

/* ---------------------------------------------------------------- extension hooks (for BE part 2) */

/**
 * Registered handler table. Part 2 (delivery.php / fuel.php) plugs in here and through rb_route().
 *   rb_hook_register('demo.delivery.start', fn(array $ride, int $at): void => ...);
 * Known hook names are listed in lib/demo_dispatch.php and lib/rides.php ("EXTENSION POINT").
 */
$GLOBALS['rb_hooks'] = [];

function rb_hook_register(string $name, callable $fn): void
{
    $GLOBALS['rb_hooks'][$name][] = $fn;
}

function rb_hook_has(string $name): bool
{
    return !empty($GLOBALS['rb_hooks'][$name]);
}

/** Run every handler registered under $name; returns the list of their return values. */
function rb_hook_run(string $name, mixed ...$args): array
{
    $out = [];
    foreach ($GLOBALS['rb_hooks'][$name] ?? [] as $fn) $out[] = $fn(...$args);
    return $out;
}

/** Thread $value through every handler (each receives the value first, then $args). */
function rb_hook_filter(string $name, mixed $value, mixed ...$args): mixed
{
    foreach ($GLOBALS['rb_hooks'][$name] ?? [] as $fn) $value = $fn($value, ...$args);
    return $value;
}
