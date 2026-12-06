<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/*
 * Validators over a decoded JSON object. 422 for values, 400 for enums (API 1.3).
 * Text is trimmed; control characters are rejected (newline/tab allowed only when $multiline).
 */

function rb_has(array $in, string $key): bool
{
    return array_key_exists($key, $in) && $in[$key] !== null;
}

function rb_clean_text(string $s, bool $multiline): ?string
{
    if (!preg_match('//u', $s)) return null;
    $s = trim($s);
    $pattern = $multiline ? '/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/' : '/[\x00-\x1F\x7F]/';
    if (preg_match($pattern, $s)) return null;
    return $s;
}

function rb_v_str(array $in, string $key, int $min, int $max, bool $required = true, string $default = '', bool $multiline = false): string
{
    if (!rb_has($in, $key)) {
        if ($required) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' is required', $key);
        return $default;
    }
    if (!is_string($in[$key])) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' must be text', $key);
    $s = rb_clean_text($in[$key], $multiline);
    if ($s === null) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' contains invalid characters', $key);
    $len = rb_strlen($s);
    if ($len === 0 && !$required && $min === 0) return '';
    if ($len < max($min, $required ? 1 : 0) || $len > $max) {
        rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ($len > $max ? " must be at most $max characters" : ' is required'), $key);
    }
    return $s;
}

function rb_v_int(array $in, string $key, int $min, int $max, bool $required = true, ?int $default = null): ?int
{
    if (!rb_has($in, $key)) {
        if ($required) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' is required', $key);
        return $default;
    }
    $v = $in[$key];
    if (is_float($v) && is_finite($v) && floor($v) === $v && abs($v) < 1e15) $v = (int)$v;
    if (!is_int($v)) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' must be a whole number', $key);
    if ($v < $min || $v > $max) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . " must be between $min and $max", $key);
    return $v;
}

function rb_v_num(array $in, string $key, float $min, float $max, bool $required = true, ?float $default = null): ?float
{
    if (!rb_has($in, $key)) {
        if ($required) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' is required', $key);
        return $default;
    }
    $v = $in[$key];
    if (!(is_int($v) || is_float($v)) || !is_finite((float)$v)) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' must be a number', $key);
    $v = (float)$v;
    if ($v < $min || $v > $max) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . " must be between $min and $max", $key);
    return $v;
}

function rb_v_bool(array $in, string $key, bool $required = false, ?bool $default = false): ?bool
{
    if (!rb_has($in, $key)) {
        if ($required) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' is required', $key);
        return $default;
    }
    if (!is_bool($in[$key])) rb_fail(422, ucfirst(str_replace('_', ' ', $key)) . ' must be true or false', $key);
    return $in[$key];
}

/** Enum values are a 400 (API 1.3). */
function rb_v_enum(array $in, string $key, array $allowed, ?string $default = null): ?string
{
    if (!rb_has($in, $key)) {
        if ($default === null && false) rb_fail(400, 'Missing ' . $key, $key);
        return $default;
    }
    $v = $in[$key];
    if (!is_string($v) || !in_array($v, $allowed, true)) rb_fail(400, 'Invalid ' . str_replace('_', ' ', $key), $key);
    return $v;
}

function rb_v_email(mixed $v, string $key = 'email'): string
{
    if (!is_string($v)) rb_fail(422, 'A valid email is required', $key);
    $e = rb_lower(trim($v));
    if ($e === '' || strlen($e) > 120 || !preg_match('/^[^\s@\x00-\x1F]+@[^\s@]+\.[^\s@]+$/D', $e) || filter_var($e, FILTER_VALIDATE_EMAIL) === false) {
        rb_fail(422, 'A valid email is required', $key);
    }
    $domain = substr($e, (int)strrpos($e, '@') + 1);
    if ($domain === 'invalid' || str_ends_with($domain, '.invalid')) rb_fail(422, 'That email domain cannot be used', $key);
    return $e;
}

/** Optional phone: up to 24 chars of 0-9 + ( ) - . and space. */
function rb_v_phone(array $in, string $key): string
{
    if (!rb_has($in, $key)) return '';
    if (!is_string($in[$key])) rb_fail(422, 'Phone must be text', $key);
    $p = trim($in[$key]);
    if ($p === '') return '';
    if (strlen($p) > 24 || !preg_match('/^[0-9+().\- ]+$/D', $p)) rb_fail(422, 'Phone may contain digits and + ( ) - . only (max 24)', $key);
    return $p;
}

/** Coordinate pair helper: returns [lat, lng] or null when either is missing. */
function rb_v_coords(array $in, string $latKey, string $lngKey): ?array
{
    $hasLat = rb_has($in, $latKey);
    $hasLng = rb_has($in, $lngKey);
    if (!$hasLat && !$hasLng) return null;
    $lat = rb_v_num($in, $latKey, -90.0, 90.0, false);
    $lng = rb_v_num($in, $lngKey, -180.0, 180.0, false);
    if ($lat === null || $lng === null) return null;
    return [$lat, $lng];
}

/** ISO-8601 with offset; returns epoch. 422 otherwise. */
function rb_v_iso(string $s, string $key = 'scheduled_time'): int
{
    if (strlen($s) > 40) rb_fail(422, 'Schedule time is not valid', $key);
    $ts = rb_parse_iso($s);
    if ($ts === null) rb_fail(422, 'Schedule time must be ISO-8601 with a time zone, for example 2026-12-07T09:30:00-08:00', $key);
    return $ts;
}

/** Scheduled time must be >= now+15 min and <= now+30 days. */
function rb_v_iso_future(string $s, string $key = 'scheduled_time'): int
{
    $ts = rb_v_iso($s, $key);
    $now = rb_now();
    if ($ts < $now + 900) rb_fail(422, 'Scheduled pickup must be at least 15 minutes from now', $key);
    if ($ts > $now + 30 * 86400) rb_fail(422, 'Scheduled pickup must be within 30 days', $key);
    return $ts;
}

function rb_v_password(mixed $v, string $key = 'password'): string
{
    if (!is_string($v)) rb_fail(422, 'Password must be 8 to 72 characters', $key);
    $len = strlen($v);
    if ($len < 8 || $len > 72) rb_fail(422, 'Password must be 8 to 72 characters', $key);
    return $v;
}
