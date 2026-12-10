# RideshareB technical specification v1.1

RideshareB by You See Solutions. Tagline: "Ride. Hire by the hour. Hand off deliveries."
Companion of `docs/API.md` (wire contract). This file defines everything behind the wire: schema, state
machines, formulas, demo behaviour, security, UI, layout, ownership and tests. The product is a
proof of concept (PoC) that must also be safe to run on the public internet. Section 11 lists what changed
from the v1.0 draft.

Three movement types share one `rides` table and one lifecycle:
`ride` (people, single trip or hire by the hour), `delivery` (an object handed off with PIN checks, optional
driver-to-driver relay, proof photo, public tracking link), `freight` (cargo van by the trip or hour, no passengers).

## 1. Principles

1. One origin, one process type: Apache + PHP 8.1+ (target 8.3) + SQLite via PDO. No Python/Node at runtime.
2. Same code runs on Hostinger shared hosting (`public_html` layout) and in Docker `php:8.3-apache`.
3. Server is the authority: prices, state transitions, permissions, visibility and PIN checks are all server side.
4. Honest PoC: payments are simulated and labelled unless the operator configured real rails **and** switched demo off; the map is an
   illustration; nothing pretends to be live GPS; there is no geocoder, so typed addresses are never verified.
5. Minimum personal data, need-to-know sharing (a driver sees what the current job step needs, no more), deletion on request, secrets
   outside the web root and outside git.
6. Only conventional logistics vocabulary in code, UI, docs and bundles: PIN handover, custody transfer,
   proof-of-delivery photo, milestones, tracking link, relay hand-off. (Section 7.5.)
7. Demo and real data never mix: demo visitors get isolated throwaway accounts; real users never see demo rides (section 6.2).
8. No ride can be stuck forever: every state has an exit (expiry, re-queue, stale cancel, forced close), so deletion and quotas never deadlock (4.5).

## 2. Architecture, layout, ownership

### 2.1 Repository layout (target state)

```
docs/API.md  docs/SPEC.md
server/
  api/index.php                 front controller (loads lib modules, dispatches)
  api/config.sample.php         committed sample; real config.php is git-ignored
  api/lib/.htaccess             Require all denied
  api/lib/*.php                 modules (2.5)
  dev_router.php                router for `php -S`
  htaccess.docroot              template for the docroot .htaccess (section 9.4)
  tests/*.py                    stdlib unittest suites
frontend/                       React 19 + Vite + vite-plugin-pwa (src/, public/, index.html, demo.html)
tests/e2e/*.cjs                 Playwright (CommonJS) browser tests
tools/ build_hostinger.py check_bundle.py assemble_dev.sh gen_icons.cjs
Dockerfile  docker/{apache-rb.conf,php-rb.ini,entrypoint.sh}  railway.json  start.sh  README.md  .gitignore  .dockerignore
server/htaccess.assets          assets/.htaccess (hashed assets are immutable)
mobile/capacitor.config.json    store packaging base (docs/MOBILE_PACKAGING.md)
```
The old `backend/`, `main.py`, `pyproject.toml`, `uv.lock`, `.python-version` and `tasks/` were deleted in the Package phase;
`start.sh`, `railway.json` and the Dockerfile were rewritten for PHP.

### 2.2 Ownership (each file has exactly one owner; do not edit files you do not own)

| Agent (port) | Owns |
|--------------|------|
| **BE1** (8101) backend foundation | `server/api/index.php`, `config.sample.php`, `lib/.htaccess`, `lib/{bootstrap,config,http,db,schema,util,validate,auth,ratelimit,fares,paycfg,demo,housekeeping}.php`, `lib/routes_{system,auth,quote,drivers,payments}.php`, `server/dev_router.php`, `server/htaccess.docroot`, `server/tests/helpers.py`, `server/tests/test_{system,auth,fares,drivers,paymethods,security,delete_account}.py`, `.gitignore` entries for `server/api/config.php` and `rb-data/` |
| **BE2** (8102) backend rides | `lib/{rides,visibility,custody,ratings,payflow,stripe,track,expiry,demo_dispatch,demo_market,fuel,earnings}.php`, `lib/routes_{rides,custody,ratings,payflow,track,fuel,earnings}.php`, `server/tests/test_{rides,custody,relay,track,pay,stripe,fuel_earnings,demo_dispatch,demo_isolation,privacy,expiry,security_rides}.py`. BE2 starts after BE1 has committed the foundation modules (it needs 2.5) |
| **FE1** (8111) frontend foundation + rider | `frontend/index.html`, `vite.config.js`, `package.json`, `src/{main.jsx,App.jsx,auth.jsx,icons.jsx,index.css,payments.js,theme.js,places.js,prefs.js,api/client.js}`, `src/components/**` (shared UI, auth, account, rider booking for all kinds, rider tracking, trips, wallet, receipt, rating sheets), seam stubs `src/driver/index.js`, `src/track/TrackPage.jsx`, `src/pwa/InstallPrompt.jsx` (one-line placeholders that FE2 replaces) |
| **FE2** (8112) driver + public + PWA | `src/driver/**` (everything driver mode, including the heartbeat), `src/track/**` (public tracking page), `src/pwa/**` (install prompt, iOS sheet), `frontend/demo.html` + `src/demo/**`, `frontend/public/**` (manifest assets, icons, favicon), `tools/gen_icons.cjs`. FE2 may import any FE1 shared component but must not edit FE1 files |
| **INT** (8121-8123) | `tests/e2e/**`, cross-cutting bug fixes after review (any file, with a note) |
| **REV** (8131-8139) | read-only review; findings go back to the orchestrator |
| **PKG** | `Dockerfile`, `docker/**`, `tools/build_hostinger.py`, `tools/check_bundle.py`, `server/htaccess.*` (production rules), `mobile/**`, `README.md`, the documentation set, `.dockerignore`, deletion of legacy Python files |
| **FINAL** (8141) | final verification only |

Vite supports a second page: `vite.config.js` (FE1) adds `demo.html` to `build.rollupOptions.input` only when
`frontend/demo.html` exists (`fs.existsSync`). The dev proxy target for `/api` is `process.env.RB_API_ORIGIN || 'http://127.0.0.1:8100'`.

### 2.3 Configuration

Resolution (later wins): built-in defaults, then the PHP file named by `RB_CONFIG` (absolute path; used by tests and recommended in
production because it can live outside the docroot) or else `server/api/config.php`, then environment variables. A config file returns an
array. **Every config file starts with `if (!defined('RB_APP')) { http_response_code(404); exit; }` before its `return`** (the sample does), so a direct
request to it prints nothing. On shared hosting where environment variables cannot be set, `server/api/config.php` may be a two-line stub that
`return`s `require '/home/<user>/rb-config.php';` (a file outside every `public_html`).

| Key | Type, default | Env override | Meaning |
|-----|---------------|--------------|---------|
| `demo` | bool, `true` | `RB_DEMO` (`1/0/true/false`) | Demo mode (section 6) |
| `data_dir` | string, `""` | `RB_DATA_DIR` | Data directory, **required and absolute** on web SAPIs (2.4) |
| `db_file`, `secret_file` | file names, `rideshareb.sqlite`, `secret.key` | `RB_DB_FILE`, `RB_SECRET_FILE` | File names inside the data dir, `^[A-Za-z0-9._-]{1,64}$`. Production sample sets long random names so the files are not guessable |
| `handles` | `{cashapp,venmo,paypal,zelle}` strings, all `""` | `RB_HANDLE_CASHAPP` etc. | Payment handles. A handle is valid if it matches `^[A-Za-z0-9._@$+-]{1,64}$`; invalid = not configured. **Ignored while `demo` is true** |
| `stripe_secret` | string `""` | `RB_STRIPE_SECRET` | Must start with `sk_`; empty = Stripe not configured. **Ignored while `demo` is true** |
| `stripe_api_base` | string `https://api.stripe.com` | `RB_STRIPE_API_BASE` | `https://` any host, or `http://127.0.0.1:<port>`/`http://localhost:<port>` (tests only); anything else is rejected |
| `public_url` | string `""` | `RB_PUBLIC_URL` | Canonical origin for Stripe return URLs; empty = derive from the request `Host` (validated against `^[A-Za-z0-9.-]+(:[0-9]+)?$`) |
| `demo_autodispatch_seconds` | int, `20` | `RB_DEMO_AUTODISPATCH_SECONDS` | `0` disables auto-dispatch |
| `demo_handoff_accept_seconds` | int, `30` | `RB_DEMO_HANDOFF_ACCEPT_SECONDS` | Delay before a simulated driver takes a hand-off offered by a human driver (6.4); `0` disables it |
| `demo_speed` | float, `1.0` | `RB_DEMO_SPEED` | Divides the demo timeline offsets (tests use 10) |
| `rate_limit_scale` | float, `1.0` | `RB_RATE_LIMIT_SCALE` | Multiplies every limit in API 1.4; `0` disables limiting. Tests only |
| `now_offset` | int seconds, `0` | `RB_NOW_OFFSET` | Added to `rb_now()`; lets tests make scheduled and expiry rules observable. Tests only |
| `trust_proxy` | bool, `false` | `RB_TRUST_PROXY` | Derive the client IP and scheme from proxy headers (2.7) |
| `trust_proxy_hops` | int, `1` | `RB_TRUST_PROXY_HOPS` | How many trusted proxies append to `X-Forwarded-For` (2.7) |
| `proof_quota_mb` | int, `1024` | `RB_PROOF_QUOTA_MB` | Global cap for stored proof photos; each user is also capped at 200 MB |

