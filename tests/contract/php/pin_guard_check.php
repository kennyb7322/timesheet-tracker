<?php
/*
 * Self-check of the PIN guard (SPEC 4.4) that part 2's endpoints rely on (no endpoint of the core uses it).
 * Usage: php pin_guard_check.php <phase 1|2> ; env RB_DATA_DIR (isolated) and RB_NOW_OFFSET (phase 2 runs 601+ s later).
 */
define('RB_APP', true);
require ((getenv('RB_API_DIR') ?: __DIR__ . '/../../../server/api') . '/lib/bootstrap.php');   // RB_API_DIR: test an assembled bundle instead of the source tree

$phase = (int)($argv[1] ?? 1);
$fails = 0;
function check(bool $cond, string $msg): void
{
    global $fails;
    echo ($cond ? 'ok   ' : 'FAIL ') . "pin guard: $msg\n";
    if (!$cond) $fails++;
}
function status_of(callable $f): array
{
    try {
        $f();
        return [200, null];
    } catch (RbApiError $e) {
        return [$e->status, $e->headers['Retry-After'] ?? null];
    }
}

if ($phase === 1) {
    // per user: 4 wrong tries count down, the 5th starts a 10 minute lock
    $left = [];
    for ($i = 0; $i < 4; $i++) $left[] = rb_pin_guard_fail(1, 'pickup', 10);
    check($left === [4, 3, 2, 1], 'attempts left count down ' . json_encode($left));
    [$s, $ra] = status_of(fn() => rb_pin_guard_fail(1, 'pickup', 10));
    check($s === 429 && (int)$ra === 600, "5th wrong PIN locks for 10 minutes ($s, Retry-After $ra)");
    [$s, $ra] = status_of(fn() => rb_pin_guard_assert(1, 'pickup', 10));
    check($s === 429 && $ra !== null && (int)$ra > 0 && (int)$ra <= 600, 'a locked user is refused (429 with Retry-After)');
    check(status_of(fn() => rb_pin_guard_assert(1, 'pickup', 11))[0] === 200, 'another user is not locked (no all-user lock)');
    check(status_of(fn() => rb_pin_guard_assert(1, 'deliver', 10))[0] === 200, 'scopes are independent');
    // a correct PIN resets the user's counter
    rb_pin_guard_fail(2, 'pickup', 20);
    rb_pin_guard_fail(2, 'pickup', 20);
    rb_pin_guard_reset(2, 'pickup', 20);
    check(rb_pin_guard_fail(2, 'pickup', 20) === 4, 'a correct PIN resets the counter');
    // lifetime cap: 25 wrong tries by anyone, then 423 until cleared (rotate)
    for ($u = 100; $u < 107; $u++) {
        for ($i = 0; $i < 4; $i++) {
            if (rb_pin_guard_total(3, 'deliver') < 25) rb_pin_guard_fail(3, 'deliver', $u);
        }
    }
    check(rb_pin_guard_total(3, 'deliver') === 25, 'ride-wide total counts every user');
    [$s, $ra] = status_of(fn() => rb_pin_guard_assert(3, 'deliver', 999));
    check($s === 423 && $ra === null, 'lifetime cap reached: 423 without Retry-After');
    rb_pin_guard_clear(3, 'deliver');
    check(status_of(fn() => rb_pin_guard_assert(3, 'deliver', 999))[0] === 200 && rb_pin_guard_total(3, 'deliver') === 0, 'clear (pins/rotate) removes the lock');
    // hand-off scope has no lifetime lock; the caller withdraws the offer at 30
    for ($u = 200; $u < 209; $u++) {
        for ($i = 0; $i < 4; $i++) rb_pin_guard_fail(4, 'handoff', $u);
    }
    check(rb_pin_guard_total(4, 'handoff') === 36 && status_of(fn() => rb_pin_guard_assert(4, 'handoff', 999))[0] === 200, 'hand-off scope never locks everyone');
    rb_pin_guard_clear(4, 'handoff');
    check(rb_pin_guard_total(4, 'handoff') === 0, 'clearing a hand-off scope resets the per-offer total');
} else {
    // 11 minutes later: the lock of phase 1 is over and the counter starts clean
    check(status_of(fn() => rb_pin_guard_assert(1, 'pickup', 10))[0] === 200, 'the lock ends after 10 minutes');
    check(rb_pin_guard_fail(1, 'pickup', 10) === 4, 'the counter is clean again when the lock ends');
}
exit($fails ? 1 : 0);
