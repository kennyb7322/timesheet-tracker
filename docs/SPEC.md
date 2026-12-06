# RideshareB technical specification v1.0

RideshareB by You See Solutions. Tagline: "Ride. Hire by the hour. Hand off deliveries."
Companion of `docs/API.md` (wire contract). This file defines everything behind the wire: schema, state
machines, formulas, demo behaviour, security, UI, layout, ownership and tests. The product is a
proof of concept (PoC) that must also be safe to run on the public internet.

Three movement types share one `rides` table and one lifecycle:
`ride` (people, single trip or hire by the hour), `delivery` (an object handed off with PIN checks, optional
driver-to-driver relay, proof photo, public tracking link), `freight` (cargo van by the trip or hour).

## 1. Principles

1. One origin, one process type: Apache + PHP 8.1+ (target 8.3) + SQLite via PDO. No Python/Node at runtime.
2. Same code runs on Hostinger shared hosting (`public_html` layout) and in Docker `php:8.3-apache`.
3. Server is the authority: prices, state transitions, permissions and PIN checks are all server side.
4. Honest PoC: payments are simulated and labelled unless the operator configured real rails; the map is an
   illustration; nothing pretends to be live GPS.
5. Minimum personal data, deletion on request, secrets outside the web root and outside git.
6. Only conventional logistics vocabulary in code, UI, docs and bundles: PIN handover, custody transfer,
   proof-of-delivery photo, milestones, tracking link, relay hand-off. (Disclosure rule, section 7.5.)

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
tools/ check_disclosure.py package.sh gen_icons.cjs
Dockerfile  docker/apache-rb.conf  README.md  .gitignore  .dockerignore
```
The old `backend/`, `main.py`, `pyproject.toml`, `uv.lock`, `start.sh`, `railway.json` are deleted only in the
Package phase.

### 2.2 Ownership (each file has exactly one owner; do not edit files you do not own)

| Agent (port) | Owns |
|--------------|------|
| **BE1** (8101) backend foundation | `server/api/index.php`, `config.sample.php`, `lib/.htaccess`, `lib/{bootstrap,config,http,db,schema,util,validate,auth,ratelimit,fares,paycfg,demo}.php`, `lib/routes_{system,auth,quote,drivers,payments}.php`, `server/dev_router.php`, `server/htaccess.docroot`, `server/tests/helpers.py`, `server/tests/test_{system,auth,fares,drivers,paymethods,security,delete_account}.py`, `.gitignore` entries for `server/api/config.php` and `rb-data/` |
| **BE2** (8102) backend rides | `lib/{rides,custody,ratings,payflow,stripe,track,demo_dispatch,fuel,earnings}.php`, `lib/routes_{rides,custody,ratings,payflow,track,fuel,earnings}.php`, `server/tests/test_{rides,custody,relay,track,pay,stripe,fuel_earnings,demo_dispatch,security_rides}.py`. BE2 starts after BE1 has committed the foundation modules (it needs 2.5) |
| **FE1** (8111) frontend foundation + rider | `frontend/index.html`, `vite.config.js`, `package.json`, `src/{main.jsx,App.jsx,auth.jsx,icons.jsx,index.css,payments.js,theme.js,api/client.js}`, `src/components/**` (shared UI, auth, account, rider booking for all kinds, rider tracking, trips, wallet, receipt, rating sheets), seam stubs `src/driver/index.js`, `src/track/TrackPage.jsx`, `src/pwa/InstallPrompt.jsx` (one-line placeholders that FE2 replaces) |
| **FE2** (8112) driver + public + PWA | `src/driver/**` (everything driver mode), `src/track/**` (public tracking page), `src/pwa/**` (install prompt, iOS sheet), `frontend/demo.html` + `src/demo/**`, `frontend/public/**` (manifest assets, icons, favicon), `tools/gen_icons.cjs`. FE2 may import any FE1 shared component but must not edit FE1 files |
| **INT** (8121-8123) | `tests/e2e/**`, `tools/check_disclosure.py`, cross-cutting bug fixes after review (any file, with a note) |
| **REV** (8131-8139) | read-only review; findings go back to the orchestrator |
| **PKG** | `Dockerfile`, `docker/**`, `tools/package.sh`, `README.md`, `.dockerignore`, deletion of legacy Python files |
| **FINAL** (8141) | final verification only |

Vite supports a second page: `vite.config.js` (FE1) adds `demo.html` to `build.rollupOptions.input` only when
`frontend/demo.html` exists (`fs.existsSync`). The dev proxy target for `/api` is `process.env.RB_API_ORIGIN || 'http://127.0.0.1:8100'`.

### 2.3 Configuration

Resolution (later wins): built-in defaults, then the PHP file `RB_CONFIG` (absolute path, used by tests) or else
`server/api/config.php`, then environment variables. `config.php` returns an array.

| Key | Type, default | Env override | Meaning |
|-----|---------------|--------------|---------|
| `demo` | bool, `true` | `RB_DEMO` (`1/0/true/false`) | Demo mode (section 6) |
| `data_dir` | string, `""` | `RB_DATA_DIR` | Data directory (2.4) |
| `handles` | `{cashapp,venmo,paypal,zelle}` strings, all `""` | `RB_HANDLE_CASHAPP` etc. | Payment handles. A handle is valid if it matches `^[A-Za-z0-9._@$+-]{1,64}$`; invalid = not configured |
| `stripe_secret` | string `""` | `RB_STRIPE_SECRET` | Must start with `sk_`; empty = Stripe not configured |
| `stripe_api_base` | string `https://api.stripe.com` | `RB_STRIPE_API_BASE` | `https://` any host, or `http://127.0.0.1:<port>`/`http://localhost:<port>` (tests only); anything else is rejected |
| `public_url` | string `""` | `RB_PUBLIC_URL` | Canonical origin for Stripe return URLs; empty = derive from the request `Host` (validated against `^[A-Za-z0-9.-]+(:[0-9]+)?$`) |
| `demo_autodispatch_seconds` | int, `20` | `RB_DEMO_AUTODISPATCH_SECONDS` | `0` disables auto-dispatch |
| `demo_speed` | float, `1.0` | `RB_DEMO_SPEED` | Divides the demo timeline offsets (tests use 10) |
| `rate_limit_scale` | float, `1.0` | `RB_RATE_LIMIT_SCALE` | Multiplies every limit in API 1.4; `0` disables limiting. Tests only |
| `trust_proxy` | bool, `false` | `RB_TRUST_PROXY` | Use the first `X-Forwarded-For` hop as client IP and `X-Forwarded-Proto` for scheme |

`php.ini` assumptions: `display_errors=0`; errors go to `<data_dir>/php-error.log`. Required extensions: `pdo_sqlite`, `json`.
Optional: `mbstring` (helpers fall back to `preg`), `curl` (only needed when Stripe is configured).

### 2.4 Data directory

Resolution: `RB_DATA_DIR` env, else config `data_dir`, else (when `PHP_SAPI==='cli-server'`) `sys_get_temp_dir().'/rideshareb-data'`,
else `dirname($_SERVER['DOCUMENT_ROOT']).'/rb-data'`. Created with mode `0700`. Refuse to run (`500 {"detail":"Unsafe data directory"}`)
when its realpath is inside the document root. Contents:

| Path | Notes |
|------|-------|
| `rideshareb.sqlite` (+ `-wal`, `-shm`) | The database. `PRAGMA journal_mode=WAL` (fall back silently to `DELETE`), `busy_timeout=5000`, `foreign_keys=ON`, `synchronous=NORMAL` |
| `secret.key` | 64 hex chars (32 random bytes), created once with `random_bytes`, mode `0600`, exclusive create (race safe). HMAC key = `hex2bin(trim(file))` |
| `proof/` | Proof photos named `<rideId>-<16 hex>.jpg|png`; mode `0700`; served only through `GET /rides/{id}/proof` |
| `php-error.log`, `app.log` | App log: `time method path status ms ip_hash`, no bodies, no tokens, no PINs |
| `.htaccess` | `Require all denied` (defence in depth) |

### 2.5 PHP module interface (BE1 provides, BE2 consumes)

All lib files start with `<?php declare(strict_types=1); if (!defined('RB_APP')) { http_response_code(403); exit; }`.
`index.php` defines `RB_APP`, requires `bootstrap.php`, then loads every module in this order if the file exists
(`routes_system, routes_auth, routes_quote, routes_drivers, routes_payments, routes_rides, routes_custody, routes_ratings,
routes_payflow, routes_track, routes_fuel, routes_earnings`) and calls `rb_register_<module>()`. That lets BE1 run alone.

| Function | Contract |
|----------|----------|
| `rb_cfg(string $key, mixed $default = null): mixed` | Config value (dot paths allowed: `handles.venmo`) |
| `rb_now(): int` | `time()`; the only clock the app reads |
| `rb_iso(?int $ts): ?string` | `gmdate('Y-m-d\TH:i:s\Z')` or null |
| `rb_db(): PDO` | Singleton, `ERRMODE_EXCEPTION`, `FETCH_ASSOC`, creates/migrates schema on first use |
| `rb_one/rb_all/rb_exec(string $sql, array $p = [])` | Prepared statements only. `rb_exec` returns affected rows. `rb_last_id(): int` |
| `rb_tx(callable $fn): mixed` | `BEGIN IMMEDIATE` ... commit, rollback on throw |
| `rb_route(string $method, string $pattern, callable $h): void` | Pattern like `/rides/{id}/pickup`; `{id}` is digits, `{token}` is `[0-9a-f]{16}`. Handler gets `array $params` and may return data (sent as 200) or call `rb_send` |
| `rb_send(int $status, mixed $data, array $headers = []): never` | Emits JSON with the standard headers |
| `rb_fail(int $status, string $detail, ?string $field = null): never` | Throws `RbApiError`, rendered as `{"detail":..}` |
| `rb_body(int $max = 65536): array` | Parsed JSON object (400 / 413 on problems; empty body = `[]`) |
| `rb_query(string $key, ?string $default = null): ?string` | Query string value |
| `rb_client_ip(): string`, `rb_ip_hash(): string` | Honours `trust_proxy`; hash = first 16 hex of `sha256(ip . secret)` |
| `rb_v_str/rb_v_int/rb_v_num/rb_v_bool/rb_v_enum/rb_v_email/rb_v_phone/rb_v_iso_future` | Validators that call `rb_fail(422/400, ...)`; `rb_v_enum` uses 400 |
| `rb_auth(): array`, `rb_auth_optional(): ?array` | Full user row; 401 failure messages as in API 1.2 |
| `rb_require_driver(array $user): void` | 403 `Switch your account to driver mode first` |
| `rb_token_make(int $uid, ?int $exp = null): string`, `rb_token_verify(string $t): ?int` | API 1.2 format |
| `rb_user_json(array $row): array`, `rb_vehicle_json(array $row): array`, `rb_driver_vehicle(int $driverId): ?array` | Objects 2.1, 2.2 |
| `rb_rate_limit(string $bucket, int $limit, int $windowSec): void` | Applies `rate_limit_scale`; 429 with `Retry-After` |
| `rb_pin_guard_assert / rb_pin_guard_fail / rb_pin_guard_reset` | `(int $rideId, string $scope, int $userId)`; scopes `pickup`, `handoff`, `deliver`; `fail` returns attempts left |
| `rb_quote_fare(array $in): array` | Exact Quote object (API 2.9). Validates and applies section 5 |
| `rb_pay_methods(): array`, `rb_pay_enabled(string $m): bool`, `rb_pay_selectable(string $m): bool`, `rb_pay_handle(string $m): string` | Section 5.5 |
| `rb_demo_on(): bool`, `rb_demo_seed(): void`, `rb_demo_position(array $driver, int $now): array` | Section 6 |
| `rb_short_name(string $n): string`, `rb_first_name(string $n): string`, `rb_area(string $addr): string`, `rb_haversine_miles(float,float,float,float): float`, `rb_pin(): string`, `rb_hex(int $bytes): string` | Utilities (5.7 for `rb_area`) |

Handlers read the caller via `rb_auth()` and never trust ids from the body for ownership.

## 3. SQLite schema (created in `schema.php`; version stored in `meta`)

All timestamps are integer epoch seconds (UTC). Text columns are NOT NULL with `''` defaults unless noted.

```sql
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);            -- schema_version=1, seeded=1
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'rider' CHECK (role IN ('rider','driver','both')),
  default_payment_method TEXT NOT NULL DEFAULT 'stripe',
  rating REAL NOT NULL DEFAULT 5.0, rating_sum INTEGER NOT NULL DEFAULT 0, rating_count INTEGER NOT NULL DEFAULT 0,
  avatar_color TEXT NOT NULL DEFAULT '#5B8DEF',
  is_online INTEGER NOT NULL DEFAULT 0,
  current_lat REAL NOT NULL DEFAULT 37.7749, current_lng REAL NOT NULL DEFAULT -122.4194,
  hourly_rate REAL NOT NULL DEFAULT 45.0,
  is_demo INTEGER NOT NULL DEFAULT 0, demo_slot INTEGER,             -- slot 1..5 for the simulated drivers
  deleted_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX idx_users_online ON users(is_online, role);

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
  stops_json TEXT NOT NULL DEFAULT '[]', preferences_json TEXT NOT NULL DEFAULT '[]',
  scheduled_time TEXT NOT NULL DEFAULT '', scheduled_at INTEGER,       -- echo string + parsed epoch
  duration_hours REAL NOT NULL DEFAULT 0, distance_miles REAL NOT NULL DEFAULT 0, est_minutes INTEGER NOT NULL DEFAULT 0,
  passengers INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '',
  item_desc TEXT NOT NULL DEFAULT '', item_size TEXT NOT NULL DEFAULT '', recipient_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '', handoff_instructions TEXT NOT NULL DEFAULT '',
  leave_with TEXT NOT NULL DEFAULT '', relay INTEGER NOT NULL DEFAULT 0,
  consent INTEGER NOT NULL DEFAULT 0, share_contact_name TEXT NOT NULL DEFAULT '', share_contact_phone TEXT NOT NULL DEFAULT '',
  pickup_pin TEXT, delivery_pin TEXT,                                    -- NULL after completion/cancel (purged)
  share_token TEXT NOT NULL UNIQUE,
  handoff_open INTEGER NOT NULL DEFAULT 0, handoff_pin TEXT, handoff_meet_address TEXT NOT NULL DEFAULT '',
  handoff_note TEXT NOT NULL DEFAULT '', handoff_offered_at INTEGER, handoff_offered_by INTEGER,
  proof_file TEXT, flag TEXT,
  fare_estimate REAL NOT NULL DEFAULT 0, final_fare REAL NOT NULL DEFAULT 0, tip REAL NOT NULL DEFAULT 0,
  fare_json TEXT NOT NULL DEFAULT '{}',                                   -- Quote object frozen at creation
  payment_method TEXT NOT NULL DEFAULT 'stripe',
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed')),
  demo_driver_id INTEGER, demo_t0 INTEGER,                                 -- auto-dispatch bookkeeping
  created_at INTEGER NOT NULL, accepted_at INTEGER, started_at INTEGER, completed_at INTEGER,
  cancelled_at INTEGER, updated_at INTEGER NOT NULL);
CREATE INDEX idx_rides_status ON rides(status, created_at);
CREATE INDEX idx_rides_rider ON rides(rider_id, created_at);
CREATE INDEX idx_rides_driver ON rides(driver_id);

CREATE TABLE ride_legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id), seq INTEGER NOT NULL,
  driver_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','handed_off','completed','cancelled')),
  from_address TEXT NOT NULL DEFAULT '', to_address TEXT NOT NULL DEFAULT '',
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
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), tip REAL NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (ride_id, rater_id));

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id),
  user_id INTEGER NOT NULL REFERENCES users(id), amount REAL NOT NULL, method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  reference TEXT NOT NULL DEFAULT '', provider_ref TEXT NOT NULL DEFAULT '',   -- provider_ref = Stripe session id, never exposed
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX idx_payments_user ON payments(user_id, created_at);
CREATE INDEX idx_payments_ride ON payments(ride_id);

CREATE TABLE fuel_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
  gallons REAL NOT NULL, price_per_gallon REAL NOT NULL, total REAL NOT NULL, odometer INTEGER,
  station TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX idx_fuel_driver ON fuel_logs(driver_id, date);

CREATE TABLE rate_limits (bucket TEXT NOT NULL, k TEXT NOT NULL, window_start INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, k, window_start));
CREATE TABLE pin_attempts (ride_id INTEGER NOT NULL, scope TEXT NOT NULL, user_id INTEGER NOT NULL,   -- user_id 0 = per-ride row
  fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (ride_id, scope, user_id));
```
Rate limit windows are fixed: `window_start = floor(now/window)*window`; `Retry-After = window_start + window - now`.
Housekeeping runs on about 1% of requests (`rb_housekeeping()`): delete `rate_limits` older than 2 days and `pin_attempts` older than 2 days,
delete proof files 30 days after `completed_at` and null `proof_file`.

## 4. State machines

### 4.1 Ride status (server enforced)

| From | To | Endpoint | Who | Notes |
|------|----|----------|-----|-------|
| requested | accepted | `/accept` | any driver but the rider; preferred-driver window applies | atomic `UPDATE ... WHERE status='requested'`, one winner |
| accepted | arriving | `/status` | assigned driver | all kinds |
| arriving | in_progress | `/status` | assigned driver | `ride`, `freight` only |
| arriving | in_progress | `/pickup` (PIN) | assigned driver | `delivery` only |
| in_progress | completed | `/status` | assigned driver | `ride`, `freight` only |
| in_progress | completed | `/deliver` (PIN) | current custodian | `delivery` only |
| requested, accepted, arriving | cancelled | `/cancel`, `/status` | rider or assigned driver | |
| in_progress | cancelled | `/cancel`, `/status` | assigned driver only | |
| completed, cancelled | anything | - | - | `409` |

Side effects on every transition: custody event, `updated_at`, on completion `final_fare` (5.4) and cash auto-paid, on completion/cancel
`pickup_pin`/`delivery_pin`/`handoff_pin` set NULL and `handoff_open=0`. A rider with 5 live rides cannot create another.

### 4.2 Legs and hand-off (relay deliveries)

`ride_legs` row 1 is created at accept. `handoff/offer` sets `handoff_open=1`, a fresh `handoff_pin`, meet address, note,
`handoff_offered_by`. `handoff/accept` (inside one `rb_tx`): verify open offer and PIN, set the old leg `handed_off`
(`to_address` = meet address, `ended_at`), insert the next leg (`from_address` = meet address, `to_address` = drop-off),
set `rides.driver_id`, clear offer fields. `handoff/cancel` and `deliver` also clear the offer. Max 4 legs per ride.

### 4.3 Payment status

`pending -> paid` only. Cash: paid at completion. Simulated: paid at `/pay`. Handles: paid at `/pay/confirm`. Stripe: paid at verified `/pay/confirm`.
`failed` is reserved (never set in v1).

### 4.4 PIN guard

Per `(ride, scope, user)`: 5 wrong PINs lock that user for 600 s; per `(ride, scope, 0)`: 15 wrong PINs lock everyone for 3600 s. Checked before the compare;
a correct PIN resets the user's counter. Compare with `hash_equals`. Format errors do not count.

## 5. Pricing and money

### 5.1 Constants

`BOOKING_FEE=2.50`, `MIN_FARE=7.00`, `SERVICE_FEE_RATE=0.15`, `BASE_HOURLY=45.00`, `STOP_FEE=1.50`, `RELAY_LEG_FEE=2.00`,
`SIZE_FEE={small:0,medium:3,large:8}`, average speed 22 mph.

| Tier | base | per_mile | per_min | hourly_mult |
|------|------|----------|---------|-------------|
| standard | 2.50 | 1.40 | 0.30 | 1.00 |
| xl | 4.00 | 2.10 | 0.45 | 1.35 |
| lux | 7.00 | 3.40 | 0.70 | 1.80 |
| cargo | 5.00 | 2.00 | 0.40 | 1.50 |

`round2(x)` = PHP `round($x, 2)` (half away from zero). `est_minutes` uses PHP `round()` to an int.

### 5.2 Dropoff mode

```
minutes   = max(distance / 22 * 60, 3.0)
dist_chg  = round2(distance * per_mile)
time_chg  = round2(minutes * per_min)
subtotal  = base + dist_chg + time_chg
floorTot  = max(subtotal + BOOKING_FEE, MIN_FARE)
min_adj   = round2(floorTot - (subtotal + BOOKING_FEE))          -- 0 unless the minimum applied
size_chg  = delivery ? SIZE_FEE[item_size] : 0
relay_chg = delivery && relay ? RELAY_LEG_FEE * 1 : 0            -- planned legs = 2, so one leg beyond the first
total     = round2(floorTot + size_chg + relay_chg)
```
Reported `distance_miles = round(distance, 1)`.

### 5.3 Hourly mode

```
hours = max(duration_hours, 1.0);  rate = round2(hourly_rate * hourly_mult)
time_chg = round2(rate * hours);   stop_chg = round2(stops * 1.50)
total = round2(time_chg + stop_chg + BOOKING_FEE)
```
`hourly_rate` defaults to 45.00 (quote may pass 10-500; create uses the preferred driver's rate when set, else 45.00).

### 5.4 Final fare

`final_fare = fare_estimate` except for relay deliveries with more than 2 legs: `final_fare = round2(fare_estimate + 2.00 * (legs - 2))`.
A relay delivery that never used its hand-off still pays the estimate (the option was reserved). Hourly hires are billed as booked (no overtime in v1).

### 5.5 Tips, payment amount, availability

Tip: 0-100, stored on the ride by the rider's rating. `/pay` amount = `round2(final_fare + tip)` read at call time; a tip added after payment
is recorded and counted in the driver's earnings but is not charged (v1 limitation, shown in the UI as "Tip recorded - settle directly with your driver").
Method availability: `cash` always enabled. `cashapp|venmo|paypal|zelle` enabled iff the handle is valid. `stripe` enabled iff `stripe_secret` starts with `sk_`.
`selectable = enabled || demo`. Deeplinks (handle with a leading `$` or `@` stripped first; the note is `RideshareB #<id>` URL-encoded):
Cash App `https://cash.app/$<handle>/<amount>`, Venmo `https://venmo.com/<handle>?txn=pay&amount=<amount>&note=<note>`,
PayPal `https://paypal.me/<handle>/<amount>`, Zelle none (instructions only). `amount` is formatted with 2 decimals.

### 5.6 Stripe Checkout (written for review, tested against a fake server)

`rb_stripe_build_session_request(array $ride, float $amount, array $cfg): array` is pure and returns `{url, headers, body}`:
`POST {stripe_api_base}/v1/checkout/sessions`, headers `Authorization: Bearer <secret>`, `Content-Type: application/x-www-form-urlencoded`,
`Idempotency-Key: rb-ride-<id>-<cents>`; body (`http_build_query`, `PHP_QUERY_RFC3986`): `mode=payment`,
`line_items[0][price_data][currency]=usd`, `line_items[0][price_data][unit_amount]=<cents>`,
`line_items[0][price_data][product_data][name]=RideshareB trip #<id>`, `line_items[0][quantity]=1`, `client_reference_id=<id>`,
`metadata[ride_id]=<id>`, `success_url=<public_url>/?paid=<id>&session_id={CHECKOUT_SESSION_ID}`, `cancel_url=<public_url>/?pay_cancelled=<id>`.
The executor uses `curl` (connect timeout 5 s, total 15 s, TLS verification on, redirects off). Response `id` and `url` are returned as `session_id` and `checkout_url`;
`provider_ref` stores the id. Confirmation: `GET {base}/v1/checkout/sessions/<id>` with the same header; requires
`payment_status=="paid"`, `client_reference_id==<ride id>`, `currency=="usd"`, `amount_total==cents`. Non-2xx or curl failure => 502.
The frontend, on loading with `?paid=<id>&session_id=cs_...` and a signed-in user, calls `/pay/confirm` once and strips the query.

### 5.7 Area rule (`rb_area`, public tracking and account deletion)

1. Trim, collapse spaces. 2. If the address has a comma: take the text after the first comma, split on commas, drop leading segments that match
`^(apt|apartment|unit|suite|ste|floor|fl|room|rm)\b` or start with `#`, re-join with `, `. 3. Otherwise take the words, remove words containing a digit,
keep the first 3. 4. If the result is empty return `Nearby`. 5. Cut to 60 characters.
Examples: `500 Mission St, San Francisco, CA` -> `San Francisco, CA`; `123 Market St, Apt 4, San Francisco, CA` -> `San Francisco, CA`;
`1600 Pine Street Suite 5` -> `Pine Street Suite`; `Union Square Garage` -> `Union Square Garage`; `12345` -> `Nearby`.
`rb_short_name("Dana Kim")` = `Dana K.`; one-word names stay as is. `rb_first_name` = first word.

### 5.8 Worked vectors (both the PHP tests and the UI use these)

| Input | Result |
|-------|--------|
| ride standard dropoff 4.5 mi | est 12 min, distance 6.30, time 3.68, **total 14.98** |
| ride xl dropoff 10 mi | est 27, distance 21.00, time 12.27, **39.77** |
| ride lux dropoff 12.5 mi | est 34, distance 42.50, time 23.86, **75.86** |
| ride standard dropoff 0.5 mi | min fare applies: min_fare_adjustment 0.40, **7.00** |
| freight cargo dropoff 20 mi | est 55, distance 40.00, time 21.82, **69.32** |
| delivery cargo 8 mi medium | distance 16.00, time 8.73, size 3.00, **35.23** |
| delivery standard 6 mi small relay | distance 8.40, time 4.91, relay 2.00, **20.31** |
| delivery standard 3.2 mi large relay | distance 4.48, time 2.62, size 8.00, relay 2.00, **22.10** |
| hourly standard 2 h, 0 stops | rate 45.00, time 90.00, **92.50** |
| hourly xl 3 h, 2 stops | rate 60.75, time 182.25, stops 3.00, **187.75** |
| hourly cargo 2.5 h, 1 stop | rate 67.50, time 168.75, stops 1.50, **172.75** |
| hourly lux 0.5 h | billed 1 h: rate 81.00, **83.50** |

## 6. Demo mode

### 6.1 What `demo=true` changes

`/health.demo=true` (UI ribbon); seeding (6.2); `POST /demo/login`; simulated payments for unconfigured methods and `selectable=true` for all methods;
demo drivers appear in `/rides/nearby`; auto-dispatch (6.4). With `demo=false`: none of these; seeded demo users (`is_demo=1`) cannot authenticate and are hidden
everywhere, so a database that was once seeded is safe to take live; payment is real only for configured methods plus cash.
Never ship placeholder payment handles; an unset handle simply means the method is not configured.

### 6.2 Seed (only when `users` is empty and demo is on; one transaction)

Demo password for the two login accounts: `rideshareb-demo` (documented, also reachable through `/demo/login`).

| slot | name | email | tier | vehicle | base lat, lng | rate | rating (sum/count) |
|------|------|-------|------|---------|---------------|------|--------------------|
| 1 | Marcus Lee | marcus@demo.invalid | standard | Silver Toyota Camry 2022, DEMO-101, 4 seats | 37.7790, -122.4170 | 42 | 4.90 (98/20) |
| 2 | Priya Nair | priya@demo.invalid | xl | Black Honda CR-V 2023, DEMO-102, 6 | 37.7720, -122.4240 | 48 | 4.95 (99/20) |
| 3 | Diego Ramos | diego@demo.invalid | lux | White Tesla Model S 2024, DEMO-103, 4 | 37.7810, -122.4110 | 65 | 4.80 (96/20) |
| 4 | Tom Becker | tom@demo.invalid | cargo | White Ford Transit cargo van 2022, DEMO-104, 2 | 37.7755, -122.4280 | 50 | 4.70 (94/20) |
| 5 | Aisha Khan | aisha@demo.invalid | standard | Blue Hyundai Sonata 2021, DEMO-105, 4 | 37.7685, -122.4150 | 44 | 4.88 (122/25) |

These five: `role=driver`, `is_online=1`, `is_demo=1`, `password_hash='!'` (cannot log in), avatar colours from `#5B8DEF #22C55E #F59E0B #EC4899 #8B5CF6`.
Login accounts: `demo-rider@youseesolutions.com` ("Demo Rider") and `demo-driver@youseesolutions.com` ("Demo Driver", green Kia Telluride 2023 xl, DEMO-200, 6 seats), both `role=both`, `is_demo=1`, offline, rating 5.0.

### 6.3 Drifting positions

`rb_demo_position(driver, now)`: `lat = base_lat + 0.004*sin(2*pi*(now/120 + slot/5))`, `lng = base_lng + 0.004*cos(2*pi*(now/150 + slot/5))`, rounded to 5 decimals.
Used by `/rides/nearby` and `ride.driver.current_lat/lng` for demo drivers. On a demo-controlled live ride the position instead moves linearly:
accepted -> pickup point (reached at the arriving step), then pickup -> drop-off (reached at completion; unknown drop-off coordinates use pickup + 0.012, + 0.012).

### 6.4 Auto-dispatch and lazy timeline (no cron)

Every code path that reads a ride (`rb_ride_load`, list endpoints, `/track`, `/custody`, `/receipt`) first calls `rb_demo_tick($ride)`; every mutating
endpoint does too before validating. `/rides/available` also ticks all `requested` rides it lists.

- **Dispatch**: when demo is on, `demo_autodispatch_seconds > 0` and a ride is still `requested` at `dispatch_at`, one `rb_tx` (re-check status) assigns a demo driver
  and writes `accepted` (leg 1, event note `(demo driver)`, `accepted_at = dispatch_at`, **not** the read time).
  `dispatch_at = created_at + A`, or `created_at + max(A, 120)` when `preferred_driver_id` is a real (non-demo) user, so a chosen real driver keeps priority;
  a preferred demo driver is used directly. A ride accepted by a real driver is never touched (`demo_driver_id` stays NULL).
- **Driver choice**: lowest `demo_slot` whose vehicle tier equals the ride tier, else slot 1 (cargo => slot 4). Relay second driver: lowest other slot with the same tier, else lowest other slot.
- **Timeline** with `t0 = max(dispatch_at, scheduled_at or 0)` and `s = demo_speed`: `arriving` at `t0+15/s`, `in_progress` at `t0+30/s`
  (deliveries: event `pickup_verified`, `verified:true`, note `(demo driver)`; others: event `started`), relay deliveries: `handoff_offered` at `t0+50/s` (meet address
  `Midpoint hand-off point`) and `handoff_accepted` (second demo driver, `verified:true`, new leg) at `t0+52/s`; `completed` at `t0+75/s` (deliveries: event `delivered`,
  `verified:true`, note `(demo driver)`, no photo even for `leave_with=door`; others: `completed`). Event timestamps are the scheduled instants, so a late read
  replays missed steps in order inside one `rb_tx`. Final fare, leg completion, cash auto-paid and PIN purge follow the real code path (same helper functions).
- A rider cancelling in `requested/accepted/arriving` stops the timeline (the tick runs first, so a due step cannot be lost or applied after cancel).
- The tick only acts while `rides.demo_driver_id IS NOT NULL` and the current custodian is a demo driver.

## 7. Security and privacy controls

### 7.1 Transport and headers

HTTPS is the host's job (Hostinger forces it; the app sets `Strict-Transport-Security` only when the request is HTTPS). Every API response: `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff`. The docroot `.htaccess` (9.4) adds for the SPA: `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:;
style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'`,
`Referrer-Policy: no-referrer` (tracking tokens live in the URL), `Permissions-Policy: geolocation=(self), camera=(self), microphone=()`, `X-Frame-Options: SAMEORIGIN`
(demo.html frames the app on the same origin). No CORS headers anywhere, no cookies: bearer tokens in a header make CSRF a non-issue.

### 7.2 Input and storage

Every SQL statement is prepared; no string concatenation of input. Strings are validated as UTF-8, trimmed, control characters rejected (newline allowed in `notes`), length-capped as in API.md.
Passwords: `password_hash` (argon2id if `PASSWORD_ARGON2ID` is defined, else bcrypt cost 10), 8-72 bytes; unknown-email login verifies against a dummy hash to equalise timing.
Uploads: only the `deliver` data URL; MIME decided by `getimagesizefromstring` (jpeg/png), size cap 400 KB decoded, dimension caps, random file name, extension from the detected type, never from client input.
Tokens, PINs and passwords never appear in logs. PINs come from `random_int`. `share_token` = `bin2hex(random_bytes(8))`. Production error text is generic; details go to `php-error.log`.

### 7.3 Account deletion (`DELETE /auth/me`)

In one `rb_tx`, after the password and active-ride checks: user row becomes `name='Deleted user'`, `email='deleted-<id>@deleted.invalid'`, `phone=''`, `password_hash='!'`,
`is_online=0`, `avatar_color='#5E6E80'`, `role='rider'`, `deleted_at=now`; delete the user's vehicles, fuel logs, and `pin_attempts`. For rides the user owned as rider:
clear `notes`, `recipient_*`, `handoff_instructions`, `share_contact_*`; replace `pickup_address`, `dropoff_address`, stop addresses and `handoff_meet_address` by `rb_area(...)`; round coordinates to 2 decimals;
null `pickup_pin/delivery_pin/handoff_pin`; replace `share_token` with a fresh random one (old links die); delete the proof file and null `proof_file`; blank all custody event notes of those rides.
Set `actor_name='Deleted user'` on the user's custody events and blank their ratings' `comment`. Payments are kept (financial record) with `reference=''`. Tokens stop working because auth rejects `deleted_at IS NOT NULL`.

### 7.4 Retention

PINs purged at completion/cancellation; proof photos deleted 30 days after completion; tracking links expire 14 days after completion/cancellation; rate-limit and PIN-attempt rows 2 days;
ride history stays while the account exists. The app stores no analytics, no third-party scripts, no external fonts, no map tiles, no cookies. Location is never sent unless the user taps "Use my location";
it fills the pickup coordinates and is not stored apart from the ride.

### 7.5 Disclosure rule and brand hygiene

The terms named in the product brief's disclosure rule must not appear anywhere in tracked files, UI strings, manifests, docs or bundles. They are not
written out in this repository, including here. `tools/check_disclosure.py` (INT) holds them ROT13-encoded, decodes at run time, scans tracked files plus `frontend/dist` and `build/` (excluding itself and lock files),
exits non-zero on any hit and also flags the old brand names (also ROT13-encoded). Use "payload" for token contents. Do not describe any proprietary mechanism; use only the vocabulary in section 1 item 6.
Acceptable-use text for deliveries: no cash, weapons, hazardous, illegal or oversized items.

## 8. UI information architecture

### 8.1 Shell and global behaviour

- Mobile first. At width < 600 px the app fills the viewport (`100dvh`, safe-area insets). At >= 600 px it is a centred phone frame: `.app-shell { width: 430px; height: min(100dvh, 880px); border-radius: 28px; }` on a neutral backdrop. Tested at 360x800, 390x844, 1280x800.
- Header: RB mark, "RideshareB", sub-line "by You See Solutions" (driver mode: "Driver"), mode toggle (Ride/Drive, only when `role=both`), theme toggle, share button. Bottom navigation with icons + labels.
- **Demo ribbon**: small fixed corner ribbon "Demo" (`pointer-events:none`, `aria-label="Demo mode - no real payments"`) shown on every screen including the public tracking page when `/health.demo` is true.
- Theme: dark by default, light toggle, stored in `localStorage` key `rb_theme` (wrapped in try/catch; works without storage), applied as `data-theme` on `<html>`, updates `<meta name="theme-color">`.
- Accessibility: all interactive targets >= 44x44 px; every input has a visible `<label>`; visible `:focus-visible` ring; text contrast >= 4.5:1 in both themes; status never conveyed by colour alone (icon + text); `prefers-reduced-motion: reduce` disables animations/transitions; modals trap focus, close on Escape and return focus; toasts use `role="status"`, errors `role="alert"`; PIN digits are spaced and read as separate digits; images have `alt`; decorative icons `aria-hidden`.
- Fonts: system font stack only (no external requests). Icons are inline SVG.
- Honest labels: every map carries a visible caption "Illustrative route - not live GPS". "Use my location" is a button that calls `navigator.geolocation` only on tap and fills the pickup field "Current location (approx.)" with coordinates; denial shows a plain message.
- Payment copy: unconfigured methods show "Demo - simulated"; demo payment result "Demo - no money moves"; no handle or deeplink is displayed for simulated payments.
- Polling: rider tracking every 4 s, driver dashboard every 5 s, public tracking every 8 s; pause while the tab is hidden (`visibilitychange`), resume with an immediate fetch. Failed polls show an unobtrusive "Reconnecting" line, never a crash.
- Token storage: `localStorage` key `rb_token`, or `rb_token.rider` / `rb_token.driver` when the URL has `?as=rider|driver` (safe fallback to an in-memory token if storage throws).

### 8.2 Entry points and deep links

`/` normal. `/?go=ride` and `/?go=deliver` (also `freight`) open the Rider Home on that service after sign-in (the intent survives the auth screen). `/?track=<token>` shows the public tracking page for everyone, signed in or not.
`/?as=rider|driver` namespaces the token and starts in the matching mode; with `/health.demo` true and no stored token, the app silently calls `POST /demo/login {as}` (used by `demo.html`; a normal visit shows the auth screen with "Try the demo as rider / driver" buttons).
`/?paid=<id>&session_id=...` completes a Stripe payment (5.6). `demo.html` shows two phone frames side by side, left `/?as=rider`, right `/?as=driver`, with a caption row, stacked on narrow screens.

### 8.3 Screens

| Screen | Role | Types | Content and API calls |
|--------|------|-------|-----------------------|
| Auth | public | all | Log in / sign up (name, email, phone optional, password, role chooser), demo buttons when demo, privacy line. `signup`, `login`, `demo/login` |
| Rider Home / Book | rider | all | Service switcher **Ride / Deliver / Freight**; single scroll form with sticky fare bar. Sections: Where (pickup, dropoff, stops, "Use my location"), When (Now or Schedule with date+time, 15 min to 30 days), Trip mode (Single trip / Hire by the hour with hour stepper 1-12 for ride and freight), Vehicle tier cards with live prices from `quote`, Find a car (nearby list, pick a preferred driver), kind specific details (below), Payment method picker (`payments/methods`), Review (fare lines) and **Request**. `quote`, `nearby`, `rides` |
| Ride details | rider | ride | passengers, preferences chips, notes, consent checkbox (required), optional trusted contact name/phone |
| Delivery details | rider | delivery | item description, size (small/medium/large with surcharge shown), recipient name and phone, handoff instructions, leave with (recipient / at the door - needs photo), "Allow relay hand-off between drivers" toggle with fee shown, acceptable-use note |
| Freight details | rider | freight | what is being moved, optional helper rides along (passengers 0-3, consent if >= 1), Single trip / by the hour, cargo van only |
| Tracking | rider | all | Stylised map, milestone bar (Planned, Authorized, In transit, Delivered/Arrived), status text, driver card (name, rating, vehicle, plate), fare, cancel button (while allowed), scheduled badge, reserved-for-driver notice. Poll `rides/{id}` |
| Delivery tracking extras | rider | delivery | **PIN card** (pickup PIN to give the driver, delivery PIN to give the recipient, large digits, copy buttons), tracking-link share (Web Share or copy) , custody timeline (from `custody_events`: icon, label, actor, time, "PIN verified" mark), relay panel (hand-off planned/offered with meet point), exception banner (`flag`), proof photo viewer after delivery (fetch with token -> blob URL) |
| Completion | rider | all | Receipt (`receipt`), rate + tip sheet (stars, tip presets 0/2/5/10 + custom), Pay button (`pay`, `pay/confirm`: demo result, handle instructions with "I paid", Stripe redirect) |
| Trips | rider | all | History list with kind badge, status, fare, date; tap to reopen tracking/receipt |
| Wallet | rider | all | Default method picker (methods with Demo - simulated notes), payment history |
| Account | both | all | Profile edit, theme toggle, install button (Android/desktop `beforeinstallprompt`; iOS Safari instruction sheet "Share -> Add to Home Screen"), become a driver, privacy summary, **Delete account** (password confirm), log out, vehicles and hourly rate for drivers |
| Public Track | anyone | all | Brand, milestone bar, `eta_text`, driver first name + vehicle summary, pickup/drop-off area, "Updated hh:mm", privacy note "Exact addresses and PINs are not shown". `track/{token}` |
| Driver Drive | driver | all | Online toggle (Go online / offline), **active job card** (kind badge, steps, route, rider/recipient contact), **Requests** list (kind badge, Scheduled badge with time, Relay badge, tier, fare, distance, rider rating, Accept), **Hand-off offers** list (`rides/handoffs`: item, meet point, Accept with PIN entry), **Upcoming** (accepted scheduled jobs) |
| Active job - ride/freight | driver | ride, freight | One big action button per state: "I've arrived", "Start trip", "Complete trip", plus Cancel; hire-by-the-hour shows the booked hours and stops |
| Active job - delivery | driver | delivery | Steps: Go to pickup, **Enter pickup PIN** (4-digit entry), In transit, **Offer relay hand-off** (meet address, note; then show the hand-off PIN large, with Withdraw), **Deliver** sheet (delivery PIN, note, photo capture via `<input type=file accept="image/*" capture>` resized client side to <= 400 KB JPEG, required when leave-at-door), **Report a problem** (reason sheet -> `exception`), custody timeline |
| Driver Earnings | driver | all | Stat grid (take-home, trips, gross, tips), fuel spend and net after fuel, jobs by kind, completed jobs list |
| Fuel | driver | - | Summary tiles (spend, gallons, avg price, logs), add form (date, gallons, price, optional total, odometer, station), list with delete |
| Vehicles | driver | - | Section of Driver Account: list, add (tier incl. cargo van), delete |

### 8.4 Component inventory (owner)

FE1: `App`, `Shell`, `Header`, `DemoRibbon`, `BottomNav`, `ThemeToggle`, `Toast`, `Modal`/`Sheet`, `Spinner`, `Field` (label+input+error), `Segmented`, `Stepper`, `Chip`, `Badge` (kind/status/scheduled/relay), `MapView` (SVG stylised route + caption), `MilestoneBar`, `CustodyTimeline`, `PinCard`, `FareBreakdown`, `PayMethodPicker`, `PayResultSheet`, `RatingSheet`, `ReceiptSheet`, `AuthPage`, `AccountPage`, `DeleteAccountSheet`, `RiderHome`, `BookingFlow` (+ `RideDetails`, `DeliveryDetails`, `FreightDetails`, `SchedulePicker`, `FindCar`), `RideTracking`, `ActivityPage`, `PaymentsPage`, `api/client.js`, `auth.jsx`, `theme.js`.
FE2: `DriverTabs` (`src/driver/index.js`), `DriverDashboard`, `OnlineToggle`, `RequestCard`, `HandoffInbox`, `ActiveJob` (+ `RideSteps`, `DeliverySteps`), `PinEntry`, `HandoffOfferSheet`, `HandoffAcceptSheet`, `DeliverSheet`, `PhotoCapture`, `ExceptionSheet`, `DriverEarnings`, `FuelPage`, `VehiclesSection`, `TrackPage`, `InstallPrompt` (+ `IosInstallSheet`), `demo.html` page script, PWA icons and manifest assets.
FE1 exports the shared pieces FE2 needs from `src/components/shared/index.js` (`Modal, Sheet, Toast hook, Field, Segmented, Badge, MapView, MilestoneBar, CustodyTimeline, Spinner, formatMoney, formatTime`).

### 8.5 API client rules (`src/api/client.js`, FE1)

Base `/api`; sends `Authorization` and `X-RB-Authorization`; JSON in/out; error -> `Error(detail)` with `.status` and `.field`; on 401 clears the token and notifies the auth context
(not for the explicit "wrong password" 403). Exports one function per endpoint in API.md (names = verbs: `quote, nearbyDrivers, createRide, myRides, getRide, cancelRide, availableRides, drivingRides, handoffOffers,
acceptRide, setRideStatus, verifyPickup, offerHandoff, acceptHandoff, cancelHandoff, deliverRide, reportException, custody, fetchProof, rateRide, receipt, payRide, confirmPay, paymentMethods, paymentHistory,
track, setOnline, myVehicles, addVehicle, deleteVehicle, earnings, fuelList, fuelAdd, fuelDelete, fuelSummary, health, demoLogin, deleteAccount`).

### 8.6 PWA

`vite-plugin-pwa` `generateSW`, `registerType:'autoUpdate'`, manifest: `name` "RideshareB", `short_name` "RideshareB", `description` = tagline, `start_url` "/", `scope` "/", `display` "standalone",
`orientation` "portrait", `theme_color`/`background_color` `#0A0E14`, icons 192/512 PNG (any + maskable), `apple-touch-icon` 180 PNG, shortcuts "Book a ride" (`/?go=ride`) and "Send a delivery" (`/?go=deliver`).
Workbox: precache the app shell, `navigateFallback:'/index.html'` with `navigateFallbackDenylist:[/^\/api\//, /demo\.html$/]`, no runtime caching of `/api` (network only). Offline: shell loads and shows "You are offline".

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
public_html/  index.html assets/ sw.js manifest.webmanifest demo.html icons/ .htaccess
              api/index.php api/config.php (created on the server, never committed) api/lib/*.php
../rb-data/   (auto-created, outside the web root)
```
`tools/package.sh` (PKG) builds the frontend, assembles this tree under `build/public_html` and zips it to `build/rideshareb-deploy.zip`, excluding `config.php`, tests and dev files.

### 9.3 Docker

`Dockerfile`: stage 1 `node:22-alpine` builds `frontend/dist`; stage 2 `php:8.3-apache`: `a2enmod rewrite headers expires deflate`, copy `server/api` to `/var/www/html/api`, `dist` to `/var/www/html`,
`server/htaccess.docroot` to `/var/www/html/.htaccess`, `docker/apache-rb.conf` (`AllowOverride All`), `mkdir -p /var/www/rb-data` owned by `www-data` mode 0700, `ENV RB_DATA_DIR=/var/www/rb-data RB_DEMO=1`, `VOLUME /var/www/rb-data`,
`HEALTHCHECK` on `/api/health`. The official image ships `pdo_sqlite` and `curl`.

### 9.4 Docroot `.htaccess` requirements (`server/htaccess.docroot`)

`Options -Indexes`; forward the auth header (`RewriteCond %{HTTP:Authorization} .` then `RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]`);
`RewriteCond %{REQUEST_FILENAME} !-f` + `RewriteRule ^api/ api/index.php [L,QSA]`; SPA fallback for non-files to `index.html`; `<FilesMatch "^\.|\.(sqlite|key|log|bak)$">` denied; `api/lib/.htaccess` = `Require all denied`;
`AddType application/manifest+json .webmanifest`; `Cache-Control: no-cache` for `index.html`, `sw.js`, `manifest.webmanifest`, and `public, max-age=31536000, immutable` for `/assets/`; the headers from 7.1; `mod_deflate` for text types.

## 10. Test matrix

All Python tests are stdlib `unittest` (`python3 -m unittest discover -s server/tests -v`). `helpers.py` starts `php -S 127.0.0.1:$RB_TEST_PORT -t <tmp docroot> server/dev_router.php` with a fresh temp data dir and an `RB_CONFIG`
file per suite, waits for `/api/health`, tears the server down in `tearDownClass`. Default `rate_limit_scale=100`; only `test_security` runs with scale 1. Each suite picks its port from its owner's range (section 2.2).

| ID | Area | Owner | What must be proven |
|----|------|-------|---------------------|
| T-LINT | `php -l` on every `server/**/*.php`; `npm run lint`; `npm run build` | BE1/BE2/FE1/FE2 | zero errors |
| T-SYS | health shape, `demo` flag, headers (`Cache-Control: no-store`, no `Access-Control-*`), 404/405 JSON, trailing slash, invalid JSON 400, oversize 413, unsafe data dir refusal | BE1 | |
| T-AUTH | signup/login/me/update, token tamper/expiry (forged with `secret.key`), duplicate 409, short password 422, role enum 400, demo login on/off, demo drivers cannot log in, delete account (wrong password 403, demo account 403, active ride 409, success anonymises and token dies) | BE1 | |
| T-FARE | every vector in 5.8; tier/kind/mode validation matrix; lines sum to total | BE1 | |
| T-DRV | online toggle, vehicles CRUD incl. cargo and limits, nearby (auth, short names, no plate, demo drift changes between calls, tier filter) | BE1 | |
| T-PAYM | `/payments/methods` for: nothing configured (demo), handles configured, stripe configured, demo off (only cash enabled), no handle ever in output | BE1 | |
| T-SEC | rate limits (login 11th attempt 429 with Retry-After, signup 6th, write bucket), SQL-injection strings in every text field and path, auth required everywhere, IDOR (rider B cannot read/cancel/pay rider A's ride, drivers cannot read others' pins), XSS payloads stored verbatim and returned JSON-escaped, path traversal on proof | BE1+BE2 | |
| T-RIDE | create/validate for 3 kinds and 2 modes, schedule window (14 min 422, 31 days 422, valid), consent rules, preferred driver 120 s window, own-ride accept 403, race (two drivers accept: one 200, one 409), full state machine permutations (each illegal edge 409/403), cancel rules per state/actor, ride visibility matrix (owner/involved/browse), list filters | BE2 | |
| T-CUST | pickup PIN (wrong 422, 5 wrong -> 429 lock, success event), deliver (photo valid/oversize/non-image, door requires photo, proof endpoint auth and bytes), exception flag, custody timeline access, pins absent for drivers, purge after completion | BE2 | |
| T-RELAY | offer/accept/cancel, pin visible only to offerer, handoffs list without pins, legs and events, third leg fare 5.4, second driver can deliver, first cannot | BE2 | |
| T-TRACK | exact key set, no PINs/phones/addresses/plate, area rule examples, eta_text per state, expiry, rate limit, unknown token 404 | BE2 | |
| T-PAY | demo simulated, handles configured (deeplink strings, pending until confirm), cash auto-paid, tip included, idempotency, completed-only | BE2 | |
| T-STRIPE | request builder output vs fake Stripe (python `http.server` on localhost via `stripe_api_base`): path, headers, body fields, cents, idempotency key; confirm verification success, unpaid, wrong amount, wrong ride, unreachable 502 | BE2 | |
| T-FUEL | fuel CRUD and validation, summary maths, earnings (`fuel_spend`, `net_after_fuel`, `jobs_by_kind`, relay split, tips) | BE2 | |
| T-DEMO | with `demo_autodispatch_seconds=1`, `demo_speed=10`: ride, delivery, relay delivery and freight complete on their own with the right events/legs/timestamps; a real driver accepting first wins; preferred real driver delays dispatch; scheduled ride dispatch gating; cancel mid-timeline | BE2 | |
| T-E2E | Playwright at 360x800, 390x844, 1280x800: sign up, demo login, book a ride (now and scheduled), book a delivery with relay, watch the demo driver finish it, check PIN card, timeline, proof absence note, rate and tip, pay (demo label visible, no handle), receipt; driver flow in a second context: go online, accept, enter pickup PIN, offer hand-off, deliver with photo, report problem, fuel log, earnings; public track page; account delete; theme toggle persists; `demo.html` shows two logged-in frames | INT | |
| T-A11Y | script: every button/link/input >= 44x44 px at 360 px, labels present, focus ring visible, reduced-motion media query honoured, no horizontal scroll at 360 px, contrast spot checks both themes | INT | |
| T-PWA | manifest fields and icons exist, service worker registers, offline shell loads, install prompt button appears on `beforeinstallprompt`, iOS sheet appears with an iOS user agent, `?go=ride|deliver`, `?track=` deep links, `?as=` token namespacing | INT | |
| T-DISC | `tools/check_disclosure.py` over tracked files and bundles: zero disclosure or old-brand hits | INT | |
| T-DOCKER | static review of `Dockerfile`, `docker/apache-rb.conf`, `server/htaccess.docroot` against 9.3/9.4 (no Docker daemon assumed) and `bash -n tools/package.sh`; package tree check (`config.php` and `tests` absent, `.htaccess` present) | PKG | |

Release gate: T-LINT, T-SYS through T-DEMO, T-E2E, T-A11Y, T-PWA and T-DISC all green, `git status` clean, servers killed.