`php.ini` assumptions: `display_errors=0`; errors go to `<data_dir>/php-error.log` (or the host's default `error_log` when the data dir is rejected).
Required extensions: `pdo_sqlite`, `json`. Optional: `mbstring` (helpers fall back to `preg`), `curl` (only needed when Stripe is configured).
The Stripe secret lives in the config file: the production instructions put that file **outside the docroot** (`RB_CONFIG` or the stub above), and
the docroot `.htaccess` also denies `api/config*.php` (9.4).

### 2.4 Data directory

Resolution: `RB_DATA_DIR` env, else config `data_dir`. Only when `PHP_SAPI==='cli-server'` (dev and tests) there is a fallback of
`sys_get_temp_dir().'/rideshareb-data'`. **On every other SAPI there is no derived default**: the path must be configured and absolute, and the app
refuses to run (`500 {"detail":"Unsafe data directory"}`, the reason goes to `error_log`) when:
- the path is not absolute; or
- its realpath (or, when it does not exist yet, the realpath of its nearest existing ancestor plus the remainder) lies inside `DOCUMENT_ROOT` or inside the
  application directory; or
- any path component is `public_html`, or the path matches `*/domains/*/public_html/*` (Hostinger puts a subdomain's docroot *inside* the main domain's
  `public_html`, so a path under any `public_html` can be served by another vhost whose `.htaccess` rules do not apply).

The sample config and README show an explicit path under the account home and outside every `public_html`, for example `/home/<user>/rb-data`.
Created with mode `0700`. On first run the app writes into it a `.htaccess` (`Require all denied`, plus `Deny from all` for Apache 2.2),
an empty `index.html` and a `web.config` that denies everything, as defence in depth only. Contents:

| Path | Notes |
|------|-------|
| `<db_file>` (+ `-wal`, `-shm`) | The database. `PRAGMA journal_mode=WAL` (fall back silently to `DELETE`), `busy_timeout=5000`, `foreign_keys=ON`, `synchronous=NORMAL` |
| `<secret_file>` | 64 hex chars (32 random bytes), created once with `random_bytes`, mode `0600`, exclusive create (race safe). HMAC key = `hex2bin(trim(file))` |
| `proof/` | Proof photos named `<rideId>-<16 hex>.jpg|png`; mode `0700`; served only through `GET /rides/{id}/proof` |
| `php-error.log`, `app.log` | App log: `time method path status ms ip_hash`, no bodies, no tokens, no PINs |

### 2.5 PHP module interface (BE1 provides, BE2 consumes)

All lib files start with `<?php declare(strict_types=1); if (!defined('RB_APP')) { http_response_code(403); exit; }`.
`index.php` defines `RB_APP`, requires `bootstrap.php`, then loads every module in this order if the file exists
(`routes_system, routes_auth, routes_quote, routes_drivers, routes_payments, routes_rides, routes_custody, routes_ratings,
routes_payflow, routes_track, routes_fuel, routes_earnings`) and calls `rb_register_<module>()`. That lets BE1 run alone.

| Function | Contract |
|----------|----------|
| `rb_cfg(string $key, mixed $default = null): mixed` | Config value (dot paths allowed: `handles.venmo`) |
| `rb_now(): int` | `time() + now_offset`; the only clock the app reads |
| `rb_iso(?int $ts): ?string` | `gmdate('Y-m-d\TH:i:s\Z')` or null |
| `rb_db(): PDO` | Singleton, `ERRMODE_EXCEPTION`, `FETCH_ASSOC`; creates/migrates the schema on first use inside `BEGIN IMMEDIATE` after re-checking `meta`, so concurrent first requests cannot double-create or double-seed |
| `rb_one/rb_all/rb_exec(string $sql, array $p = [])` | Prepared statements only. `rb_exec` returns affected rows. `rb_last_id(): int` |
| `rb_tx(callable $fn): mixed` | **Re-entrant.** The outermost call is `BEGIN IMMEDIATE` ... commit, rollback on throw; a nested call uses `SAVEPOINT rb_<depth>` / `RELEASE` / `ROLLBACK TO` (depth counter). Never opens a transaction inside a transaction |
| `rb_conflict(callable $fn, string $detail): mixed` | Runs `$fn`; a PDO constraint violation (SQLSTATE 23000) becomes `rb_fail(409, $detail)` |
| `rb_route(string $method, string $pattern, callable $h): void` | Pattern like `/rides/{id}/pickup`; `{id}` is digits, `{token}` is `[0-9a-f]{16}`. Handler gets `array $params` and may return data (sent as 200) or call `rb_send` |
| `rb_send(int $status, mixed $data, array $headers = []): never` | Emits JSON with the standard headers |
| `rb_fail(int $status, string $detail, ?string $field = null): never` | Throws `RbApiError`, rendered as `{"detail":..}` |
| `rb_body(int $max = 65536): array` | Parsed JSON object (400 / 413 on problems; empty body = `[]`) |
| `rb_query(string $key, ?string $default = null): ?string` | Query string value |
| `rb_client_ip(): string`, `rb_ip_key(): string`, `rb_ip_hash(): string` | Rules in 2.7. `rb_ip_key` is the IPv4 address or the IPv6 /64 prefix; `rb_ip_hash` = first 16 hex of `sha256(rb_ip_key . secret)` and is the stored limiter key |
| `rb_v_str/rb_v_int/rb_v_num/rb_v_bool/rb_v_enum/rb_v_email/rb_v_phone/rb_v_iso_future` | Validators that call `rb_fail(422/400, ...)`; `rb_v_enum` uses 400. `rb_v_email` rejects `.invalid` domains |
| `rb_auth(): array`, `rb_auth_optional(): ?array` | Full user row; header choice, strict token parsing, revocation and demo/expiry checks exactly as API 1.2 |
| `rb_require_driver(array $user): void` | 403 `Switch your account to driver mode first` |
| `rb_token_make(int $uid, ?int $exp = null): string`, `rb_token_verify(string $t): ?array` | API 1.2 format; verify returns `['uid'=>int,'exp'=>int]` or null |
| `rb_user_json(array $row): array`, `rb_vehicle_json(array $row): array`, `rb_driver_vehicle(int $driverId): ?array` | Objects 2.1, 2.2 |
| `rb_rate_limit(string $bucket, int $limit, int $windowSec, ?string $key = null): void` | Count then check; applies `rate_limit_scale`; 429 with `Retry-After`. `$key` defaults to `rb_ip_hash()`; per-user and per-email keys use `substr(sha256(...),0,16)` |
| `rb_rate_peek(...)`, `rb_rate_hit(...)` | Same arguments: `peek` only checks (429 when over), `hit` only increments. Used by failure-only buckets (`login_email`, `pwcheck`, `driver_cancel`) |
| `rb_pin_guard_assert / rb_pin_guard_fail / rb_pin_guard_reset / rb_pin_guard_clear` | `(int $rideId, string $scope, int $userId)`; scopes `pickup`, `handoff`, `deliver`; semantics in 4.4. `fail` returns attempts left or throws 429/423; `clear($rideId, $scope)` deletes every user's rows for the scope |
| `rb_quote_fare(array $in): array` | Exact Quote object (API 2.9). Validates and applies section 5 (shared by `/rides/quote` and `POST /rides`) |
| `rb_pay_methods(): array`, `rb_pay_enabled(string $m): bool`, `rb_pay_selectable(string $m): bool`, `rb_pay_handle(string $m): string` | Section 5.5; all non-cash methods are disabled while demo is on |
| `rb_driver_live(array $user): bool` | `is_online` and `position_at >= rb_now()-300`; simulated drivers are always live |
| `rb_vehicle_serves(string $vehicleTier, string $rideTier): bool` | Table in 4.6 |
| `rb_demo_on(): bool`, `rb_demo_seed(): void`, `rb_demo_login(string $as, ?string $pair): array`, `rb_demo_position(array $driver, int $now, float $anchorLat, float $anchorLng): array` | Section 6. `rb_demo_seed` is idempotent per account and runs inside one `rb_tx` that re-checks existence |
| `rb_housekeeping(): void` | Section 3 (housekeeping); calls `rb_expire_sweep()` and `rb_demo_purge_pairs()` when defined |
| `rb_short_name(string $n): string`, `rb_first_name(string $n): string`, `rb_area(string $addr): string`, `rb_haversine_miles(float,float,float,float): float`, `rb_pin(): string`, `rb_hex(int $bytes): string` | Utilities (5.7 for `rb_area`) |

BE2 provides (consumed by BE1 housekeeping and by its own routes): `rb_ride_load(int $id, bool $tick = true): ?array` (the plain loader is
`rb_ride_load($id, false)`; the `true` form runs the ticks below **outside** any transaction and must never be called inside `rb_tx`),
`rb_ride_view(array $ride, array $viewer): ?string` (`owner|involved|browse|null`, the single place that implements API 1.6),
`rb_ride_json(array $ride, array $viewer): array`, `rb_driver_can_take(array $user, array $ride, string $mode): ?string` (4.6; returns `null` when
allowed, else the 409 message), `rb_demo_tick(int $rideId): void`, `rb_demo_tick_many(array $ids, int $max = 10): void`, `rb_expire_tick(int $rideId): void`,
`rb_expire_many(array $ids, int $max = 10): void`, `rb_expire_sweep(int $max = 200): void`, `rb_ride_finish(...)` and `rb_ride_cancel_system(...)`
(shared completion and cancel helpers, also used by the demo clock and expiry), `rb_demo_market_fill(array $driver): void`.

Handlers read the caller via `rb_auth()` and never trust ids from the body for ownership.

### 2.6 Mutation protocol (concurrency rules)

SQLite serialises writers, but handlers still read-then-write, so every mutating endpoint follows these rules:

1. **Ticks first, outside the transaction.** The handler calls `rb_demo_tick($id)` and `rb_expire_tick($id)` before anything else; each opens its own
   short `rb_tx` **only when a step is actually due** (a read that finds nothing due never writes).
2. **One `rb_tx` per request** containing every read used for validation (`rb_ride_load($id, false)`, caps, counts), every state check, every write and the
   custody event. Response bodies are built after commit from a fresh read.
3. **Guarded updates.** Each status-changing statement carries its precondition: `UPDATE rides SET ... WHERE id=? AND status=? [AND driver_id=?]` and the handler
   checks `rowCount()==1`; otherwise it re-reads inside the transaction and answers the `409` that matches the state it found. This makes cancel-vs-complete,
   deliver-vs-hand-off-accept (custody changes between the PIN check and the write), accept-vs-accept and accept-vs-account-deletion deterministic: exactly one wins.
4. **Caps are counted inside the same transaction as the insert**: 5 open rides (demo 3), vehicles (5; demo 3), fuel logs (2000; demo 50), upcoming jobs (10), and one
   open Payment per ride (a partial unique index backs it).
5. **UNIQUE collisions are `409`, never `500`**: `users.email` ("An account with that email already exists"), `ratings(ride_id, rater_id)` ("You already rated this ride"),
   `ride_legs(ride_id, seq)` ("The ride just changed. Please retry."), the open-Payment index (the existing Payment is returned).
6. Account deletion and role switches re-check live jobs inside their own transaction.
7. Locks: `busy_timeout=5000`; a lock timeout is `503 {"detail":"Busy, retry"}`, not `500`.

### 2.7 Client identity and rate-limit keys

- `rb_client_ip()` = `$_SERVER['REMOTE_ADDR']` unless `trust_proxy` is true. With `trust_proxy`, take `X-Forwarded-For`, split on commas, trim, and use the entry
  that is `trust_proxy_hops` positions **from the right** (hops=1 is the last entry, the one appended by the nearest trusted proxy; entries further left are
  client-controlled and are ignored). The chosen value must pass `FILTER_VALIDATE_IP`; if the header is missing, too short or invalid, fall back to `REMOTE_ADDR`.
  `X-Forwarded-Proto` is honoured only under the same switch.
- `rb_ip_key()`: IPv4 as is; IPv6 reduced to its /64 prefix (the first four groups after expansion) so rotating addresses inside one /64 does not escape a limit.
- Limiter keys are hashes (`rb_ip_hash`), so raw IPs are never stored. Account-scoped limiters use the user id or `sha256(lower(email))`, which also defeats distributed
  guessing against one account and CGNAT neighbours locking each other out of unrelated accounts.
- Site-wide breaker `auth_global` (120 attempts per minute across login, signup and password checks) protects shared-host CPU from the cost of argon2id; the
  availability trade-off (an attacker can make logins answer 429 for a minute) is accepted and documented, and demo login is outside it.
- Operators verify the proxy setup with the post-deploy check in 9.5 before turning `trust_proxy` on.

## 3. SQLite schema (created in `schema.php`; version stored in `meta`)

All timestamps are integer epoch seconds (UTC). Text columns are NOT NULL with `''` defaults unless noted.

```sql
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);   -- schema_version=2, last_housekeeping, demo_seed_version
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'rider' CHECK (role IN ('rider','driver','both')),
  default_payment_method TEXT NOT NULL DEFAULT 'cash',
  rating REAL NOT NULL DEFAULT 5.0, rating_sum INTEGER NOT NULL DEFAULT 0, rating_count INTEGER NOT NULL DEFAULT 0,
  avatar_color TEXT NOT NULL DEFAULT '#5B8DEF',
  is_online INTEGER NOT NULL DEFAULT 0,
  current_lat REAL, current_lng REAL, position_at INTEGER,           -- NULL = unknown; cleared when going offline
  hourly_rate REAL NOT NULL DEFAULT 45.0,                            -- 30..100
  tokens_valid_after INTEGER NOT NULL DEFAULT 0,                     -- token revocation (API 1.2)
  is_demo INTEGER NOT NULL DEFAULT 0, demo_slot INTEGER,             -- slot 1..5 simulated drivers, 0 = "Demo Sender"; NULL for real and throwaway accounts
  demo_pair TEXT NOT NULL DEFAULT '',                                 -- '' = real; 16 hex = throwaway demo partition
  expires_at INTEGER,                                                 -- throwaway demo accounts only (created_at + 86400)
  deleted_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX idx_users_online ON users(is_online, role);
CREATE INDEX idx_users_pair ON users(demo_pair);

CREATE TABLE vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id),
  make TEXT NOT NULL, model TEXT NOT NULL, year INTEGER NOT NULL DEFAULT 2020, color TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '', seats INTEGER NOT NULL DEFAULT 4,
  tier TEXT NOT NULL DEFAULT 'standard' CHECK (tier IN ('standard','xl','lux','cargo')),
  is_default INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX idx_vehicles_driver ON vehicles(driver_id);

CREATE TABLE rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id INTEGER NOT NULL REFERENCES users(id),
  driver_id INTEGER REFERENCES users(id),                 -- current custodian
  preferred_driver_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'ride' CHECK (kind IN ('ride','delivery','freight')),
  mode TEXT NOT NULL DEFAULT 'dropoff' CHECK (mode IN ('dropoff','hourly')),
  tier TEXT NOT NULL DEFAULT 'standard' CHECK (tier IN ('standard','xl','lux','cargo')),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','accepted','arriving','in_progress','completed','cancelled')),
  pickup_address TEXT NOT NULL, pickup_lat REAL NOT NULL DEFAULT 37.7749, pickup_lng REAL NOT NULL DEFAULT -122.4194,
  dropoff_address TEXT NOT NULL DEFAULT '', dropoff_lat REAL NOT NULL DEFAULT 0, dropoff_lng REAL NOT NULL DEFAULT 0,
  stops_json TEXT NOT NULL DEFAULT '[]', stops_done INTEGER NOT NULL DEFAULT 0, preferences_json TEXT NOT NULL DEFAULT '[]',
  scheduled_time TEXT NOT NULL DEFAULT '', scheduled_at INTEGER,       -- echo string + parsed epoch
  duration_hours REAL NOT NULL DEFAULT 0, hourly_rate REAL NOT NULL DEFAULT 0,   -- rate frozen at creation (before the tier multiplier)
  distance_miles REAL NOT NULL DEFAULT 0, distance_source TEXT NOT NULL DEFAULT '', est_minutes INTEGER NOT NULL DEFAULT 0,
  passengers INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '',
  item_desc TEXT NOT NULL DEFAULT '', item_size TEXT NOT NULL DEFAULT '', recipient_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '', handoff_instructions TEXT NOT NULL DEFAULT '',
  leave_with TEXT NOT NULL DEFAULT '', relay INTEGER NOT NULL DEFAULT 0,
  consent INTEGER NOT NULL DEFAULT 0, share_phone INTEGER NOT NULL DEFAULT 0,
  share_contact_name TEXT NOT NULL DEFAULT '', share_contact_phone TEXT NOT NULL DEFAULT '',
  pickup_pin TEXT, delivery_pin TEXT,                                    -- NULL after completion/cancel (purged); delivery_pin NULL for door deliveries
  share_token TEXT NOT NULL UNIQUE,
  handoff_open INTEGER NOT NULL DEFAULT 0, handoff_pin TEXT, handoff_meet_address TEXT NOT NULL DEFAULT '',
  handoff_note TEXT NOT NULL DEFAULT '', handoff_offered_at INTEGER, handoff_offered_by INTEGER,
  proof_file TEXT, proof_bytes INTEGER NOT NULL DEFAULT 0, flag TEXT,
  fare_estimate REAL NOT NULL DEFAULT 0, final_fare REAL NOT NULL DEFAULT 0, tip REAL NOT NULL DEFAULT 0,   -- tip = charged tip only
  fare_json TEXT NOT NULL DEFAULT '{}',                                   -- Quote object frozen at creation (updated by extend/stops)
  payment_method TEXT NOT NULL DEFAULT 'cash',
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed')),
  payment_reference TEXT NOT NULL DEFAULT '',                             -- '' | reported | demo | cash | driver-confirmed | stripe (reported = the rider's "I paid", still unpaid)
  demo_pair TEXT NOT NULL DEFAULT '',                                     -- copied from the rider; the partition key
  synthetic INTEGER NOT NULL DEFAULT 0,                                    -- 1 = simulated request created by the demo market (6.5)
  demo_driver_id INTEGER, demo_dispatch_at INTEGER, demo_go INTEGER, demo_t0 INTEGER,   -- auto-dispatch bookkeeping (6.4)
  queued_at INTEGER NOT NULL,                                             -- created_at, reset when a driver cancel re-queues the ride
  activity_at INTEGER NOT NULL,                                           -- last driver-side progress (accept, arriving, started/pickup, hand-off accepted, exception, stop_reached)
  end_requested_at INTEGER,                                               -- rider asked to end an hourly hire
  created_at INTEGER NOT NULL, accepted_at INTEGER, started_at INTEGER, completed_at INTEGER,
  cancelled_at INTEGER, updated_at INTEGER NOT NULL);
CREATE INDEX idx_rides_status ON rides(status, queued_at);
CREATE INDEX idx_rides_pair ON rides(demo_pair, status, queued_at);
CREATE INDEX idx_rides_rider ON rides(rider_id, created_at);
CREATE INDEX idx_rides_driver ON rides(driver_id);

CREATE TABLE ride_legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id), seq INTEGER NOT NULL CHECK (seq IN (1,2)),
  driver_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','handed_off','completed','cancelled')),
  from_address TEXT NOT NULL DEFAULT '', to_address TEXT NOT NULL DEFAULT '',
  vehicle_json TEXT NOT NULL DEFAULT 'null',                             -- Vehicle snapshot taken when the leg starts
  started_at INTEGER NOT NULL, ended_at INTEGER, UNIQUE (ride_id, seq));
CREATE INDEX idx_legs_driver ON ride_legs(driver_id);

CREATE TABLE custody_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id), ts INTEGER NOT NULL,
  type TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT 'system', note TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0);
CREATE INDEX idx_events_ride ON custody_events(ride_id, id);

CREATE TABLE ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id),
  rater_id INTEGER NOT NULL REFERENCES users(id), ratee_id INTEGER NOT NULL REFERENCES users(id),
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), tip REAL NOT NULL DEFAULT 0, tip_charged INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (ride_id, rater_id));

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id),
  user_id INTEGER NOT NULL REFERENCES users(id), amount REAL NOT NULL, cents INTEGER NOT NULL DEFAULT 0, method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),   -- failed = replaced by a method switch
  reference TEXT NOT NULL DEFAULT '', provider_ref TEXT NOT NULL DEFAULT '', checkout_url TEXT NOT NULL DEFAULT '',   -- provider_ref = Stripe session id; neither is ever listed in history
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX idx_payments_user ON payments(user_id, created_at);
CREATE UNIQUE INDEX uq_payments_open ON payments(ride_id) WHERE status IN ('pending','paid');

CREATE TABLE fuel_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
  gallons REAL NOT NULL, price_per_gallon REAL NOT NULL, total REAL NOT NULL, odometer INTEGER,
  station TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX idx_fuel_driver ON fuel_logs(driver_id, date);

CREATE TABLE rate_limits (bucket TEXT NOT NULL, k TEXT NOT NULL, window_start INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, k, window_start));
CREATE TABLE pin_attempts (ride_id INTEGER NOT NULL, scope TEXT NOT NULL, user_id INTEGER NOT NULL,   -- user_id 0 = per-ride row (lifetime / per-offer total)
  fails INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (ride_id, scope, user_id));
```
Rate limit windows are fixed: `window_start = floor(now/window)*window`; `Retry-After = window_start + window - now`.

**Housekeeping** (`rb_housekeeping()`) is deterministic, not random: after sending a response, a request runs it when
`meta.last_housekeeping` is older than 3600 s, taken with a guarded `UPDATE meta SET v=? WHERE k='last_housekeeping' AND CAST(v AS INTEGER) < ?` (the request
whose update changes one row does the work; others skip). It deletes `rate_limits` older than 2 days; `pin_attempts` of finished rides 2 days after they finished (rows of live
rides are kept, because the lifetime caps must survive); proof files 30 days after `completed_at` (24 hours for demo pairs) and nulls `proof_file`; marks drivers
with `position_at` older than 1 hour offline and clears their coordinates; runs `rb_expire_sweep()` (stale rides, 4.5) and `rb_demo_purge_pairs()` (6.2, a pair is deleted
with every user, ride, leg, event, rating, payment, fuel log, vehicle, attempt row and proof file once the last account of that pair has expired).

## 4. State machines

### 4.1 Ride status (server enforced)

| From | To | Endpoint | Who | Notes |
|------|----|----------|-----|-------|
| requested | accepted | `/accept` | eligible driver (4.6) | guarded `UPDATE ... WHERE status='requested'`, one winner |
| accepted | arriving | `/status` | assigned driver | all kinds; not before `scheduled_at - 60 min` (4.7) |
| arriving | in_progress | `/status` | assigned driver | `ride`, `freight` only; not before `scheduled_at - 15 min` |
| arriving | in_progress | `/pickup` (PIN) | assigned driver | `delivery` only; same gate |
| in_progress | completed | `/status` | assigned driver | `ride`, `freight` only; at least 30 s after `started_at` |
| in_progress | completed | `/deliver` (PIN, or photo for door) | current custodian | `delivery` only |
| in_progress | completed | system | hourly overrun, or rider-ended hire | 4.5 |
| requested, accepted, arriving | cancelled | `/cancel`, `/status` | rider | |
| accepted, arriving | requested | `/cancel`, `/status` | assigned driver | **re-queue**: `driver_id` NULL, leg deleted, `preferred_driver_id` NULL, `accepted_at` NULL, `queued_at = now`, event `driver_cancelled`; that driver cannot take the ride again; counts toward the `driver_cancel` quota |
| in_progress | cancelled | `/cancel`, `/status` | assigned driver | |
| in_progress | cancelled | `/cancel`, `/status` | rider, only when stale or flagged (4.5) | |
| requested, accepted, arriving, in_progress | cancelled | system | expiry (4.5) | |
| completed, cancelled | anything | - | - | `409` |

Side effects on every transition: custody event, `updated_at`; driver-side progress events also set `activity_at` (hand-off offers and withdrawals do not, so offering and withdrawing in a loop cannot keep a job alive). On completion: `final_fare` (5.4) and cash auto-paid; on completion/cancel
`pickup_pin`/`delivery_pin`/`handoff_pin` set NULL, `handoff_open=0`. A cancelled ride is never charged (`final_fare` stays 0, `/pay` is `409`). A rider with 5 open rides
(demo 3) cannot create another.

### 4.2 Legs and hand-off (relay deliveries)

A ride has **at most two legs**: relay allows exactly one hand-off, so the price needs no uplift and a driver pair cannot lengthen the chain. `ride_legs` row 1 is created at accept with a
vehicle snapshot. `handoff/offer` sets `handoff_open=1`, a fresh `handoff_pin` (different from the pickup and delivery PINs), meet address, note, `handoff_offered_by`, and calls
`rb_pin_guard_clear(ride, 'handoff')`. `handoff/accept` (one `rb_tx`, guarded update `WHERE id=? AND handoff_open=1 AND driver_id=<offerer> AND status='in_progress'`): verify the PIN,
set the old leg `handed_off` (`to_address` = meet address, `ended_at`), insert leg 2 (`from_address` = meet address, `to_address` = drop-off, vehicle snapshot), set `rides.driver_id`,
clear the offer fields. `handoff/cancel` and `deliver` also clear the offer; 30 wrong tries on one offer withdraw it (4.4). The accepter must satisfy the eligibility rules of 4.6
(live, serving vehicle, same partition, no other live job). A hand-off needs no extra consent because the relay option and its fee were chosen at booking.

### 4.3 Payment status

`pending -> paid` only for a Payment; the ride's `payment_status` mirrors its open Payment. Cash: paid at completion. Simulated (demo): paid at `/pay`. Handles: paid at `/pay/confirm`
(`reported`, then `driver-confirmed` when a driver of the trip taps "I received the payment"; only then is it paid and counted as earnings). Stripe: paid at verified `/pay/confirm`. `failed` is used only for a pending Payment replaced when the rider switches method; one pending-or-paid Payment per ride at a time.

### 4.4 PIN guard

Scopes `pickup`, `handoff`, `deliver`. Order of checks: PIN format (not counted) -> lifetime lock (`423`) -> user lock (`429`) -> compare with `hash_equals` -> record.

- **Per user** `(ride, scope, user)`: a fixed 15-minute window opens at the first wrong try; the 5th wrong PIN inside a window locks that user for 10 minutes and **resets the counter to 0 when the lock starts**
  (so it is clean again when the lock ends; a window that ages out also resets). A correct PIN resets the counter. "N attempts left" = `5 - fails` in the current window.
- **Per ride and scope** `(ride, scope, 0)` counts wrong tries by everyone, but there is **no all-user lock** (that would let a few throwaway accounts block the real accepter):
  - `pickup` and `deliver`: **lifetime cap of 25** wrong tries; the 26th attempt is `423` until the rider calls `POST /rides/{id}/pins/rotate`, which issues a new PIN and deletes the scope's rows.
  - `handoff`: **per-offer cap of 30** wrong tries across all drivers; at 30 the offer is withdrawn automatically (event `handoff_cancelled`, note "Too many wrong PIN attempts") and the custodian must offer again.
    Rows for scope `handoff` are cleared whenever an offer is created, withdrawn or accepted, so a re-issued PIN never inherits old failures.
- Pickup, delivery and hand-off PINs of one ride are always different (re-draw until distinct). `leave_with=door` deliveries have no delivery PIN and no `deliver` scope guard.
- Callers of `handoff/accept` must already be eligible (live, with a serving vehicle), which limits how many throwaway accounts can reach the guess endpoint at all. A dishonest custodian
  gets at most 25 tries over the whole life of a delivery (0.25 % of the PIN space) before the rider is asked to rotate.

### 4.5 Expiry and recovery (no ride is stuck forever)

`rb_expire_tick($id)` evaluates these rules for one ride inside its own `rb_tx` (guarded by the status it read), lazily on every ride read and mutation, for up to 10 due rides
on list endpoints (pre-filtered by SQL on status and the cheapest threshold), and for up to 200 rides per hour in housekeeping. Closures are system actions: `actor_role='system'`, `actor_id` NULL,
they use the same helpers as normal completion/cancel (legs, PIN purge, cash auto-pay) and set `flag` where noted.

| Condition | Action | Event note |
|-----------|--------|------------|
| `requested`, unscheduled, `now > queued_at + 1800` | `cancelled` | "No driver found" |
| `requested`, scheduled, `now > scheduled_at + 1800` | `cancelled` | "No driver found" |
| `accepted`/`arriving`, `now > max(activity_at, scheduled_at or 0) + 10800` | `cancelled`, flag | "Driver did not start the trip" |
| `in_progress`, `ride`/`freight` dropoff, `now > activity_at + 43200` | `cancelled`, flag | "Auto-closed: no activity" |
| `in_progress`, `delivery`, `now > activity_at + 172800` | `cancelled`, flag | "Auto-closed: no activity" |
| `in_progress`, hourly, `now > started_at + duration_hours*3600 + 10800` | `completed` as of `started_at + duration_hours*3600` (billed at the booked hours) | "Auto-completed after the booked time" |
| `in_progress`, hourly, `end_requested_at` set and `now > end_requested_at + 1800` | `completed` as of `end_requested_at` (billed by time used, 5.4) | "Hire ended by rider" |

**Rider cancel of an `in_progress` ride** is allowed when (a) `now > activity_at + 3600` **and** the custodian is not live for the last 900 s (`position_at` older than 900 s, offline or deleted), or (b) the custodian has logged an
`exception` event on the ride (any kind; a rider's own `report` never unlocks cancellation). Heartbeats prove presence, so an active driver cannot be dropped by a rider, and a vanished one can be. Rider-authored events (`created`, `extended`, `stop_added`, `reported`, `pins_rotated`)
do not touch `activity_at`.

**Account deletion never depends on another party**: the stale rules above close any ride within two days at the latest (a 24 h hire plus 3 h, a delivery after 48 h idle) and the explicit `cancel_active` path (API 3.2) closes everything at once.

### 4.6 Driver eligibility and vehicle gates

`rb_driver_can_take($user, $ride, $mode)` is the single implementation used by `/rides/available`, `/rides/handoffs`, `GET /rides/{id}` (browse view), `accept`, `handoff/accept` and the demo market.
`$mode` is `browse` (rules 1-5) or `accept` (all rules). A failure in `browse` means "not visible" (404 or omitted from lists); in `accept` the listed `409`/`429`.

1. **Partition**: `ride.demo_pair == user.demo_pair`; simulated demo drivers are exempt (they serve every partition).
2. **Role and party**: the user is a driver, is not the rider, and (hand-off) is not the current custodian.
3. **Live**: `rb_driver_live($user)` (API 1.7). Message "Go online to accept jobs".
4. **Serving vehicle**: the user owns a vehicle whose tier serves the ride tier and (rides) `seats >= passengers + 1`. Messages "Add a vehicle before accepting jobs" / "Your vehicle does not match this job".
5. **Reservation window**: a ride with `preferred_driver_id` is visible only to that driver while `now < created_at + 120`.
6. *(accept)* the user has not cancelled this ride before (a `driver_cancelled` event by the same actor): "You cancelled this ride earlier".
7. *(accept)* **Live-job cap**: at most one live job, where *live* = the user is custodian, status accepted/arriving/in_progress and the ride is not `upcoming` (4.7): "Finish your current job first". Upcoming jobs are capped at 10: "Too many upcoming jobs".
8. *(accept)* `driver_cancel` quota not exceeded (429).

| Ride tier | Vehicle tiers that serve it |
|-----------|-----------------------------|
| standard | standard, xl, lux |
| xl | xl, lux |
| lux | lux |
| cargo | cargo (cargo vehicles serve only cargo) |

Vehicle choice at accept: `vehicle_id` from the body if it belongs to the driver and serves the ride; else the default vehicle if it serves; else the lowest-id vehicle that serves. The chosen vehicle is
copied into the leg's `vehicle_json` and `ride.driver.vehicle` is read from the snapshot, never from the driver's current default. Vehicles referenced by a live leg cannot be deleted (409).
Passenger capacity per tier at booking: standard 3, xl 5, lux 3; freight and delivery carry none.

### 4.7 Scheduled rides

`scheduled_at` is the parsed epoch of `scheduled_time` (min now+15 min, max now+30 days). An accepted ride is `upcoming` while `scheduled_at - now > 3600`; upcoming jobs do not count as live (so they do not
block the driver's other work, a role switch or deletion; role switch to rider and account deletion **release** them back to `requested`). Gates for the assigned driver (not the system clock): `arriving`
only from `scheduled_at - 3600`, `in_progress`/pickup only from `scheduled_at - 900` (`409 "Too early for this scheduled trip"`); `demo_go` (6.4) lifts both for one ride. Unaccepted scheduled rides expire at
`scheduled_at + 1800` (4.5); accepted-but-unstarted ones 3 h after `max(activity_at, scheduled_at)`.

## 5. Pricing and money

### 5.1 Constants

`BOOKING_FEE=2.50`, `MIN_FARE=7.00`, `SERVICE_FEE_RATE=0.15`, `BASE_HOURLY=45.00`, `STOP_FEE=1.50`, `RELAY_LEG_FEE=2.00`, `ROAD_FACTOR=1.25`,
`SIZE_FEE={small:0,medium:3,large:8}`, average speed 22 mph, `MIN_HOURLY_BILL=1.0` h, `MIN_TRIP_SECONDS=30`.

| Tier | base | per_mile | per_min | hourly_mult |
|------|------|----------|---------|-------------|
| standard | 2.50 | 1.40 | 0.30 | 1.00 |
| xl | 4.00 | 2.10 | 0.45 | 1.35 |
| lux | 7.00 | 3.40 | 0.70 | 1.80 |
| cargo | 5.00 | 2.00 | 0.40 | 1.50 |

`round2(x)` = PHP `round($x, 2)` (half away from zero). `est_minutes` uses PHP `round()` to an int.

### 5.2 Distance and dropoff mode

**Where the distance comes from** (PoC: no geocoder, so typed addresses are never matched to coordinates):

```
both coordinate pairs known (client sent pickup_lat+pickup_lng, and dropoff_lat/lng are non-zero):
    distance = round(haversine(pickup, dropoff) * ROAD_FACTOR, 1)       -- client distance_miles is ignored
    distance > 500  -> 422 "Trip is too long" (field dropoff_address);  distance_source = "coordinates"
otherwise:
    distance = round(client distance_miles, 1), required, 0.5 <= distance <= 500 (else 422, field distance_miles);  distance_source = "estimate"
```
The rounded value is what every formula below uses and what is reported as `distance_miles`. A rider can still type a short estimate for a long trip; that is a PoC limitation, mitigated because drivers
see the distance and fare before accepting. The UI offers quick-pick places with coordinates (5.10) so most trips are priced from coordinates, labels the stepper "Estimated distance", and labels fares as estimates.

```
minutes   = max(distance / 22 * 60, 3.0)
dist_chg  = round2(distance * per_mile)
time_chg  = round2(minutes * per_min)
subtotal  = base + dist_chg + time_chg
floorTot  = max(subtotal + BOOKING_FEE, MIN_FARE)
min_adj   = round2(floorTot - (subtotal + BOOKING_FEE))          -- 0 unless the minimum applied
stop_chg  = round2(stops * STOP_FEE)                              -- added after the minimum (ride and freight)
size_chg  = delivery ? SIZE_FEE[item_size] : 0
relay_chg = delivery && relay ? RELAY_LEG_FEE * 1 : 0            -- planned legs = 2, so one leg beyond the first
total     = round2(floorTot + stop_chg + size_chg + relay_chg)
```

### 5.3 Hourly mode

```
hours = max(duration_hours, 1.0);  rate = round2(hourly_rate * hourly_mult)
time_chg = round2(rate * hours);   stop_chg = round2(stops * 1.50)
total = round2(time_chg + stop_chg + BOOKING_FEE)                 -- this is fare_estimate: the MAXIMUM the hire can bill
```
`hourly_rate` is 45.00 for everyone, or the preferred driver's own rate (30-100, never a client value) when `preferred_driver_id` is set; the rate is frozen in `rides.hourly_rate` at creation. If a different driver accepts later
the fare is **not** re-priced (drivers see it before accepting, and the clamp keeps it between 30 and 100). `extend` adds hours at the frozen rate; `stops` adds 1.50 each.

### 5.4 Final fare

- **Single trips (`mode=dropoff`, every kind)**: `final_fare = fare_estimate` (including any `stops` added after booking). Relay deliveries have at most 2 legs, so there is no uplift; a relay that never handed off still pays the estimate.
- **Hourly hires** are billed by time used, never above the booking: with `elapsed = completed_at - started_at` (seconds) and `booked = duration_hours`:
  `billed_hours = min(booked, max(1.0, ceil(elapsed / 1800) / 2))`; `final_fare = round2(round2(rate * billed_hours) + stop_chg + BOOKING_FEE)` (always `<= fare_estimate`).
  So finishing a 12 h booking in two minutes bills one hour, a rider who stops early pays for the time used rounded up to the next half hour (minimum 1 h), and a hire that runs the full time pays the booking. There is no overtime in v1: the
  rider adds hours with `extend` before they run out. The receipt replaces the `hourly` line with `hourly_actual` ("Hire time (1.5 h billed of 3 h booked)").
- **Cancelled** (by anyone, including expiry): `final_fare = 0.0`, nothing is payable, nothing counts as earnings. The UI says "Cancelled trips are not charged in this version."
- Earnings split a relay delivery's fare equally between its two legs. This is a documented simplification (it does not weigh distance driven).

### 5.5 Tips, payment amount, availability

- A tip (0-100) is entered with the rating. It becomes the ride's charged `tip` **only if no Payment exists yet** (`tip_charged: true`). Once a Payment is pending or paid, a later tip is stored on the rating row with `tip_charged:false`, does not change the
  amount, is excluded from `take_home` and is shown as "Tip recorded - settle directly with your driver" (and counted in the driver's `unsettled_tips`).
- `/pay` computes `cents = round(round2(final_fare + tip) * 100)` **once**, stores `amount`, `cents` and (Stripe) the session id and checkout URL on the Payment row, and everything afterwards (second `/pay`, `/pay/confirm`) uses those stored values. A second call returns the same pending Payment.
- `/pay {method}` switches the method while no Payment is `paid`: the pending Payment becomes `failed`, a Stripe session of it is expired best-effort, and a new Payment is created. Cash switches mark the ride paid at once (`reference:"cash"`, trust-based like handles).
- Method availability: `cash` always enabled. **While demo is on every other method is simulated** (never enabled) whatever the config holds. With demo off: `cashapp|venmo|paypal|zelle` enabled iff the handle is valid, `stripe` iff `stripe_secret` starts with `sk_`.
  `selectable = enabled || demo`. `users.default_payment_method` defaults to `cash`; at ride creation an omitted method uses the stored default and falls back to `cash` when that default is unavailable.
- Deeplinks (handle with a leading `$` or `@` stripped first; the note is `RideshareB #<id>` URL-encoded): Cash App `https://cash.app/$<handle>/<amount>`, Venmo `https://venmo.com/<handle>?txn=pay&amount=<amount>&note=<note>`,
  PayPal `https://paypal.me/<handle>/<amount>`, Zelle none (instructions only). `amount` is formatted with 2 decimals. Payment `reference` values: `demo`, `cash`, `reported`, `driver-confirmed`, `stripe`; drivers' UIs label `cash` as unverified and offer "I received the payment" for `reported` or unpaid handle payments.
- Exact demo copy, used everywhere (ribbon, pay result, wallet, `instructions`): **"Demo - no money moves"**. Method notes in the list: "Demo - simulated".

### 5.6 Stripe Checkout (written for review, tested against a fake server; only when demo is off)

`rb_stripe_build_session_request(array $ride, int $cents, array $cfg): array` is pure and returns `{url, headers, body}`:
`POST {stripe_api_base}/v1/checkout/sessions`, headers `Authorization: Bearer <secret>`, `Content-Type: application/x-www-form-urlencoded`,
`Idempotency-Key: rb-ride-<id>-<cents>`; body (`http_build_query`, `PHP_QUERY_RFC3986`): `mode=payment`,
`line_items[0][price_data][currency]=usd`, `line_items[0][price_data][unit_amount]=<cents>`,
`line_items[0][price_data][product_data][name]=RideshareB trip #<id>`, `line_items[0][quantity]=1`, `client_reference_id=<id>`,
`metadata[ride_id]=<id>`, `success_url=<public_url>/?paid=<id>&session_id={CHECKOUT_SESSION_ID}`, `cancel_url=<public_url>/?pay_cancelled=<id>`.
The executor uses `curl` (connect timeout 5 s, total 15 s, TLS verification on, redirects off). Response `id` and `url` are returned as `session_id` and `checkout_url` and stored on the Payment row (with `cents`).
Confirmation: `GET {base}/v1/checkout/sessions/<id>` with the same header; requires `payment_status=="paid"`, `client_reference_id==<ride id>`, `currency=="usd"`, `amount_total==<stored cents>` and the session id equal to the stored one;
**cents are never recomputed** at confirm. Non-2xx or curl failure => 502. The frontend, on loading with `?paid=<id>&session_id=cs_...` and a signed-in user, calls `/pay/confirm` once and strips the query; if the namespaced token
is missing it falls back to the un-namespaced token (8.2).

### 5.7 Area rule (`rb_area`: browse view, public tracking, 7-day reduction, account deletion)

1. Trim, collapse spaces. 2. If the address has a comma: take the text after the first comma, split on commas, drop leading segments that match
`^(apt|apartment|unit|suite|ste|floor|fl|room|rm)\b` or start with `#`, re-join with `, `. 3. Otherwise take the words, remove words containing a digit,
keep the first 3. 4. If the result is empty return `Nearby`. 5. Cut to 60 characters.
Examples: `500 Mission St, San Francisco, CA` -> `San Francisco, CA`; `123 Market St, Apt 4, San Francisco, CA` -> `San Francisco, CA`;
`1600 Pine Street Suite 5` -> `Pine Street Suite`; `Union Square Garage` -> `Union Square Garage`; `12345` -> `Nearby`.
`rb_short_name("Dana Kim")` = `Dana K.`; one-word names stay as is. `rb_first_name` = first word. Coordinates in coarse views are rounded to 2 decimals (browse) or 3 (nearby drivers).

### 5.8 Worked vectors (both the PHP tests and the UI use these)

| Input | Result |
|-------|--------|
| ride standard dropoff 4.5 mi | est 12 min, distance 6.30, time 3.68, **total 14.98** |
| ride xl dropoff 10 mi | est 27, distance 21.00, time 12.27, **39.77** |
| ride lux dropoff 12.5 mi | est 34, distance 42.50, time 23.86, **75.86** |
| ride standard dropoff 0.5 mi | min fare applies: min_fare_adjustment 0.40, **7.00** |
| ride standard dropoff 4.5 mi, 2 stops | 14.98 + 3.00 = **17.98** |
| ride standard, Ferry Building (37.7955,-122.3937) to SFO (37.6213,-122.3790) by coordinates | haversine 12.06 mi x 1.25 = **15.1 mi**, est 41, distance 21.14, time 12.35, **38.49** (`distance_source` "coordinates") |
| freight cargo dropoff 20 mi | est 55, distance 40.00, time 21.82, **69.32** |
| delivery cargo 8 mi medium | distance 16.00, time 8.73, size 3.00, **35.23** |
| delivery standard 6 mi small relay | distance 8.40, time 4.91, relay 2.00, **20.31** |
| delivery standard 3.2 mi large relay | distance 4.48, time 2.62, size 8.00, relay 2.00, **22.10** |
| hourly standard 2 h, 0 stops | rate 45.00, time 90.00, **92.50** |
| hourly xl 3 h, 2 stops | rate 60.75, time 182.25, stops 3.00, **187.75** |
| hourly cargo 2.5 h, 1 stop | rate 67.50, time 168.75, stops 1.50, **172.75** |
| hourly lux 1.5 h | rate 81.00, time 121.50, **124.00** |
| hourly xl booked 3 h, 0 stops, 80 min used | estimate 184.75; billed 1.5 h: time 91.13, **final 93.63** |
| hourly xl booked 3 h, 0 stops, 5 min used | billed 1.0 h: time 60.75, **final 63.25** |
| hourly xl booked 3 h, used 3 h 10 min | capped at booked: **final 184.75** |

`duration_hours` below 1 (or off the 0.5 grid) is rejected by both quote and create, so `max(duration_hours, 1.0)` in 5.3 is only a guard.

### 5.9 Preference catalogue (server-validated keys, stored as keys in `preferences_json`)

The server accepts up to **20** keys, only from the list for the ride's kind, and rejects (`422`, field `preferences`) an unknown key or two keys of one exclusive group (X). Labels are UI text; unknown legacy strings from old data are shown verbatim.
Preferences are requests, not guarantees (UI note). Drivers see them in the browse view.

| Group | Key | Label | Kinds |
|-------|-----|-------|-------|
| Conversation (X) | `chat` | Happy to chat | ride |
| | `quiet` | Quiet ride, please | ride |
| Music (X) | `music_ok` | Music is fine | ride |
| | `no_music` | No music | ride |
| Food and drink (X) | `food_ok` | I may bring a drink or snack | ride |
| | `no_food` | No food or drink in the car | ride |
| Smoking and vaping | `no_smoking` | No smoking or vaping | ride |
| Pets and service animals | `pet` | Travelling with a pet | ride |
| | `service_animal` | Travelling with a service animal | ride |
| Luggage and bags | `luggage` | Extra luggage | ride |
| | `bag_help` | Help with bags | ride |
| Accessibility | `wheelchair_vehicle` | Wheelchair-accessible vehicle | ride |
| | `step_free` | Step-free boarding help | ride |
| | `mobility_aid` | Folding wheelchair or walker to stow | ride |
| Climate (X) | `cool` | Keep it cool | ride |
| | `warm` | Keep it warm | ride |
| Child seat | `child_seat` | Child seat | ride |
| | `booster` | Booster seat | ride |
| Calls | `no_calls` | No phone calls during the ride | ride |
| Handling | `fragile` | Fragile | delivery, freight |
| | `keep_upright` | Keep upright | delivery, freight |
| | `stairs` | Stairs involved | delivery, freight |
| | `no_elevator` | No elevator | delivery, freight |
| | `help_load` | Driver helps load and unload | freight |

The booking UI remembers the rider's last ride selection in `localStorage` (`rb_prefs`, try/catch) as a convenience only.

### 5.10 Quick-pick places (frontend constant, `src/places.js`)

Bay Area landmarks with coordinates, so a trip between two picks is priced from coordinates (5.2): Ferry Building SF (37.7955, -122.3937), Union Square SF (37.7880, -122.4075), Oracle Park SF (37.7786, -122.3893),
Golden Gate Park (37.7726, -122.4598), Fisherman's Wharf (37.8080, -122.4177), SFO Airport (37.6213, -122.3790), Oakland Airport OAK (37.7126, -122.2197), Downtown Oakland (37.8044, -122.2712),
UC Berkeley Sather Gate (37.8695, -122.2588), Palo Alto Caltrain (37.4435, -122.1649), San Jose Diridon Station (37.3297, -121.9020), San Jose Airport SJC (37.3626, -121.9291).
Picking one fills the address field with `"<name>, <city>, CA"` and the coordinates; editing the text afterwards drops the coordinates (the field reverts to an "estimate"). "Use my location" fills the pickup
coordinates only. Recent addresses (the last five distinct pickup/drop-off addresses from `GET /rides`) are one-tap picks without coordinates.

## 6. Demo mode

### 6.1 What `demo=true` changes

`/health.demo=true` (UI ribbon "Demo"); on-demand seeding of the simulated accounts (6.2); `POST /demo/login` (throwaway accounts); **every non-cash payment method is simulated whatever the config holds** (so the
"Demo - no money moves" label is always true and real handles are never shown or charged); simulated drivers appear in `/rides/nearby` (anchored around the query point, 6.3); auto-dispatch (6.4); the demo market (6.5); `POST /rides/{id}/demo/advance`.
With `demo=false`: none of these; throwaway and simulated accounts (`is_demo=1`) cannot authenticate and are hidden everywhere, so a database that was once demo is safe to take live (housekeeping still purges expired
pairs); payment is real only for configured methods plus cash. Never ship placeholder payment handles; an unset handle simply means the method is not configured.

### 6.2 Accounts and isolation

**Simulated accounts** (never log in, `password_hash='!'`, seeded **on demand and idempotently**: `rb_demo_seed()` runs inside one `rb_tx` that checks each account by `demo_slot`, called by `/demo/login`, the dispatcher, `/rides/nearby` and
the market; the `meta.demo_seed_version` check is repeated inside the transaction so concurrent first requests cannot double-seed; nothing depends on the `users` table being empty, and an attacker registering a similar e-mail cannot capture a
simulated account because the accounts are found by `demo_slot`, never by e-mail):

| slot | name | email | tier | vehicle | base lat, lng | rate | rating (sum/count) |
|------|------|-------|------|---------|---------------|------|--------------------|
| 1 | Marcus Lee | marcus@demo.invalid | standard | Silver Toyota Camry 2022, DEMO-101, 4 seats | 37.7790, -122.4170 | 42 | 4.90 (98/20) |
| 2 | Priya Nair | priya@demo.invalid | xl | Black Honda CR-V 2023, DEMO-102, 6 | 37.7720, -122.4240 | 48 | 4.95 (99/20) |
| 3 | Diego Ramos | diego@demo.invalid | lux | White Tesla Model S 2024, DEMO-103, 4 | 37.7810, -122.4110 | 65 | 4.80 (96/20) |
| 4 | Tom Becker | tom@demo.invalid | cargo | White Ford Transit cargo van 2022, DEMO-104, 2 | 37.7755, -122.4280 | 50 | 4.70 (94/20) |
| 5 | Aisha Khan | aisha@demo.invalid | standard | Blue Hyundai Sonata 2021, DEMO-105, 4 | 37.7685, -122.4150 | 44 | 4.88 (122/25) |
| 0 | Demo Sender | sender@demo.invalid | (rider only) | - | - | - | 5.0 |

Slots 1-5: `role=driver`, `is_online=1`, `is_demo=1`, always live, avatar colours `#5B8DEF #22C55E #F59E0B #EC4899 #8B5CF6`; their `rating` aggregates are frozen (ratings given to them are stored but do not move the average).

**Throwaway accounts** are minted by `POST /demo/login {as, pair?}`: a new user per call with `is_demo=1`, `demo_slot` NULL, `demo_pair=<pair>`, `expires_at = now+86400`, name "Demo Rider"/"Demo Driver", e-mail `demo-<hex>@demo.invalid`, a random password nobody knows,
`role=both`, avatar colour from the slot palette, one green Kia Telluride 2023 xl `DEMO-200` 6 seats vehicle (default), offline. Tokens live 24 hours. The pair is the 16-hex partition id (server generated when omitted). There is **no shared fixed login account**, so two visitors never see each other's
rides, addresses, notes, fuel logs, vehicles or online state; each throwaway user has its own caps (3 open rides, 3 vehicles, 15 rides per day, 50 fuel logs).

**Partition rule (applies to every endpoint in API 1.6 and 4.6):** a ride is visible to, and acceptable by, a driver only when `ride.demo_pair == driver.demo_pair`; real users have `demo_pair=''`. So demo drivers only ever see rides of demo riders in their own pair (and synthetic requests of that pair), real drivers never see any demo ride, real riders
never see demo drivers, and `/rides/nearby` returns only same-partition drivers plus the simulated ones. Simulated drivers are the only accounts that cross partitions: auto-dispatch serves real riders too, so a real visitor can see a full flow.

**Blocked for demo accounts**: `PUT /auth/me` of `name`, `phone`, `role` (403), `DELETE /auth/me` (403; they expire), `POST /auth/logout-all` and `PUT /auth/password` (403), password login. Allowed: `hourly_rate`, `default_payment_method`, vehicles (up to 3), going online, every ride action.
**Expiry**: accounts stop authenticating at `expires_at`; housekeeping deletes a **pair** (users, rides, legs, events, ratings, payments, fuel logs, vehicles, attempts, proof files, synthetic rides) once its newest account has expired. Capacity: at most 300 live throwaway accounts (`503` above) and 20 mints per hour per client.
UI copy on every demo-facing surface: **"Demo - no money moves. Please do not enter real personal data."**

### 6.3 Positions

`rb_demo_position(driver, now, anchorLat, anchorLng)`: `lat = anchorLat + (base_lat - 37.7749) + 0.004*sin(2*pi*(now/120 + slot/5))`, `lng = anchorLng + (base_lng + 122.4194) + 0.004*cos(2*pi*(now/150 + slot/5))`, rounded to 5 decimals.
The simulated drivers are therefore always "near" whatever point the caller asks about: `/rides/nearby` uses the query `lat/lng` as the anchor (default SF centre), and `ride.driver.current_lat/lng` of a simulated driver uses the ride's pickup as anchor
(subject to API rule C). On a demo-controlled live ride the position moves linearly instead: accepted -> pickup point (reached at the arriving step), then pickup -> drop-off (reached at completion; unknown drop-off coordinates use pickup + 0.012, + 0.012).
The UI states "Demo drivers are simulated near your pickup."

### 6.4 Auto-dispatch, lazy timeline, fast-forward (no cron)

Every code path that reads a ride (`rb_ride_load` with ticks, list endpoints, `/track`, `/custody`, `/receipt`) first calls `rb_demo_tick($ride)` (lists: `rb_demo_tick_many`, at most 10 rides per call, one transaction, never a write when nothing is due),
and every mutating endpoint does too **before** its own transaction (2.6). `/rides/available` ticks only the `requested` rides it is about to return (max 10).

- **Dispatch time** (`rides.demo_dispatch_at`, set at creation and again at re-queue; `NULL` when `demo_autodispatch_seconds` is 0): `now + A`; if `preferred_driver_id` is a real (non-simulated) driver, `now + max(A, 120)`; else if **a human driver is live and eligible
  for this ride in its partition** (any non-simulated driver of the same `demo_pair`, live, serving vehicle, not the rider), `now + max(A, 60)` so a person in the driver view has time to accept. A preferred simulated driver is used directly. A ride accepted by a real or
  throwaway driver is never touched (`demo_driver_id` stays NULL). `POST /rides/{id}/demo/advance` sets `demo_dispatch_at = now` for a requested ride.
- On dispatch (`rb_tx`, status re-checked) a simulated driver is assigned: lowest `demo_slot` whose vehicle tier equals the ride tier, else the lowest slot that serves it (cargo => slot 4); leg 1 with the vehicle snapshot, event `accepted` (note `(demo driver)`, `accepted_at = dispatch_at`, not the read time).
- **Timeline** with `t0 = demo_go` when set, else `max(dispatch_at, scheduled_at or 0)`, and `s = demo_speed`: `arriving` at `t0+15/s`, `in_progress` at `t0+30/s` (deliveries: event `pickup_verified`, `verified:true`, note `(demo driver)`; others: `started`),
  relay deliveries: `handoff_offered` at `t0+50/s` (meet address `Midpoint hand-off point`) and `handoff_accepted` (second simulated driver, `verified:true`, leg 2) at `t0+52/s`; `completed` at `t0+75/s`
  (deliveries: event `delivered`, `verified:true` for recipient deliveries; for `leave_with=door` the simulated driver **attaches a bundled 64x64 PNG** from `rb_demo_proof_png()` so `has_proof` is true and the rider's proof viewer works, event `delivered` with `verified:false`, note `(demo driver)`;
  others: `completed`). Event timestamps are the scheduled instants, so a late read replays missed steps in order inside one `rb_tx`. Final fare, leg completion, cash auto-paid and PIN purge follow the real code path (same helpers). The simulated driver is exempt from the 30 s minimum and the schedule gates
  (the timeline is the clock). A demo hourly ride therefore bills the one-hour minimum (5.4); T-DEMO expects that value.
- **Fast-forward**: `POST /rides/{id}/demo/advance` also sets `demo_go = now` on an `accepted` or `arriving` ride (held by anyone): it lifts the schedule gates for that ride and, when a simulated driver holds it, starts the timeline now. The UI shows "Demo: send a simulated driver now" on a requested ride and "Demo: start this trip now" on a scheduled one.
- **Relay on tiers with a single simulated driver** (lux, cargo): the simulation skips the hand-off and finishes the delivery as one leg (a relay that never handed off still pays the estimate, 5.4).
- **Hand-off offered by a human driver** in a demo-mode ride: if no one accepts within `demo_handoff_accept_seconds` (30), the tick lets a simulated driver of the same or a serving tier accept (`handoff_accepted`, `verified:true`, note `(demo driver)`), so a lone tester can finish the relay from the driver side. A second human driver (another throwaway driver of the same pair, see 6.6) may accept first with the PIN.
- A rider cancelling in `requested/accepted/arriving` stops the timeline (the tick runs first, so a due step cannot be lost or applied after cancel). A driver cancel re-queues the ride and recomputes `demo_dispatch_at`.
- The tick acts only while `rides.demo_driver_id IS NOT NULL` and the current custodian is a simulated driver, plus the hand-off rule above.

### 6.5 Demo market (simulated open requests)

So that a driver view is never empty, `GET /rides/available` calls `rb_demo_market_fill($driver)` when demo is on and the caller is a non-simulated live driver with a serving vehicle: if fewer than 3 `requested` synthetic rides exist in the caller's partition and fewer than 6 were created there in the last hour,
it inserts the missing ones from rotating templates, rider = "Demo Sender", `synthetic=1`, `demo_pair` of the caller, `payment_method='cash'`, near the caller's last position (SF centre when unknown), no auto-dispatch:
(a) a `ride` scheduled for tomorrow 09:00; (b) a `delivery` without relay; (c) a `delivery` with relay; (d) a `freight` cargo job. Deliveries carry `handoff_instructions` "Demo - pickup PIN <pin>, delivery PIN <pin>" so the driver, who cannot see the Demo Sender's owner view, can type the PINs
(visible only after accepting, rule B). They expire like any request (4.5), are purged with their pair, and are labelled in the UI by `rider.is_demo` ("Demo Sender").

### 6.6 Solo test recipe (also in README and the `demo.html` caption)

1. Open `demo.html` (linked from the Auth page "Side-by-side demo", the Account page and README): left frame = rider, right frame = driver, **one shared pair** passed as `?pair=`; the page shows the pair and an "Add a second driver" link that opens `/?as=driver&pair=<pair>` in a new tab.
2. In the driver frame, go online (it has a vehicle). Its Requests list already shows up to three simulated requests. Book a ride or delivery in the rider frame: because a human driver is live, dispatch waits 60 s, so you can accept it yourself, or tap "Demo: send a simulated driver now".
3. Delivery: give the pickup PIN (rider frame PIN card) to the driver frame's PIN entry, later the delivery PIN. For a simulated delivery request the PINs are in its instructions.
4. Relay: as driver offer the hand-off; accept it in the second-driver tab with the PIN, or wait 30 s for a simulated driver.
5. Scheduled: book a ride for tomorrow, accept it in the driver frame, tap "Demo: start this trip now" in the rider frame, then step through it.

## 7. Security and privacy controls

### 7.1 Transport and headers

HTTPS is the host's job (Hostinger forces it; the app sets `Strict-Transport-Security` only when the request is HTTPS). Every API response: `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff`. The docroot `.htaccess` (9.4) adds for the SPA: `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; frame-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`
(the two Google Fonts hosts are allowed but unused: the app loads no external fonts), `Strict-Transport-Security` on HTTPS requests,
`Referrer-Policy: no-referrer` (tracking tokens live in the URL), `Permissions-Policy: geolocation=(self), camera=(self), microphone=()`, `X-Frame-Options: SAMEORIGIN`
(demo.html frames the app on the same origin). No CORS headers anywhere, no cookies: bearer tokens in a header make CSRF a non-issue. The strict CSP is also the main XSS mitigation for the `localStorage` token; revocation (`logout-all`, `PUT /auth/password`) limits what a stolen token is worth.

### 7.2 Input and storage

Every SQL statement is prepared; no string concatenation of input. Strings are validated as UTF-8, trimmed, control characters rejected (newline allowed in `notes`), length-capped as in API.md.
Passwords: `password_hash` (argon2id if `PASSWORD_ARGON2ID` is defined, else bcrypt cost 10), 8-72 bytes; unknown-email login verifies against a dummy hash to equalise timing; the per-email and global limiters run before the verify (2.7).
Tokens: parsed strictly, HMAC verified before decoding, integer-only payload, revocable (API 1.2). Wrong passwords on `DELETE /auth/me` and `PUT /auth/password` share the `pwcheck` limiter, so those endpoints are not a free guessing oracle.
Uploads: only the `deliver` data URL; MIME decided by `getimagesizefromstring` (jpeg/png), size cap 400 KB decoded, dimension caps, per-user (200 MB) and global quotas, random file name, extension from the detected type, never from client input.
Tokens, PINs and passwords never appear in logs. PINs come from `random_int`. `share_token` = `bin2hex(random_bytes(8))`. Production error text is generic; details go to `php-error.log`. Existence of a ride is never revealed to non-parties (`404`, API 1.3).

### 7.3 Account deletion (`DELETE /auth/me`)

After the password check (counted by `pwcheck`) and, unless `cancel_active` is set, the active-ride checks, **one `rb_tx`** (retried up to 3 times on a constraint error, never `500`) does:
- the user row becomes `name='Deleted user'`, `email='deleted-<id>-<8 hex>@deleted.invalid'` (random suffix, and signup rejects every `.invalid` domain, so the address can never be pre-registered), `phone=''`, `password_hash='!'`, `is_online=0`,
  `current_lat/lng/position_at=NULL`, `avatar_color='#5E6E80'`, `role='rider'`, `tokens_valid_after=now`, `deleted_at=now`; delete the user's vehicles, fuel logs and `pin_attempts`;
- `cancel_active`: close the user's live rides first as in API 3.2; always release the user's `upcoming` driver jobs to `requested`;
- for rides the user owned as rider: clear `notes`, `recipient_*`, `handoff_instructions`, `handoff_note`, `share_contact_*`, `flag`; set `item_desc='Item'`, `preferences_json='[]'`; replace `pickup_address`, `dropoff_address`, every stop address,
  `handoff_meet_address` and **`ride_legs.from_address/to_address`** by `rb_area(...)`; round **all** coordinates (pickup, drop-off, stops) to 2 decimals; null `pickup_pin/delivery_pin/handoff_pin`; replace `share_token` with a fresh random one (old links die);
  delete the proof file and null `proof_file`; blank all custody event notes of those rides; clear demo bookkeeping columns;
- for rides the user drove: blank notes of events they authored, replace the text of an exception `flag` they set by "Problem reported", blank the `plate` in the `vehicle_json` snapshots of their legs; the rider's data on those rides is untouched;
- `actor_name='Deleted user'` on the user's custody events, blank the `comment` of ratings the user wrote. Payments are kept (financial record) with `reference=''`. Tokens stop working because auth rejects `deleted_at IS NOT NULL` and `tokens_valid_after`.

### 7.4 Retention

PINs purged at completion/cancellation; proof photos deleted 30 days after completion (24 h for demo pairs); tracking links expire 14 days after completion/cancellation; rate-limit rows 2 days, `pin_attempts` of finished rides 2 days;
stale rides closed by expiry (4.5); drivers' coordinates exist only while they are online (cleared on going offline or after an hour without heartbeat) and are never stored on past rides; involved drivers see addresses reduced to areas 7 days after completion;
demo accounts and everything they created vanish after 24-48 h; ride history stays while the real account exists. The app stores no analytics, no third-party scripts, no external fonts, no map tiles, no cookies. Location is never sent unless the user taps "Use my location";
it fills the pickup coordinates and is not stored apart from the ride.

### 7.5 Content hygiene

Shipped code, UI strings, manifests, public documents and bundles are scanned for a list of words that must not appear: the old brand names
(built into `tools/wordlist.py`) and a private list that is read at run time from a file outside the repository (`RB_WORDLIST_FILE`,
`.wordlist.local` which is git-ignored, or `~/.config/rideshareb/wordlist.txt`). `tools/check_bundle.py` scans the bundle (`dist-hostinger/`),
with `--repo` the tracked files, with `--history` every added line and commit message of the git history and with `--staged` the staged changes
(`tools/hooks/pre-commit` and `pre-push` run the last two; `tools/install_hooks.sh` turns them on). It exits non-zero on any hit. A release machine sets
`RB_REQUIRE_WORDLIST=1` so that a missing private list is an error instead of a warning. Use "payload" for token contents. Describe behaviour
only in the conventional vocabulary of section 1 item 6.
Acceptable-use text for deliveries and freight: no cash, weapons, hazardous, illegal or oversized items.

### 7.6 Abuse controls at a glance

Per-IP (/64) buckets, per-email and per-user failure buckets, a site-wide auth breaker (2.7, API 1.4); per-user quotas (30 rides per day, cancel cooldown, driver-cancel quota, 5 open rides, 5 vehicles, 2000 fuel logs, 200 MB of proofs) with lower caps for demo accounts;
deterministic hourly housekeeping; ticks that write only when something is due; capped list sizes; accept eligibility gates (4.6); PIN lifetime caps (4.4); the browse view's coarse data (API 1.6) so scraping the feed yields areas, not addresses.

## 8. UI information architecture

### 8.1 Shell and global behaviour

- Mobile first. At width < 600 px the app fills the viewport (`100dvh`, safe-area insets). At >= 600 px it is a centred phone frame: `.app-shell { width: 430px; height: min(100dvh, 880px); border-radius: 28px; }` on a neutral backdrop. Tested at 360x800, 390x844, 1280x800.
- Header: RB mark, "RideshareB", sub-line "by You See Solutions" (driver mode: "Driver"), mode toggle (Ride/Drive, only when `role=both`), theme toggle, share button. Bottom navigation with icons + labels.
- **Demo ribbon**: small fixed corner ribbon "Demo" (`pointer-events:none`, `aria-label="Demo - no money moves"`) shown on every screen including the public tracking page when `/health.demo` is true. Demo copy line **"Demo - no money moves. Please do not enter real personal data."** appears on the Auth screen, the Review step of booking, the Wallet and the `demo.html` caption.
- Theme: dark by default, light toggle, stored in `localStorage` key `rb_theme` (wrapped in try/catch; works without storage), applied as `data-theme` on `<html>`, updates `<meta name="theme-color">`.
- Accessibility: all interactive targets >= 44x44 px; every input has a visible `<label>` and a computed font size of at least 16 px (no iOS zoom on focus); visible `:focus-visible` ring; text contrast >= 4.5:1 in both themes; status never conveyed by colour alone (icon + text); `prefers-reduced-motion: reduce` disables animations/transitions; modals trap focus, close on Escape and return focus; toasts use `role="status"`, errors `role="alert"`; PIN digits are spaced and read as separate digits; images have `alt`; decorative icons `aria-hidden`.
- Fonts: system font stack only (no external requests). Icons are inline SVG.
- Honest labels: every map carries a visible caption "Illustrative route - not live GPS". "Use my location" is a button that calls `navigator.geolocation` only on tap and fills the pickup field "Current location (approx.)" with coordinates; denial shows a plain message. Fares are labelled "estimate"; the distance stepper for typed addresses is labelled "Estimated distance".
- Payment copy: unconfigured methods show "Demo - simulated"; demo payment result "Demo - no money moves"; no handle or deeplink is displayed for simulated payments; handle and card payments by real rails are show "Rider says they paid - confirm when it arrives" on the driver side until the driver confirms.
- Polling: rider tracking every 4 s, driver dashboard every 5 s, public tracking every 8 s; pause while the tab is hidden (`visibilitychange`), resume with an immediate fetch. Failed polls show an unobtrusive "Reconnecting" line, never a crash. **Driver heartbeat**: while online and visible, `POST /drivers/online {is_online:true, lat?, lng?}` every 60 s (and on resume); a driver who has not heartbeated for 5 minutes is shown as offline by the server and the UI re-syncs on the next poll ("You went offline - tap to go online").
- Token storage: `localStorage` key `rb_token`, or `rb_token.rider` / `rb_token.driver` when the URL has `?as=rider|driver` (safe fallback to an in-memory token if storage throws). The demo partition id is kept in `rb_demo_pair`.

### 8.2 Entry points and deep links

`/` normal. `/?go=ride` and `/?go=deliver` (also `freight`) open the Rider Home on that service after sign-in (the intent survives the auth screen). `/?track=<token>` shows the public tracking page for everyone, signed in or not.
`/?as=rider|driver[&pair=<hex>]` namespaces the token and starts in the matching mode; with `/health.demo` true and no stored token, the app silently calls `POST /demo/login {as, pair}` (used by `demo.html`; a normal visit shows the auth screen with "Try the demo as rider / driver" buttons that reuse `rb_demo_pair`).
`/?paid=<id>&session_id=...` and `/?pay_cancelled=<id>` complete or abandon a Stripe payment (5.6): both **survive the sign-in screen exactly like `?go=`**, and the app looks for a token under the `?as=` namespace, then `rb_token`, then `rb_token.rider`.
`demo.html` shows two phone frames side by side, left `/?as=rider&pair=<p>`, right `/?as=driver&pair=<p>`, with a caption row (including the demo copy line, the pair id and an "Add a second driver" link), stacked on narrow screens. Links to it: a **"Side-by-side demo"** link on the Auth page (demo only), a card on the Account page (demo only) and the README.

### 8.3 Screens

| Screen | Role | Types | Content and API calls |
|--------|------|-------|-----------------------|
| Auth | public | all | Log in / sign up (name, email, phone optional, password, role chooser), demo buttons and "Side-by-side demo" link when demo, demo copy line, privacy line. `signup`, `login`, `demo/login` |
| Rider Home / Book | rider | all | Service switcher **Ride / Deliver / Freight**; single scroll form with sticky fare bar. **Where**: pickup and drop-off fields each with a **place picker** (5.10) and **recent addresses**, stops (up to 8, +$1.50 each; not for deliveries), optional "Use my location" (tap only). **Distance**: from two map-point picks the fare bar shows the server-computed distance ("15.1 mi between the map points"); for typed addresses a labelled stepper "Estimated distance (mi)" (0.5-500, step 0.5, default 4.5) with the note "Typed addresses are not looked up. Enter your best estimate. Drivers see the distance and fare before accepting." **When**: Now or Schedule (date+time, 15 min to 30 days; note "Unaccepted requests are cancelled 30 minutes after the pickup time"). **Trip mode**: Single trip / Hire by the hour with hour stepper **1-24 in 0.5 steps** (ride and freight) and the policy line "You pay for the time used, rounded up to the next half hour (minimum 1 hour), never more than the hours you book. Add hours or stops later." Vehicle tier cards with live prices from `quote` (quote and create share one validator, so a shown price is always bookable); **Find a car** (nearby live drivers; picking one locks the tier to that driver's vehicle tier and passes `preferred_driver_id` to `quote`); kind-specific details (below); payment method picker (`payments/methods`); **Review** (fare lines, demo copy line, consent lines) and **Request**. `quote`, `nearby`, `rides` |
| Ride details | rider | ride | Order: trip type, **Where**, **When**, a compact map (about 120 px, illustrative), then **Find a car**, the tier cards and the passengers stepper (limited to the tier capacity). Three sections start **folded** with a one-line summary: **Ride preferences and notes** (**preference chips** grouped by 5.9, exclusive groups behave like radio buttons, last selection remembered), **Phone and trusted contact** (**Share my phone** toggle, default on; optional contact name/phone) and **Payment method**. The required **consent checkbox** ("Your driver sees your trip status and, once they have arrived and if you allow it, your phone number while the trip is live") sits in the Review card next to the Request bar; the hint under the disabled Request button is a button that scrolls to and focuses the first missing field |
| Delivery details | rider | delivery | item description, size (small/medium/large with surcharge shown), recipient name and phone, handoff instructions, handling presets (5.9), leave with (recipient / at the door: "no PIN, the driver takes a proof photo"), "Allow one relay hand-off between drivers" toggle with fee shown, share-phone toggle (default off), acceptable-use note |
| Freight details | rider | freight | what is being moved, load size (few items / half van / full van), handling presets incl. "Driver helps load and unload", optional on-site contact name and phone at drop-off, Single trip / by the hour, cargo van only, **no passengers**, acceptable-use note |
| Tracking | rider | all | Stylised map, milestone bar (Planned, Authorized, In transit, Delivered/Arrived), status text, driver card (name, rating, **the vehicle snapshot incl. plate**), fare, cancel button (while allowed; for a stale or flagged in-progress trip the "Cancel trip" appears with the explanation), scheduled badge with `scheduled_at`, reserved-for-driver notice, **request countdown** from `expires_at` and, after expiry, a "No driver found" state with "Try again" (re-books with the same details), a demo "send a simulated driver now / start this trip now" button when demo. **Hourly hires**: a **hire clock** (elapsed and remaining from `started_at` and `duration_hours`), "Add hours" (`extend`), "Add a stop" (`stops`), "End hire" (`report` ended: "Your driver will be asked to complete the trip; it completes automatically after 30 minutes"), stop progress "Stop N of M" from `stops_done`. "Report a problem" (`report`). Poll `rides/{id}` |
| Delivery tracking extras | rider | delivery | **PIN card** (pickup PIN to give the driver, delivery PIN to give the recipient, large digits, copy buttons, "New PINs" action = `pins/rotate`; none for door deliveries), tracking-link share (Web Share or copy), custody timeline (from `custody_events`: icon, label, actor, time, "PIN verified" mark), relay panel (hand-off planned/offered with meet point), **delivery issue banner** (`flag`) with "Cancel delivery", proof photo viewer after delivery (fetch with token -> blob URL) |
| Completion | rider | all | Receipt (`receipt`), then **Rate and tip** (stars, tip presets 0/2/5/10 + custom; "Skip"), **then Pay**: the Pay button is disabled until the rating step is done or skipped, so a tip is always charged; a tip given after paying shows "Tip recorded - settle directly with your driver". Pay (`pay`, `pay/confirm`): demo result, handle instructions with "I paid", Stripe redirect; a "Use a different method" link (`pay {method}`) |
| Trips | rider | all | History list with kind badge, status, fare, date; tap to reopen tracking/receipt |
| Wallet | rider | all | Default method picker (methods with Demo - simulated notes), payment history, demo copy line |
| Account | both | all | Profile edit, theme toggle, install button (Android/desktop `beforeinstallprompt`; iOS Safari instruction sheet "Share -> Add to Home Screen"), become a driver, privacy summary, **Security**: change password (`PUT /auth/password`) and "Sign out everywhere" (`logout-all`), side-by-side demo card (demo), **Delete account** (password confirm; on the active-rides `409` a second "Cancel active rides and delete" confirmation), log out, vehicles and hourly rate (30-100) for drivers |
| Public Track | anyone | all | Brand, milestone bar, `eta_text`, driver first name + vehicle summary, pickup/drop-off area, scheduled time, "Leg N of M" for relays, issue banner when `flagged`, "Updated hh:mm", privacy note "Exact addresses and PINs are not shown". `track/{token}` |
| Driver Drive | driver | all | Online toggle (needs a vehicle: otherwise a prompt to add one) with heartbeat, **one active job card** (kind badge, steps, route, contact for the current custodian only), **Requests** list (kind badge, Scheduled badge with time, Relay badge, tier, fare, distance and minutes, area-level pickup/drop-off text, "pickup 1.2 mi / 5 min away", preference/handling chips, passengers, hours and stops for hourly, rider first name and rating, "Demo Sender" label for simulated ones, Accept), **Hand-off offers** list (`rides/handoffs`: item size, areas, meet point, Accept with PIN entry), **Upcoming** (`rides/driving?scope=upcoming`). Empty/blocked states: offline, no vehicle, no requests. Accept errors from 4.6 are shown verbatim |
| Active job - ride/freight | driver | ride, freight | One big action button per state: "I've arrived", "Start trip", "Complete trip", plus Cancel (before the trip starts it re-queues: "This releases the job back to the list"); hire-by-the-hour shows the booked hours, hire clock, "rider asked to end the hire" banner and "Arrived at stop N" (`stops/next`) progress |
| Active job - delivery | driver | delivery | Steps: Go to pickup, **Enter pickup PIN** (4-digit entry), In transit, **Offer relay hand-off** (meet address, note; then show the hand-off PIN large, with Withdraw), **Deliver** sheet (delivery PIN or, for door drop-offs, a required photo; note; photo capture via `<input type=file accept="image/*" capture>` resized client side to <= 400 KB JPEG), **Report a problem** (reason sheet -> `exception`), custody timeline. After a hand-off the first driver sees only areas and no contact data |
| Driver Earnings | driver | all | Stat grid (take-home, paid trips, gross, tips), "Awaiting payment" (`unpaid_gross`) and "Tips recorded outside the app" (`unsettled_tips`), fuel spend and net after fuel, jobs by kind, completed jobs list with payment label ("cash" shown as unverified; "I received the payment" for handle payments) |
| Fuel | driver | - | Summary tiles (spend, gallons, avg price, logs), add form (date, gallons, price, optional total, odometer, station), list with delete |
| Vehicles | driver | - | Section of Driver Account: list, add (tier incl. cargo van), delete (blocked while a live job uses it) |

### 8.4 Component inventory (owner)

FE1: `App`, `Shell`, `Header`, `DemoRibbon`, `BottomNav`, `ThemeToggle`, `Toast`, `Modal`/`Sheet`, `Spinner`, `Field` (label+input+error), `Segmented`, `Stepper`, `Chip`, `Badge` (kind/status/scheduled/relay), `MapView` (SVG stylised route + caption), `MilestoneBar`, `CustodyTimeline`, `PinCard`, `FareBreakdown`, `PayMethodPicker`, `PayResultSheet`, `RatingSheet`, `ReceiptSheet`, `AuthPage`, `AccountPage` (+ `SecuritySection`), `DeleteAccountSheet`, `RiderHome`, `BookingFlow` (+ `RideDetails`, `DeliveryDetails`, `FreightDetails`, `SchedulePicker`, `FindCar`, `PlacePicker`, `DistanceField`, `PreferenceChips`), `RideTracking` (+ `HireClock`, `ExtendSheet`, `AddStopSheet`, `ReportSheet`, `DemoAdvanceButton`), `ActivityPage`, `PaymentsPage`, `api/client.js`, `auth.jsx`, `theme.js`, `places.js`, `prefs.js`.
FE2: `DriverTabs` (`src/driver/index.js`), `DriverDashboard`, `OnlineToggle` (+ heartbeat hook), `RequestCard`, `HandoffInbox`, `ActiveJob` (+ `RideSteps`, `DeliverySteps`, `StopProgress`), `PinEntry`, `HandoffOfferSheet`, `HandoffAcceptSheet`, `DeliverSheet`, `PhotoCapture`, `ExceptionSheet`, `DriverEarnings`, `FuelPage`, `VehiclesSection`, `TrackPage`, `InstallPrompt` (+ `IosInstallSheet`), `demo.html` page script, PWA icons and manifest assets.
FE1 exports the shared pieces FE2 needs from `src/components/shared/index.js` (`Modal, Sheet, Toast hook, Field, Segmented, Badge, MapView, MilestoneBar, CustodyTimeline, Spinner, formatMoney, formatTime`).

### 8.5 API client rules (`src/api/client.js`, FE1)

Base `/api`; sends `Authorization` and `X-RB-Authorization`; JSON in/out; error -> `Error(detail)` with `.status` and `.field`; on 401 clears the token and notifies the auth context
(not for the explicit "wrong password" 403). Exports one function per endpoint in API.md (names = verbs: `quote, nearbyDrivers, createRide, myRides, getRide, cancelRide, availableRides, drivingRides, handoffOffers,
acceptRide, setRideStatus, verifyPickup, offerHandoff, acceptHandoff, cancelHandoff, deliverRide, reportException, custody, fetchProof, rateRide, receipt, payRide, confirmPay, paymentMethods, paymentHistory,
track, setOnline, myVehicles, addVehicle, deleteVehicle, earnings, fuelList, fuelAdd, fuelDelete, fuelSummary, health, demoLogin, deleteAccount, reportRide, extendRide, addStop, nextStop, rotatePins, demoAdvance, logoutAll, changePassword`).

### 8.6 PWA

`vite-plugin-pwa` `injectManifest` with the hand-written `src/sw.js`, `registerType:'autoUpdate'`, manifest: `name` "RideshareB", `short_name` "RideshareB", `description` = tagline, `start_url` "/", `scope` "/", `display` "standalone",
`orientation` "portrait", `theme_color`/`background_color` `#0A0E14`, icons 192/512 PNG (any + maskable), `apple-touch-icon` 180 PNG, shortcuts "Book a ride" (`/?go=ride`) and "Send a delivery" (`/?go=deliver`).
`src/sw.js` (Workbox precaching and routing modules only): precache the app shell, clean outdated caches, activate new versions at once (`skipWaiting`), a navigation route to `/index.html` with a denylist of `[/^\/api\//, /demo\.html$/]`, no runtime caching of `/api` (network only). Offline: shell loads and shows "You are offline".

## 9. Build, run, deploy

### 9.1 Develop

```
npm --prefix frontend ci && npm --prefix frontend run build
php -S 127.0.0.1:8111 -t frontend/dist server/dev_router.php     # SPA + API in one process (use your own port)
RB_CONFIG=/tmp/x/config.php RB_DATA_DIR=/tmp/x/data php -S 127.0.0.1:8101 -t frontend/dist server/dev_router.php
npm --prefix frontend run dev                                    # Vite on its port, proxy /api -> RB_API_ORIGIN
```
`dev_router.php`: path under `/api` -> `require api/index.php`; an existing static file -> `return false`; any other path without a file extension -> serve `index.html`; else 404.

### 9.2 Hostinger layout (docroot of rideshareb.youseesolutions.com)

```
public_html/<subdomain docroot>/   index.html assets/ sw.js manifest.webmanifest demo.html icons/ .htaccess
                                   api/index.php api/lib/*.php api/config.php (stub, never committed)
/home/<user>/rb-data/              data dir: OUTSIDE every public_html (explicit path in the config)
/home/<user>/rb-config.php         real config (Stripe secret etc.), outside every public_html
```
On Hostinger a subdomain's docroot is usually `public_html/<sub>` **inside the main domain's `public_html`**, so anything placed in a sibling `public_html/rb-data` would be served by the parent site. The data dir therefore has no derived default on web SAPIs (2.4) and the
app refuses to start with a path under `public_html`. `tools/build_hostinger.py` (PKG) builds the frontend, assembles the docroot tree in `dist-hostinger/` and zips it flat to `rideshareb-hostinger.zip`, excluding `api/config.php`, tests and dev files, with a `MANIFEST.json` of SHA-256 hashes, and runs `tools/check_bundle.py` (structure, word scan, secrets, `.htaccess` policy and a simulation of its rewrite rules).

### 9.3 Docker

`Dockerfile`: stage 1 `node:22-bookworm-slim` builds `frontend/dist` (`npm ci`, with `frontend/.npmrc` setting `legacy-peer-deps`); stage 2 `php:8.3-apache`: `a2enmod rewrite headers deflate setenvif`, copy `server/api` to `/var/www/html/api`, `dist` to `/var/www/html`,
`server/htaccess.docroot` to `/var/www/html/.htaccess` and `server/htaccess.assets` to `/var/www/html/assets/.htaccess`, `docker/apache-rb.conf` (`AllowOverride All`), `docker/php-rb.ini` (production PHP settings), Apache listening on `$PORT` (default 8080, for Railway), `mkdir -p /var/www/rb-data` owned by `www-data` mode 0700 (and fixed up at start by `docker/entrypoint.sh`, because mounted volumes arrive root-owned), `ENV RB_DATA_DIR=/var/www/rb-data RB_DEMO=1 RB_ALLOW_HTTP=1`, `VOLUME /var/www/rb-data`,
`HEALTHCHECK` on `/api/health`. `railway.json` sets the Railway health check path to `/api/health`. The official image ships `pdo_sqlite` and `curl`. (`/var/www/rb-data` is outside the docroot `/var/www/html`.)

### 9.4 Docroot `.htaccess` requirements (`server/htaccess.docroot`)

`Options -Indexes`; forward the auth header (`RewriteCond %{HTTP:Authorization} .` then `RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]`);
**deny direct PHP in the API tree**: `RewriteRule ^api/lib/ - [F,L]`, `RewriteRule ^api/tests/ - [F,L]`, `RewriteRule ^api/(?!index\.php$).+\.php$ - [F,L]` (this covers `config.php`, `config.sample.php` and every module) before the API rule, plus
`<FilesMatch "^config.*\.php$">` with `Require all denied` as a second layer;
`RewriteCond %{REQUEST_FILENAME} !-f` + `RewriteRule ^api/ api/index.php [L,QSA]`; SPA fallback for non-files to `index.html`; `<FilesMatch "^\.|\.(sqlite|key|log|bak)$">` denied; `api/lib/.htaccess` = `Require all denied`;
`AddType application/manifest+json .webmanifest`; `Cache-Control: no-cache` for `index.html`, `sw.js`, `manifest.webmanifest`, and `public, max-age=31536000, immutable` for `/assets/`; the headers from 7.1; `mod_deflate` for text types.

Production additions (as shipped): an HTTPS redirect (`301`; skipped behind a proxy that sends `X-Forwarded-Proto: https`, for `localhost`, for the `/api/health` probe, and when `RB_ALLOW_HTTP=1`), `SPA fallback` only for paths without a file extension (a missing `/assets/x.js` is a real `404`),
`MANIFEST.json` denied, `.well-known/` reachable, HSTS on HTTPS requests, `assets/.htaccess` (from `server/htaccess.assets`) making `/assets/` `immutable`, and the CSP of 7.1. `tools/check_bundle.py` asserts every line and simulates the rewrite rules.

### 9.5 README requirements (PKG) and post-deploy checks

The README must contain: the explicit `data_dir` instruction with an example under the account home and outside every `public_html` (and why, 9.2); the `RB_CONFIG` / stub option for the config file; long random `db_file`/`secret_file` names; and a **post-deploy checklist** the operator runs:
1. `GET /api/health` answers `ok`; 2. `GET /api/lib/auth.php` and `GET /api/config.php` answer 403 or 404 and print nothing; 3. the data dir is not below any `public_html` (the app also refuses to start if it is); 4. **Proxy check**: upload a temporary `ipcheck.php`
(`<?php header('Content-Type: text/plain'); echo $_SERVER['REMOTE_ADDR'], "\n", $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '-';`), open it from a phone on mobile data and from a home network, then delete it. If `REMOTE_ADDR` shows each device's own public address, leave `trust_proxy` off. If both show the same address (a shared proxy or CDN) and
`X-Forwarded-For` carries the visitor's address, set `trust_proxy=true` and `trust_proxy_hops` to the number of proxies that append to the header (usually 1), then re-check: the app uses the entry that many places from the **right**. Leaving it off behind a shared proxy makes every visitor share one rate-limit bucket;
turning it on without a proxy would let anyone fake their address, which is why the header is only read when you opt in. 5. With demo on, no payment handle is ever shown; before taking real payments set `demo=false`, configure handles or Stripe and re-run the check.
The README also documents the solo demo recipe (6.6) and links `demo.html`.

## 10. Test matrix

All Python tests are stdlib `unittest` (`python3 -m unittest discover -s server/tests -v`). `helpers.py` starts `php -S 127.0.0.1:$RB_TEST_PORT -t <tmp docroot> server/dev_router.php` with a fresh temp data dir and an `RB_CONFIG`
file per suite, waits for `/api/health`, tears the server down in `tearDownClass`. Default `rate_limit_scale=100`; only `test_security` runs with scale 1. Tests that need to move time set `now_offset` through a config that is re-read per request
(or UPDATE `rides` timestamps in SQLite). Each suite picks its port from its owner's range (section 2.2).

| ID | Area | Owner | What must be proven |
|----|------|-------|---------------------|
| T-LINT | `php -l` on every `server/**/*.php`; `npm run lint`; `npm run build` | BE1/BE2/FE1/FE2 | zero errors |
| T-SYS | health shape, `demo` flag, headers (`Cache-Control: no-store`, no `Access-Control-*`), 404/405 JSON, trailing slash, invalid JSON 400, oversize 413, **unsafe data dir refusal (relative path, inside docroot, under `public_html`, `*/domains/*/public_html/*`; no derived default on a non-cli SAPI)**, config files print nothing when requested directly | BE1 | |
| T-AUTH | signup/login/me/update, **header selection (a Basic `Authorization` plus a valid `X-RB-Authorization` works; first Bearer wins)**, **strict token checks (forged with `secret.key`, tampered, expired, `uid` as string, float `exp`, extra keys, length > 300, bad base64url)**, duplicate 409, short password 422, role enum 400, `.invalid` and `deleted-<id>@deleted.invalid` signups 422, demo login on/off, throwaway demo accounts cannot log in with a password and cannot change name/phone/role (403), **`logout-all` and `PUT /auth/password` kill old tokens and the new token works**, delete account (wrong password 403 and a 6th wrong try in 15 minutes 429, demo account 403, active ride 409, `cancel_active` closes rides, success anonymises including legs/item text/preferences and the token dies; anonymised email cannot collide) | BE1 | |
| T-FARE | every vector in 5.8 (including coordinate-derived distance, stops in both modes, hourly-actual billing); tier/kind/mode validation matrix; **quote rejects exactly what create rejects (stops 9, hours 0.5/24.5/odd steps, distance 0.2, no hourly rate input)**; lines sum to total; "Trip is too long" above 500 mi | BE1 | |
| T-DRV | online toggle (needs a vehicle, heartbeat, offline clears coordinates, 5-minute staleness), vehicles CRUD incl. cargo, limits and in-use delete 409, nearby (auth, short names, no plate, 3-decimal rounding, stale drivers omitted, partition, demo drift anchored to the query point, tier filter), hourly_rate 30-100 | BE1 | |
| T-PAYM | `/payments/methods` for: nothing configured (demo), **handles/Stripe configured while demo on (still simulated, nothing enabled but cash)**, handles configured with demo off, Stripe configured with demo off, demo off with nothing (only cash enabled), no handle ever in output | BE1 | |
| T-SEC | rate limits (login 11th attempt 429 with Retry-After, **per-email limiter with rotating fake `X-Forwarded-For` values ignored when `trust_proxy` is off**, `trust_proxy_hops` takes the entry from the right, invalid values fall back to `REMOTE_ADDR`, IPv6 /64 grouping, global breaker, signup 6th, write bucket, quotas), SQL-injection strings in every text field and path, auth required everywhere, IDOR with **404 (not 403)** for non-parties on every ride-scoped endpoint, drivers cannot read others' pins, XSS payloads stored verbatim and returned JSON-escaped, path traversal on proof | BE1+BE2 | |
| T-PRIV | **privacy matrix** per view (owner/involved/browse/other driver/other rider/real vs demo partition): browse shows areas, 2-decimal coordinates, first name, empty contact fields, no `preferred_driver_id`/`reserved_until`, `item_desc` empty; contact data only for the current custodian while live; leg-scoped addresses; handed-off driver sees area and no contact; 7-day reduction; driver position only to the rider while live and `0.0` otherwise; `/rides/available` is `[]` for offline or vehicle-less drivers; hand-off offers show only the meet address; `handoff/accept` and `GET` give 404 to ineligible drivers; preferred-driver probing gives one generic 422 | BE2 | |
| T-RIDE | create/validate for 3 kinds and 2 modes, schedule window (14 min 422, 31 days 422, valid) and `scheduled_at`, consent rules, passengers vs tier capacity, freight passengers forced 0, preferences catalogue (unknown key, exclusive pair 422), preferred driver 120 s window, own-ride accept 403, **accept gate matrix (offline, no vehicle, tier mismatch, seats, second live job 409, upcoming exempt, re-accepting after own cancel, driver-cancel quota 429)**, vehicle snapshot survives a default change and blocks delete, **driver cancel re-queues**, race tests (two drivers accept: one 200, one 409; **cancel vs complete: exactly one wins and no second terminal event; two creates at the cap of 5; double `/pay`; concurrent signup of one email 409**), full state machine permutations (each illegal edge 409/403), cancel rules per state/actor (rider cancel of in_progress only when stale/flagged), **scheduled gates (arriving before T-60 min 409, start before T-15 min 409) and `demo/advance`**, **minimum 30 s trip**, **hourly billing (1 h minimum, capped at booked, `hourly_actual` receipt line)**, `extend`, `stops`, `stops/next`, `report` (ended auto-completes after 30 min), quotas and cancel cooldown, list filters and `scope` | BE2 | |
| T-EXPIRY | with `now_offset`: requested unscheduled expires at 30 min, scheduled at +30 min after `scheduled_at`, accepted idle 3 h, in_progress idle 12 h / 48 h (delivery), hourly overrun auto-completes at the booked time, system events present, account deletion unblocked after expiry, housekeeping sweep and deterministic hourly run (no randomness) | BE2 | |
| T-CUST | pickup PIN (wrong 422, 5 wrong -> 429 lock for 10 min, **counter resets when the lock ends**, success event), **lifetime cap: 26th wrong try is 423 until `pins/rotate`**, PINs of one ride all differ, deliver (photo valid/oversize/non-image, **door needs no PIN but a photo**, proof endpoint auth and bytes, storage quota 422), exception flag, custody timeline access, pins absent for drivers, purge after completion, `pins/rotate` rules and counters | BE2 | |
| T-RELAY | offer/accept/cancel, **at most 2 legs and no fare uplift**, pin visible only to offerer, handoffs list without pins and coarse, accepter must be eligible and have no live job, **per-offer cap of 30 withdraws the offer and a new offer starts clean**, legs and events, second driver can deliver, first cannot, **deliver vs hand-off accept race** | BE2 | |
| T-TRACK | exact key set (incl. `scheduled_for`, `flagged`, `leg`, `legs_total`), no PINs/phones/addresses/plate, area rule examples, eta_text per state incl. "Delivery issue reported", expiry, rate limit, unknown token 404 | BE2 | |
| T-PAY | demo simulated (even with handles configured), handles configured with demo off (deeplink strings, pending until confirm), cash auto-paid, tip included only before payment, **tip after payment is `tip_charged:false` and does not change the amount**, **method switch via `/pay` (old pending becomes failed)**, default method `cash` fallback, `payment_reference`, idempotency, completed-only, cancelled never payable | BE2 | |
| T-STRIPE | request builder output vs fake Stripe (python `http.server` on localhost via `stripe_api_base`): path, headers, body fields, cents, idempotency key; confirm verification success, unpaid, wrong amount, wrong ride, **stored cents used even if a tip arrived between calls**, unreachable 502 | BE2 | |
| T-FUEL | fuel CRUD and validation, summary maths, earnings (`fuel_spend`, `net_after_fuel`, `jobs_by_kind`, relay split, **paid vs `unpaid_gross`, `unsettled_tips`, uncharged tips excluded from take-home**) | BE2 | |
| T-DEMO | with `demo_autodispatch_seconds=1`, `demo_speed=10`: ride, delivery, relay delivery, hourly (bills the 1 h minimum) and freight complete on their own with the right events/legs/timestamps; **door delivery ends with a proof photo**; a real driver accepting first wins; preferred real driver delays dispatch; **a live human driver in the pair delays dispatch to 60 s**; scheduled ride gating and `demo/advance`; cancel mid-timeline; **two `demo/login` calls with different pairs see no shared rides, drivers or data; same pair sees each other; real users never see demo rides and vice versa; simulated drivers serve both**; **demo market fills 3 requests, deliveries carry PINs in instructions, capped per hour**; **human hand-off offer is auto-accepted after the delay**; **expired pair is purged with its rides and proof files**; demo accounts blocked mutations; payments simulated even when handles are configured | BE2 | |
| T-E2E | Playwright at 360x800, 390x844, 1280x800: sign up, demo login, book a ride (now and scheduled, then `Demo: start this trip now`), **hourly hire with 2 stops and the hour stepper (quote line check against 5.8), extend and the hire clock**, **freight booking and cargo vehicle add**, book a delivery with relay, **Find a car pick and preference chips round trip**, **quick-pick distance vs typed estimate**, **"Use my location": geolocation granted fills the field only after a tap; denied shows the plain message; never requested on load**, watch the demo driver finish it, check PIN card, timeline, **proof photo viewer on a door delivery**, rate and tip, pay (demo label visible, no handle), receipt; driver flow in a second context: go online (heartbeat), accept, enter pickup PIN, offer hand-off, **a third context (second driver of the same pair) accepts the hand-off with the PIN**, deliver with photo, report a problem, fuel log, earnings; **scheduled ride lifecycle**; **config variant with handles and a fake Stripe server (demo off): handle deeplink plus "I paid", Stripe redirect and `?paid=` return surviving sign-in**; public track page; account delete (incl. the forced path); theme toggle persists; `demo.html` shows two logged-in frames in one pair and the Auth page links to it | INT | |
| T-A11Y | script: every button/link/input >= 44x44 px at 360 px, labels present, **inputs use a computed font size >= 16 px**, focus ring visible, reduced-motion media query honoured, no horizontal scroll at 360 px, contrast spot checks both themes | INT | |
| T-PWA | manifest fields and icons exist, service worker registers, offline shell loads, install prompt button appears on `beforeinstallprompt`, iOS sheet appears with an iOS user agent, `?go=ride|deliver`, `?track=` deep links, `?as=` token namespacing, **`demo.html` link present on the Auth page** | INT | |
| T-DISC | `python3 tools/check_bundle.py` (bundle) and `python3 tools/check_bundle.py --repo` (tracked files): zero listed-word or old-brand hits | PKG | |
| T-DOCKER | static review of `Dockerfile`, `docker/apache-rb.conf`, `server/htaccess.docroot` against 9.3/9.4 (no Docker daemon assumed; includes the deny rules for `api/config*.php`, `api/lib`, stray PHP) and `python3 tools/check_bundle.py` (package tree check, rewrite-rule simulation, `tests/run_bundle.sh`); package tree check (`config.php` and `tests` absent, `.htaccess` present); README contains the 9.5 items | PKG | |

Release gate: T-LINT, T-SYS through T-DEMO (including T-PRIV and T-EXPIRY), T-E2E, T-A11Y, T-PWA and T-DISC all green, `git status` clean, servers killed.

## 11. Changes from the v1.0 draft (review round)

Resolved review findings, grouped; each is reflected in the sections named:
- **Demo isolation and solo testing**: throwaway per-visit accounts in partitions, on-demand idempotent seeding, partition rule, blocked mutations, caps, pair purge, demo copy (6.2); real rails off in demo (5.5, 6.1); dispatch delay for live humans, synthetic market, human hand-off auto-accept, door proof photo, `demo/advance`, anchored positions, `demo.html` links (6.3-6.6, 8.2).
- **Privacy**: live driver position only to the rider while live, heartbeat presence, 2-decimal nearby with opaque handles, cleared coordinates (API 1.6/1.7, 3.9); coarse browse view, need-to-know leg addresses, custodian-only contact, `share_phone`, 7-day area reduction (API 1.6); 404 for non-parties; fuller anonymisation (7.3).
- **Abuse and limits**: client IP rule with hops from the right, /64 keys, per-email and global auth limiters, `pwcheck`, quotas, `read`/`browse` buckets, deterministic housekeeping, bounded ticks (2.7, 3, API 1.4).
- **Tokens**: strict parsing and header choice, `tokens_valid_after`, `logout-all`, `PUT /auth/password` (API 1.2).
- **Lifecycle**: expiry and recovery table, stale rider cancel, driver cancel re-queue, `report`, forced account deletion, scheduled gates and `upcoming` (4.1, 4.5, 4.7).
- **Concurrency**: mutation protocol, re-entrant `rb_tx`, guarded updates, UNIQUE-to-409 mapping (2.5, 2.6).
- **Accept gates and snapshots** (4.6); **PIN guard** redefined with windows, caps, rotation, distinct PINs (4.4); relay capped at one hand-off (4.2).
- **Billing**: hourly billed by time used, extend/stops/stop progress, minimum trip time, cancelled never charged, stored payment cents, method switch, default `cash`, tip rules, earnings split into paid/unpaid/unsettled, pricing-input guards and the road factor (5.2-5.5).
- **Product coverage**: preference catalogue, freight without passengers, door deliveries without a PIN, exception outcome and tracking fields, quick-pick places and distance UX, find-a-car locks the tier (5.9, 5.10, 8.3).
- **Deployment secrets**: no derived data dir on web SAPIs, `public_html` refusal, explicit paths, config outside the docroot, direct-access denial, README checklist (2.3, 2.4, 9.2, 9.4, 9.5).
- **Tests**: new T-PRIV and T-EXPIRY suites and extended T-AUTH/T-SEC/T-RIDE/T-CUST/T-DEMO/T-E2E/T-A11Y/T-PWA rows (10).
