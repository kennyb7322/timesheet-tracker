<?php
declare(strict_types=1);

/*
 * RideshareB API front controller (PHP 8.1+, SQLite via PDO).
 * Every /api/... request lands here (Apache rewrite, or server/dev_router.php under `php -S`).
 */
define('RB_APP', true);
require __DIR__ . '/lib/bootstrap.php';
rb_run();
