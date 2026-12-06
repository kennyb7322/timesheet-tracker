<?php
/*
 * Router for `php -S` (development and tests).
 *   /api/...          -> api/index.php
 *   an existing file  -> served by the built-in server
 *   no file extension -> index.html (single page app) when it exists
 *   anything else     -> 404
 */
$uri = (string)parse_url((string)($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
$uri = rawurldecode($uri);

if ($uri === '/api' || strpos($uri, '/api/') === 0) {
    $_SERVER['SCRIPT_NAME'] = '/api/index.php';
    require __DIR__ . '/api/index.php';
    return true;
}

$root = (string)($_SERVER['DOCUMENT_ROOT'] ?? '');
if ($root !== '') {
    $file = realpath($root . $uri);
    $rootReal = realpath($root);
    if ($file !== false && $rootReal !== false && strpos($file, $rootReal) === 0 && is_file($file)) {
        return false;
    }
    $index = $root . '/index.html';
    if (is_file($index) && !preg_match('#\.[A-Za-z0-9]{1,8}$#', $uri)) {
        header('Content-Type: text/html; charset=utf-8');
        readfile($index);
        return true;
    }
}
http_response_code(404);
header('Content-Type: text/plain; charset=utf-8');
echo "Not found\n";
return true;
