<?php
declare(strict_types=1);
if (!defined('RB_APP')) { http_response_code(403); exit; }

/* ------------------------------------------------------------ data directory (SPEC 2.4) */

function rb_unsafe_dir(string $reason): never
{
    @error_log('[rideshareb] unsafe data directory: ' . $reason);
    rb_fail(500, 'Unsafe data directory');
}

/** realpath of $p, or realpath of its nearest existing ancestor plus the remainder. */
function rb_real_or_ancestor(string $p): string
{
    $p = rtrim($p, '/\\');
    $rest = '';
    $cur = $p;
    while ($cur !== '' && $cur !== '/' && !file_exists($cur)) {
        $rest = '/' . basename($cur) . $rest;
        $cur = dirname($cur);
    }
    $real = realpath($cur === '' ? '/' : $cur);
    return ($real === false ? $cur : $real) . $rest;
}

function rb_path_inside(string $path, string $dir): bool
{
    $dir = rtrim($dir, '/');
    return $dir !== '' && ($path === $dir || str_starts_with($path, $dir . '/'));
}

/** Validated absolute data directory (created, mode 0700). Refuses unsafe locations. */
function rb_data_dir(): string
{
    static $dir = null;
    if ($dir !== null) return $dir;
    $p = getenv('RB_DATA_DIR');
    if (!is_string($p) || $p === '') $p = (string)rb_cfg('data_dir', '');
    if ($p === '' && PHP_SAPI === 'cli-server') $p = sys_get_temp_dir() . '/rideshareb-data';
    if ($p === '') rb_unsafe_dir('no data_dir configured');
    $isAbs = str_starts_with($p, '/') || (bool)preg_match('#^[A-Za-z]:[\\\\/]#', $p);
    if (!$isAbs) rb_unsafe_dir('path is not absolute');
    $norm = str_replace('\\', '/', $p);
    foreach (explode('/', $norm) as $seg) {
        if ($seg === '..') rb_unsafe_dir('path contains ..');
        if (strcasecmp($seg, 'public_html') === 0) rb_unsafe_dir('path is under public_html');
    }
    if (preg_match('#/domains/[^/]+/public_html(/|$)#i', $norm)) rb_unsafe_dir('path is under a domain docroot');
    $real = rb_real_or_ancestor($norm);
    $docroot = isset($_SERVER['DOCUMENT_ROOT']) && $_SERVER['DOCUMENT_ROOT'] !== '' ? (realpath((string)$_SERVER['DOCUMENT_ROOT']) ?: '') : '';
    if ($docroot !== '' && rb_path_inside($real, $docroot)) rb_unsafe_dir('path is inside DOCUMENT_ROOT');
    $app = realpath(dirname(__DIR__)) ?: '';
    if ($app !== '' && rb_path_inside($real, $app)) rb_unsafe_dir('path is inside the application directory');
    if (!is_dir($norm)) {
        if (!@mkdir($norm, 0700, true) && !is_dir($norm)) {
            @error_log('[rideshareb] cannot create data directory');
            rb_fail(500, 'Data directory unavailable');
        }
    }
    if (!is_writable($norm)) {
        @error_log('[rideshareb] data directory is not writable');
        rb_fail(500, 'Data directory unavailable');
    }
    $dir = rtrim($norm, '/');
    rb_data_dir_guard_files($dir);
    @ini_set('error_log', $dir . '/php-error.log');
    return $dir;
}

/** Defence in depth only: deny files in case the directory is ever web-reachable. */
function rb_data_dir_guard_files(string $dir): void
{
    if (is_file($dir . '/.htaccess')) return;
    @file_put_contents($dir . '/.htaccess', "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
    @file_put_contents($dir . '/index.html', '');
    @file_put_contents($dir . '/web.config', "<?xml version=\"1.0\"?>\n<configuration><system.webServer><authorization><deny users=\"*\" /></authorization></system.webServer></configuration>\n");
}

function rb_cfg_filename(string $key, string $default): string
{
    $v = (string)rb_cfg($key, $default);
    return preg_match('/^[A-Za-z0-9._-]{1,64}$/D', $v) ? $v : $default;
}

/** HMAC key (raw bytes). Created once, exclusively, with mode 0600. */
function rb_secret_bin(): string
{
    static $key = null;
    if ($key !== null) return $key;
    $path = rb_data_dir() . '/' . rb_cfg_filename('secret_file', 'secret.key');
    if (!is_file($path)) {
        $fh = @fopen($path, 'x');
        if ($fh !== false) {
            fwrite($fh, bin2hex(random_bytes(32)));
            fclose($fh);
            @chmod($path, 0600);
        }
    }
    $hex = '';
    for ($i = 0; $i < 20 && !preg_match('/^[0-9a-f]{64}$/D', $hex); $i++) {
        $hex = trim((string)@file_get_contents($path));
        if (!preg_match('/^[0-9a-f]{64}$/D', $hex)) usleep(20000);
    }
    if (!preg_match('/^[0-9a-f]{64}$/D', $hex)) {
        @error_log('[rideshareb] secret file unreadable or malformed');
        rb_fail(500, 'Internal server error');
    }
    return $key = (string)hex2bin($hex);
}

/* ------------------------------------------------------------ PDO */

function rb_db(): PDO
{
    static $pdo = null;
    if ($pdo !== null) return $pdo;
    $path = rb_data_dir() . '/' . rb_cfg_filename('db_file', 'rideshareb.sqlite');
    try {
        $p = new PDO('sqlite:' . $path, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_TIMEOUT => 5,
        ]);
        $p->exec('PRAGMA busy_timeout=5000');
        $p->exec('PRAGMA foreign_keys=ON');
        try {
            $p->exec('PRAGMA journal_mode=WAL');
        } catch (Throwable $e) {
            // fall back silently to the default journal
        }
        $p->exec('PRAGMA synchronous=NORMAL');
        rb_schema_ensure($p);
    } catch (RbApiError $e) {
        throw $e;
    } catch (Throwable $e) {
        if (rb_is_busy($e)) throw $e;
        @error_log('[rideshareb] database unavailable: ' . $e->getMessage());
        throw new RbDbUnavailable('Database unavailable', 0, $e);
    }
    $pdo = $p;
    $GLOBALS['rb_db_used'] = true;
    @chmod($path, 0600);
    return $pdo;
}

