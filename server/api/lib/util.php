<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

function rb_hex(int $bytes): string
{
    return bin2hex(random_bytes($bytes));
}

function rb_pin(): string
{
    return str_pad((string)random_int(0, 9999), 4, '0', STR_PAD_LEFT);
}

function rb_money(float $x): float
{
    return round($x, 2);
}

function rb_strlen(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : (int)preg_match_all('/./us', $s);
}

function rb_substr(string $s, int $start, ?int $len = null): string
{
    if (function_exists('mb_substr')) return mb_substr($s, $start, $len, 'UTF-8');
    if (!preg_match_all('/./us', $s, $m)) return '';
    return implode('', array_slice($m[0], $start, $len));
}

function rb_lower(string $s): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}

/** "Dana Kim" -> "Dana K."; one-word names unchanged. */
function rb_short_name(string $n): string
{
    $parts = preg_split('/\s+/u', trim($n), -1, PREG_SPLIT_NO_EMPTY) ?: [];
    if (count($parts) < 2) return $parts[0] ?? '';
    return $parts[0] . ' ' . rb_substr($parts[count($parts) - 1], 0, 1) . '.';
}

function rb_first_name(string $n): string
{
    $parts = preg_split('/\s+/u', trim($n), -1, PREG_SPLIT_NO_EMPTY) ?: [];
    return $parts[0] ?? '';
}

/** Coarse location text (SPEC 5.7): used by the browse view, public tracking, 7-day reduction, deletion. */
function rb_area(string $addr): string
{
    $addr = trim((string)preg_replace('/\s+/u', ' ', $addr));
    $out = '';
    if (str_contains($addr, ',')) {
        $rest = substr($addr, (int)strpos($addr, ',') + 1);
        $segs = array_map('trim', explode(',', $rest));
        while ($segs && ($segs[0] === '' || preg_match('/^(apt|apartment|unit|suite|ste|floor|fl|room|rm)\b/i', $segs[0]) || ($segs[0][0] ?? '') === '#')) {
            array_shift($segs);
        }
        $out = implode(', ', $segs);
    }
    if ($out === '') {
        $words = preg_split('/\s+/u', $addr, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $words = array_values(array_filter($words, static fn($w) => !preg_match('/\d/', $w) && !str_contains($w, ',')));
        $out = implode(' ', array_slice($words, 0, 3));
    }
    if ($out === '') return 'Nearby';
    return rb_substr($out, 0, 60);
}

function rb_haversine_miles(float $lat1, float $lng1, float $lat2, float $lng2): float
{
    $r = 3958.8;
    $p1 = deg2rad($lat1);
    $p2 = deg2rad($lat2);
    $dphi = deg2rad($lat2 - $lat1);
    $dl = deg2rad($lng2 - $lng1);
    $a = sin($dphi / 2) ** 2 + cos($p1) * cos($p2) * sin($dl / 2) ** 2;
    return $r * 2 * atan2(sqrt($a), sqrt(1 - $a));
}

function rb_b64url_encode(string $s): string
{
    return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
}

/** Strict base64url: alphabet only, canonical (re-encoding must reproduce the input). */
function rb_b64url_decode(string $s): ?string
{
    if ($s === '' || !preg_match('/^[A-Za-z0-9_-]+$/D', $s) || strlen($s) % 4 === 1) return null;
    $bin = base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
    if ($bin === false || rb_b64url_encode($bin) !== $s) return null;
    return $bin;
}

function rb_json_flags(): int
{
    return JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP
        | JSON_PRESERVE_ZERO_FRACTION | JSON_INVALID_UTF8_SUBSTITUTE;
}

/** Format a mile figure for labels: 6.0 -> "6", 4.5 -> "4.5". */
function rb_num_label(float $n): string
{
    $s = number_format($n, 1, '.', '');
    return rtrim(rtrim($s, '0'), '.');
}

/** Derived: a time-of-day independent "now" helper for parsing ISO strings with offsets. Returns epoch or null. */
function rb_parse_iso(string $s): ?int
{
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/D', $s, $m)) return null;
    [$y, $mo, $d, $h, $mi] = [(int)$m[1], (int)$m[2], (int)$m[3], (int)$m[4], (int)$m[5]];
    $sec = isset($m[6]) && $m[6] !== '' ? (int)$m[6] : 0;
    if (!checkdate($mo, $d, $y) || $h > 23 || $mi > 59 || $sec > 59) return null;
    if ($m[7] !== 'Z') {
        $oh = (int)substr($m[7], 1, 2);
        $om = (int)substr($m[7], 4, 2);
        if ($oh > 23 || $om > 59) return null;
    }
    try {
        $dt = new DateTimeImmutable($s);
    } catch (Throwable $e) {
        return null;
    }
    return $dt->getTimestamp();
}