class RbDbUnavailable extends RuntimeException
{
}

function rb_is_busy(Throwable $e): bool
{
    if (!($e instanceof PDOException)) return false;
    $m = strtolower($e->getMessage());
    return str_contains($m, 'database is locked') || str_contains($m, 'database table is locked') || str_contains($m, 'busy');
}

/**
 * Prepared statement with typed bindings. PDO's execute($params) binds everything as TEXT, and in SQLite an INTEGER
 * expression (CAST, MAX, arithmetic) compared with TEXT is always "less than" it, so integers must be bound as integers.
 */
function rb_stmt(string $sql, array $p = []): PDOStatement
{
    $st = rb_db()->prepare($sql);
    foreach ($p as $k => $v) {
        $name = is_int($k) ? $k + 1 : (string)$k;
        if (is_int($v)) $st->bindValue($name, $v, PDO::PARAM_INT);
        elseif (is_bool($v)) $st->bindValue($name, $v ? 1 : 0, PDO::PARAM_INT);
        elseif ($v === null) $st->bindValue($name, null, PDO::PARAM_NULL);
        else $st->bindValue($name, (string)$v, PDO::PARAM_STR);
    }
    $st->execute();
    return $st;
}

function rb_one(string $sql, array $p = []): ?array
{
    $row = rb_stmt($sql, $p)->fetch();
    return $row === false ? null : $row;
}

function rb_all(string $sql, array $p = []): array
{
    return rb_stmt($sql, $p)->fetchAll();
}

/** Scalar helper: first column of the first row, or null. */
function rb_val(string $sql, array $p = []): mixed
{
    $v = rb_stmt($sql, $p)->fetchColumn();
    return $v === false ? null : $v;
}

/** Affected rows. */
function rb_exec(string $sql, array $p = []): int
{
    return rb_stmt($sql, $p)->rowCount();
}

function rb_last_id(): int
{
    return (int)rb_db()->lastInsertId();
}

$GLOBALS['rb_tx_depth'] = 0;

function rb_in_tx(): bool
{
    return $GLOBALS['rb_tx_depth'] > 0;
}

/**
 * Re-entrant transaction. The outermost call is BEGIN IMMEDIATE ... COMMIT (rollback on throw);
 * nested calls use SAVEPOINTs. Never call rb_ride_load(.., true) or any tick inside one.
 */
function rb_tx(callable $fn): mixed
{
    $pdo = rb_db();
    $depth = $GLOBALS['rb_tx_depth'];
    if ($depth === 0) {
        $pdo->exec('BEGIN IMMEDIATE');
        $GLOBALS['rb_tx_depth'] = 1;
        try {
            $r = $fn();
            $pdo->exec('COMMIT');
            $GLOBALS['rb_tx_depth'] = 0;
            return $r;
        } catch (Throwable $e) {
            $GLOBALS['rb_tx_depth'] = 0;
            try {
                if ($pdo->inTransaction()) $pdo->exec('ROLLBACK');
            } catch (Throwable $e2) {
            }
            throw $e;
        }
    }
    $name = 'rb_' . $depth;
    $pdo->exec('SAVEPOINT ' . $name);
    $GLOBALS['rb_tx_depth'] = $depth + 1;
    try {
        $r = $fn();
        $GLOBALS['rb_tx_depth'] = $depth;
        $pdo->exec('RELEASE ' . $name);
        return $r;
    } catch (Throwable $e) {
        $GLOBALS['rb_tx_depth'] = $depth;
        try {
            $pdo->exec('ROLLBACK TO ' . $name);
            $pdo->exec('RELEASE ' . $name);
        } catch (Throwable $e2) {
        }
        throw $e;
    }
}

/** Run $fn; a UNIQUE/constraint violation (SQLSTATE 23000) becomes a 409 with $detail. */
function rb_conflict(callable $fn, string $detail): mixed
{
    try {
        return $fn();
    } catch (PDOException $e) {
        if ((string)$e->getCode() === '23000') rb_fail(409, $detail);
        throw $e;
    }
}
