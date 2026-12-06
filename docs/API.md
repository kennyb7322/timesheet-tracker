# RideshareB API contract v1.0.0

RideshareB, by You See Solutions. Ride. Hire by the hour. Hand off deliveries.

This file is the single source of truth for the PHP backend (`server/api`) and the React frontend
(`frontend/src`). They are built in parallel from it. If code and this file disagree, this file wins
and the code is fixed. Companion document: `docs/SPEC.md` (schema, state machines, pricing, demo
behaviour, UI, tests).

Contents: 1 Conventions, 2 Objects, 3 Endpoints, 4 State machine summary, 5 Changes from the previous API.

---------------------------------------------------------------------------------------------------

## 1. Conventions

### 1.1 Transport

- Base path `/api`. Same origin as the web app, so there are **no CORS headers** (no
  `Access-Control-*`), no cookies. `OPTIONS` returns `204` with an `Allow` header only.
- Requests with a body: `Content-Type: application/json`, UTF-8, body is a JSON **object**.
  Unknown extra keys are ignored (never mass-assigned). Strings are trimmed by the server.
- Every response: `Content-Type: application/json; charset=utf-8` (except the proof image),
  `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
- A trailing slash is optional on every path: `/api/rides` and `/api/rides/` are the same route.
  (The previous client used `/rides/`; both work.)
- `HEAD` behaves like `GET` without a body. Unknown path: `404 {"detail":"Not found"}`. Known path,
  wrong method: `405 {"detail":"Method not allowed"}` with an `Allow` header.
- Body size limit 64 KB, except `POST /rides/{id}/deliver` (700 KB). Larger: `413`.

### 1.2 Authentication

- `Authorization: Bearer <token>`. The client also sends the same value in `X-RB-Authorization`
  (some shared hosts strip `Authorization`; the server reads `Authorization`, then
  `HTTP_AUTHORIZATION`, then `REDIRECT_HTTP_AUTHORIZATION`, then `X-RB-Authorization`).
- Token = `b64url(payloadJSON) + "." + b64url(hmac)`. `payloadJSON` is exactly
  `{"uid":<int>,"exp":<unix seconds>}`; `hmac` = HMAC-SHA256 over the ASCII string `b64url(payloadJSON)`
  with the key from `secret.key` (SPEC 2.4). `b64url` = base64url, no padding. Lifetime 7 days
  (`exp = now + 604800`). Verified with `hash_equals`. A token is also rejected when the user no
  longer exists, was deleted (anonymised), or is a demo user while demo mode is off.
- Password: 8 to 72 bytes. Stored with `password_hash` (argon2id when available, else bcrypt).
- Authenticated endpoints answer `401 {"detail":"Not authenticated"}` (missing header) or
  `401 {"detail":"Invalid or expired token"}`. On any `401` the client clears its token.
- "Driver" in this document means a user with `role` of `driver` or `both`. "Rider" means any
  authenticated user acting as the owner of a ride.

### 1.3 Errors

Body is always `{"detail": "<human readable message>"}`. Validation errors may add
`"field": "<request field name>"`. `detail` is always a string (never a list).

| Code | Meaning in this API |
|------|---------------------|
| 400 | Body is not valid JSON, not an object, not valid UTF-8; or an **enum** value is unknown (`kind`, `mode`, `tier`, `role`, `payment_method`, `item_size`, `leave_with`, `status`, `as`) |
| 401 | Missing/invalid/expired token, deleted account, wrong email or password at login |
| 403 | Authenticated but not allowed: wrong role, not a party to the ride, own ride, ride reserved for another driver, wrong password on account deletion, demo account protected |
| 404 | Unknown route, unknown/expired resource (also demo endpoints when demo is off) |
| 405 | Method not allowed |
| 409 | State conflict: illegal status transition, ride already taken, already rated, duplicate email, limits reached, payment not yet possible |
| 413 | Request body too large |
| 422 | JSON is well formed but a value is missing/out of range/badly formatted; wrong PIN; schedule outside the allowed window; unavailable payment method |
| 429 | Rate limit or PIN lockout. Always sends `Retry-After: <seconds>` |
| 500 | Unexpected error. `{"detail":"Internal server error"}`, no internals leaked |
| 502 | Stripe could not be reached or answered with an error |
| 503 | Database unavailable (`/health` reports it) |

**Evaluation order** (so behaviour is deterministic): rate limit (429) -> authentication (401) ->
resource lookup (404) -> permission (403) -> body shape/enum/format (400, 422) -> state (409) ->
secret checks (PIN lockout 429, PIN mismatch 422).

### 1.4 Rate limits (per client IP, stored in SQLite)

| Bucket | Applies to | Limit |
|--------|-----------|-------|
| `login` | `POST /auth/login` (every attempt) | 10 per 10 minutes |
| `signup` | `POST /auth/signup` (every attempt) | 5 per hour |
| `quote` | `POST /rides/quote` | 240 per minute |
| `write` | every other `POST`/`PUT`/`DELETE` | 120 per minute |
| `track` | `GET /track/{token}` | 60 per minute |
| PIN guard | pickup / handoff accept / deliver, per ride | 5 wrong tries per user per scope => locked 10 minutes; 15 wrong tries per ride per scope (all users) => locked 60 minutes |

Exceeded: `429 {"detail":"Too many requests. Try again later."}` plus `Retry-After`. Test knob:
config `rate_limit_scale` (SPEC 2.3); never set in production.

### 1.5 Types and units

- Ids: integers. `share_token`: 16 lowercase hex characters. PINs: strings of exactly 4 digits
  (`"0042"`, never numbers).
- Timestamps: ISO-8601 UTC with `Z`, whole seconds: `"2026-12-06T18:30:00Z"`. `null` when unset.
  `scheduled_time` is the one exception: it is echoed exactly as the client sent it (with its
  offset), or `""` for "now".
- Money: USD, JSON numbers rounded to 2 decimals (`14.98`, `7.0`). Distances in miles, fuel in US
  gallons. Coordinates are decimal degrees.
- Booleans are JSON booleans. Empty text is `""` (never `null`) except where a field says `null`.

### 1.6 Who sees what (viewer views)

Ride JSON is built for the caller. Three views exist; an endpoint states which one it returns.

| Field group | `owner` (the rider) | `involved` (driver who has/had a leg) | `browse` (other drivers: `/rides/available`, `/rides/handoffs`) |
|-------------|---------------------|----------------------------------------|---------------------------------------------------------|
| Core: ids, kind, mode, tier, status, milestones, addresses, stops, schedule, fare, payment_method, payment_status, item_desc, item_size, leave_with, relay | yes | yes | yes |
| `notes`, `recipient_name`, `recipient_phone`, `handoff_instructions`, `share_contact_*`, `consent` | yes | yes | `""` / `false` |
| `pins`, `share_token` | yes (keys present) | **keys absent** | **keys absent** |
| `handoff.pin` | never | only the driver who offered it | never |
| `legs`, `custody_events` | yes | yes | `[]` |
| `rider` object | omitted | RiderMini (full name, `phone` while the job is active) | RiderMini (name "First L.", no phone) |
| `driver` object | yes | yes | `null` |
| `my_rating` | yes | yes | `null` |

The public tracking endpoint (3.8) is a separate, much smaller shape.

---------------------------------------------------------------------------------------------------

## 2. Objects

### 2.1 User (`user`)
```json
{"id":7,"name":"Dana Kim","email":"dana@example.com","phone":"","role":"rider",
 "default_payment_method":"stripe","rating":5.0,"rating_count":0,"avatar_color":"#5B8DEF",
 "is_online":false,"hourly_rate":45.0,"is_demo":false}
```
`role` is `rider|driver|both`. `rating` = running average (5.0 until the first rating).
`hourly_rate` is a driver attribute (default 45.0).

### 2.2 Vehicle
`{id, driver_id, make, model, year, color, plate, seats, tier, is_default}`; `tier` is
`standard|xl|lux|cargo`.

### 2.3 DriverMini (`ride.driver`, `/rides/nearby` items use a similar shape, see 3.3)
`{id, name, rating, rating_count, avatar_color, current_lat, current_lng, hourly_rate, vehicle, is_demo}`
where `vehicle` is a Vehicle or `null`.

### 2.4 RiderMini (`ride.rider`)
`{id, name, rating, rating_count, avatar_color}` plus `phone` (only for an involved driver while the
status is accepted/arriving/in_progress). Never contains an email.

### 2.5 Leg
`{seq, driver_id, driver_name, status, from, to}`; `status` is `active|handed_off|completed|cancelled`.
`from`/`to` are address strings (leg 1 `from` = pickup address; after a hand-off the leg's `to` is
the meet address and the next leg's `from` is the meet address; the last leg's `to` is the drop-off).

### 2.6 CustodyEvent
`{id, ts, type, actor_id, actor_name, actor_role, note, verified}`.
`type` is one of `created, accepted, arriving, started, pickup_verified, handoff_offered,
handoff_cancelled, handoff_accepted, exception, delivered, completed, cancelled`.
`actor_role` is `rider|driver|system`. `verified` is true only for events authenticated by a PIN
(`pickup_verified`, `handoff_accepted`, `delivered`). Events are append-only and ordered by `id`.

### 2.7 Milestone
`{key, label, done, at}`. Always exactly four entries, in order: `planned` "Planned",
`authorized` "Authorized", `in_transit` "In transit", `delivered` "Delivered" (label is "Arrived"
when `kind` is `ride`). `at` is the ISO time the milestone was reached, else `null`.
Mapping: planned = status requested; authorized = accepted/arriving; in_transit = in_progress;
delivered = completed. Top-level `milestone` is one of `planned|authorized|in_transit|delivered|cancelled`
(a cancelled ride keeps the `done` flags it had reached and reports `"cancelled"`).

### 2.8 Handoff (`ride.handoff`, `null` when no offer is open)
`{open:true, meet_address, note, offered_at, offered_by_id, pin?}`; `pin` only for the offering driver.

### 2.9 Quote (also embedded in the receipt)
```json
{"kind":"ride","mode":"dropoff","tier":"standard","base":2.5,"distance_miles":4.5,
 "distance_charge":6.3,"est_minutes":12,"time_charge":3.68,"size_charge":0.0,"relay_charge":0.0,
 "booking_fee":2.5,"min_fare_adjustment":0.0,"total":14.98,
 "lines":[{"key":"base","label":"Base fare","amount":2.5},
          {"key":"distance","label":"Distance (4.5 mi)","amount":6.3},
          {"key":"time","label":"Time (12 min)","amount":3.68},
          {"key":"booking_fee","label":"Booking fee","amount":2.5}]}
```
Hourly: `{kind, mode:"hourly", tier, hourly_rate, hours, time_charge, stop_charge, size_charge:0.0,
relay_charge:0.0, booking_fee, min_fare_adjustment:0.0, total, lines}`. `lines` omit zero rows except
`booking_fee`, and always sum to `total` (+/- 0.01). Line keys: `base, distance, time,
min_fare_adjustment, hourly, stops, size, relay, booking_fee`.

### 2.10 Ride (the central object)

Example, `owner` view of an in-transit relay delivery:
```json
{
 "id":42,"kind":"delivery","mode":"dropoff","tier":"standard","status":"in_progress",
 "milestone":"in_transit",
 "milestones":[{"key":"planned","label":"Planned","done":true,"at":"2026-12-06T18:00:00Z"},
               {"key":"authorized","label":"Authorized","done":true,"at":"2026-12-06T18:00:20Z"},
               {"key":"in_transit","label":"In transit","done":true,"at":"2026-12-06T18:01:05Z"},
               {"key":"delivered","label":"Delivered","done":false,"at":null}],
 "rider_id":7,"driver_id":3,"custodian_id":3,"preferred_driver_id":null,"reserved_until":null,
 "pickup_address":"500 Mission St, San Francisco, CA","pickup_lat":37.7749,"pickup_lng":-122.4194,
 "dropoff_address":"2100 Webster St, Oakland, CA","dropoff_lat":0.0,"dropoff_lng":0.0,
 "stops":[],"preferences":[],"scheduled_time":"","duration_hours":0.0,"distance_miles":6.0,
 "est_minutes":16,"passengers":0,"notes":"",
 "item_desc":"Box of ceramics","item_size":"small","recipient_name":"Sam Lee",
 "recipient_phone":"+14155550123","handoff_instructions":"Ring twice","leave_with":"recipient",
 "relay":true,"consent":false,"share_contact_name":"","share_contact_phone":"",
 "fare_estimate":20.31,"final_fare":0.0,"tip":0.0,"payment_method":"venmo","payment_status":"pending",
 "created_at":"2026-12-06T18:00:00Z","accepted_at":"2026-12-06T18:00:20Z",
 "started_at":"2026-12-06T18:01:05Z","completed_at":null,
 "legs":[{"seq":1,"driver_id":3,"driver_name":"Marcus Lee","status":"active",
          "from":"500 Mission St, San Francisco, CA","to":"2100 Webster St, Oakland, CA"}],
 "custody_events":[{"id":101,"ts":"2026-12-06T18:00:00Z","type":"created","actor_id":7,
                    "actor_name":"Dana Kim","actor_role":"rider","note":"","verified":false}],
 "flag":null,"handoff_open":false,"handoff":null,"has_proof":false,
 "driver":{"id":3,"name":"Marcus Lee","rating":4.9,"rating_count":20,"avatar_color":"#5B8DEF",
           "current_lat":37.779,"current_lng":-122.417,"hourly_rate":42.0,
           "vehicle":{"id":3,"driver_id":3,"make":"Toyota","model":"Camry","year":2022,
                      "color":"Silver","plate":"DEMO-101","seats":4,"tier":"standard","is_default":true},
           "is_demo":true},
 "my_rating":null,
 "pins":{"pickup":"4821","delivery":"0937"},"share_token":"9f2c41d7a05be613"
}
```
Field notes:
- Baseline fields keep their previous names and types: `id, rider_id, driver_id, mode, tier,
  pickup_*, dropoff_*, stops [{address,lat,lng}], preferences [string], scheduled_time,
  duration_hours, distance_miles, passengers, notes, status, fare_estimate, final_fare,
  payment_method, payment_status, created_at, driver, rider`.
- `driver_id` is the **current custodian** (changes on a relay hand-off; after completion it is the
  driver who finished). `custodian_id` always equals `driver_id` (explicit alias). `null` until accepted.
- `reserved_until`: ISO time (`created_at + 120 s`) until which only `preferred_driver_id` may see/accept the ride; `null` when there is no preferred driver or the window has passed.
- `fare_estimate` is fixed at creation (plus the relay rule in SPEC 5.4). `final_fare` is `0.0` until
  completed, then equals the amount billed. UIs show `final_fare || fare_estimate`.
- `pins` (owner only): `{pickup, delivery}` for deliveries while the status is requested through
  in_progress; `null` for other kinds and after completion/cancellation (PINs are purged). `share_token`
  is a string for every kind (owner view).
- `flag`: `null` or the text of the latest exception reason. `handoff_open` mirrors `handoff != null`.
- `rider` appears only in `involved` and `browse` views. `my_rating` is `{stars,tip,comment,at}` or `null`.
- For non-delivery kinds `item_size`, `leave_with` are `""` and `relay` is `false`.
- `started_at`: when the status became in_progress; `null` before.

### 2.11 Other
- **Payment** (history): `{id, ride_id, amount, method, status, reference, created_at}`; `status` is
  `pending|paid|failed`; `reference` is a short label (`"demo"`, `"cash"`, `"self-reported"`, `"stripe"`),
  never a handle, deeplink or provider id.
- **FuelLog**: `{id, driver_id, date, gallons, price_per_gallon, total, odometer, station, created_at}`;
  `odometer` is an integer or `null`.

---------------------------------------------------------------------------------------------------

## 3. Endpoints

Index (A = authentication required):

| Method | Path | A | Summary |
|--------|------|---|---------|
| GET | /health | no | liveness + demo flag |
| POST | /demo/login | no | auto-login seeded demo accounts (demo mode only) |
| POST | /auth/signup | no | create account |
| POST | /auth/login | no | log in |
| GET / PUT / DELETE | /auth/me | yes | profile / update / anonymise account |
| POST | /rides/quote | no | price a trip |
| GET | /rides/nearby | yes | online drivers near a point |
| POST | /rides | yes | create a ride, delivery or freight request |
| GET | /rides | yes | my requests (as rider) |
| GET | /rides/available | yes (driver) | open requests |
| GET | /rides/driving | yes | jobs I have driven or am driving |
| GET | /rides/handoffs | yes (driver) | open relay hand-off offers |
| GET | /rides/{id} | yes | one ride |
| POST | /rides/{id}/accept | yes (driver) | take a request |
| POST | /rides/{id}/status | yes | advance or cancel |
| POST | /rides/{id}/cancel | yes | cancel |
| POST | /rides/{id}/pickup | yes (driver) | PIN-verified pickup (deliveries) |
| POST | /rides/{id}/handoff/offer | yes (driver) | offer relay hand-off |
| POST | /rides/{id}/handoff/accept | yes (driver) | accept relay hand-off with PIN |
| POST | /rides/{id}/handoff/cancel | yes (driver) | withdraw the offer |
| POST | /rides/{id}/deliver | yes (driver) | PIN-verified delivery + proof |
| POST | /rides/{id}/exception | yes (driver) | log a problem |
| GET | /rides/{id}/custody | yes | chain-of-custody timeline |
| GET | /rides/{id}/proof | yes | proof-of-delivery image |
| POST | /rides/{id}/rate | yes | rate and tip |
| GET | /rides/{id}/receipt | yes | structured receipt |
| POST | /rides/{id}/pay | yes (rider) | start/complete payment |
| POST | /rides/{id}/pay/confirm | yes (rider) | confirm payment |
| GET | /payments/methods | no | payment method availability |
| GET | /payments/history | yes | my payments |
| GET | /track/{share_token} | no | public tracking |
| POST | /drivers/online | yes (driver) | online toggle + position |
| GET / POST | /drivers/vehicles | yes (driver) | list / add vehicle |
| DELETE | /drivers/vehicles/{id} | yes (driver) | remove vehicle |
| GET | /drivers/earnings | yes (driver) | earnings |
| GET / POST | /drivers/fuel | yes (driver) | list / add fuel log |
| DELETE | /drivers/fuel/{id} | yes (driver) | delete fuel log |
| GET | /drivers/fuel/summary | yes (driver) | fuel totals |

Routing: static segments win over `{id}` (`/rides/available` is never read as an id); `{id}` is digits only.

### 3.1 System

**GET /health** -> `200 {"ok":true,"status":"ok","service":"rideshareb","version":"1.0.0","db":true,"demo":true}`.
Creates the database on first call. If SQLite cannot be opened: `503` with `ok:false, status:"error", db:false`.
Clients read `demo` once at start-up to show the Demo ribbon.

**POST /demo/login** `{"as":"rider"|"driver"}` -> `200 {token, user, expires_in}` for the seeded accounts
`demo-rider@youseesolutions.com` / `demo-driver@youseesolutions.com` (both `role:"both"`, `is_demo:true`).
`400` bad `as`; `404` when demo mode is off. Counts in the `write` bucket, not `login`.

### 3.2 Auth

**POST /auth/signup** `{name, email, phone?, password, role?}` -> `201 {token, user, expires_in}`.
Rules: `name` 1-60 chars; `email` valid, <=120, stored lower-case; `phone` <=24 chars of `0-9+()-. `;
`password` 8-72 bytes; `role` `rider|driver|both` (default `rider`; else `400`). `409 "An account with that email already exists"`; `422` for the rest.

**POST /auth/login** `{email, password}` -> `200 {token, user, expires_in}`; `401 "Incorrect email or password"`
(same message and similar timing for unknown email; demo drivers cannot log in).

**GET /auth/me** -> `200 user`.

**PUT /auth/me** any of `{name, phone, default_payment_method, hourly_rate, role}` -> `200 user`.
`400` for unknown enum; `422` for `hourly_rate` outside 10-500, bad `name`/`phone`;
`409` when switching `role` to `rider` while holding a live job (accepted/arriving/in_progress as current custodian);
a switch to `rider` also sets `is_online` false.

**DELETE /auth/me** `{"password":"..."}` -> `200 {"ok":true}`. Anonymises the account (SPEC 7.3) and
invalidates every token. `403 "Incorrect password"` (not 401, so the client keeps its session),
`403 "Demo accounts cannot be deleted"`, `409 "Finish or cancel your active rides first"`
(rider with a ride in requested..in_progress, or driver who is the current custodian of a live job).

### 3.3 Quote and discovery

**POST /rides/quote** (no auth) `{kind?, mode?, tier?, distance_miles?, duration_hours?, stops?, hourly_rate?, item_size?, relay?}`
-> `200 Quote` (2.9). Defaults: `kind:"ride"`, `mode:"dropoff"`, `tier:"standard"` (`"cargo"` when `kind` is `freight`), numbers `0`, `stops:0`,
`hourly_rate:45`, `item_size:"small"`, `relay:false`. `400` bad enum; `422` when `kind=delivery` and
`mode=hourly`, when `kind=freight` and `tier!="cargo"`, when `kind=ride` and `tier="cargo"`, or when
`distance_miles` is outside 0-500, `duration_hours` outside 0-24, `stops` outside 0-10, `hourly_rate` outside 10-500.
`item_size` and `relay` only affect `kind=delivery`. Formulas: SPEC section 5.

**GET /rides/nearby?lat=&lng=&tier=** (default `37.7749,-122.4194`; `tier` optional) -> `200 [ ... ]`, at most 20,
nearest first, excluding the caller. Item:
`{id, name, rating, rating_count, avatar_color, lat, lng, hourly_rate, eta_min, distance_mi, vehicle, is_demo}`
where `name` is "First L.", `vehicle` is a Vehicle with `plate` set to `""`, `lat/lng` rounded to 5 decimals,
`eta_min = max(2, round(distance_mi / 0.4))`. Includes real drivers with `is_online` and, in demo mode, the
five seeded demo drivers whose positions drift deterministically with time (SPEC 6.3). `400` bad `tier`; `422` bad `lat`/`lng`.

### 3.4 Rides: create, list, drive, lifecycle

**POST /rides** -> `201 Ride (owner view)`. Request:

| Field | Type / rule |
|-------|-------------|
| `kind` | `ride|delivery|freight`, default `ride` |
| `mode` | `dropoff|hourly`, default `dropoff`; deliveries must be `dropoff` (`422` otherwise) |
| `tier` | `standard|xl|lux|cargo`. `ride`: not cargo. `freight`: must be `cargo`. `delivery`: any. Default `standard` (`cargo` for freight) |
| `pickup_address` | required, 1-200 chars |
| `pickup_lat`, `pickup_lng` | numbers in range, default SF centre `37.7749, -122.4194` |
| `dropoff_address` | required for `dropoff` mode (1-200); `""` for hourly |
| `dropoff_lat`, `dropoff_lng` | default `0`; `0` means unknown. When both are non-zero the server computes the distance by haversine (R=3958.8 mi), else it uses `distance_miles` |
| `stops` | `[{address (<=200), lat?, lng?}]`, at most 8; charged only in hourly mode |
| `preferences` | up to 12 strings, each <=40 chars |
| `scheduled_time` | `""` (now) or ISO-8601 **with offset** (`2026-12-07T09:30:00-08:00` or `...Z`), <=40 chars. Must be >= now+15 min and <= now+30 days, else `422` (a value without offset or unparseable is also `422`) |
| `duration_hours` | hourly: 1 to 24 (steps of 0.5), else `422`; ignored for dropoff |
| `distance_miles` | 0 to 500 (dropoff) |
| `passengers` | `ride`: 1-8 (default 1); `freight`: 0-3 (default 0); `delivery`: forced to 0 |
| `notes` | <=300 chars |
| `payment_method` | `stripe|cashapp|venmo|paypal|zelle|cash`; default = the user's `default_payment_method`. `400` unknown; `422` "Payment method not available" when demo is off and the method is not configured (`cash` always OK) |
| `consent` | bool. **Required true** for `kind=ride`, and for `kind=freight` when `passengers >= 1`; else `422` "Consent is required to share trip status with your driver" |
| `share_contact_name` (<=60), `share_contact_phone` (<=24) | optional trusted contact; stored and shown to the driver only. The server never contacts them: the rider shares the tracking link themselves |
| `preferred_driver_id` | optional driver user id ("find a car"); `422` if unknown/not a driver/self |
| delivery only: `item_desc` | required, 1-120 |
| `item_size` | `small|medium|large`, default `small` (`400` otherwise) |
| `recipient_name` | required, 1-60 |
| `recipient_phone` | optional, <=24 chars of `0-9+()-. ` |
| `handoff_instructions` | optional, <=200 |
| `leave_with` | `recipient|door`, default `recipient`. `door` requires a proof photo at delivery |
| `relay` | bool, default false: allow a driver-to-driver hand-off at a meet point |
| freight only: `item_desc` | optional, <=120 (what is being moved) |

The server computes `fare_estimate` from the same Quote formulas (the client never sends a price), sets
`status:"requested"`, creates `share_token` for every kind, `pickup_pin` and `delivery_pin` for deliveries,
writes a `created` custody event. Hourly fare uses `hourly_rate = preferred driver's hourly_rate` when
`preferred_driver_id` is set, else 45.00. `409 "You have too many open requests"` when the rider already
has 5 rides in requested..in_progress.

**GET /rides?status=&kind=&limit=** -> `200 [Ride]` (owner view), my rides as rider, newest first. `limit` 1-100
(default 100). `400` bad `status`/`kind`.

**GET /rides/available?kind=&tier=&limit=** (driver) -> `200 [Ride]` (browse view): `status=requested`, newest
first, `limit` <= 50 (default 50). Excludes rides the caller owns. A ride with `preferred_driver_id` is listed only
for that driver while `now < created_at + 120 s`; afterwards for everyone. Scheduled rides are included
(`scheduled_time` non-empty: the UI shows a "Scheduled" badge). `403` when not a driver.

**GET /rides/driving?status=** -> `200 [Ride]` (involved view): rides where the caller has (or had) a leg, newest
first, max 100. A live job for the caller is a ride with `driver_id == me` and status in accepted/arriving/in_progress.

**GET /rides/handoffs** (driver) -> `200 [Ride]` (browse view with `handoff` present, **no pin**): rides with an open
offer, `status=in_progress`, whose current custodian is not the caller and whose rider is not the caller.

**GET /rides/{id}** -> `200 Ride`. View: `owner` for the rider; `involved` for a driver with a leg; `browse` for any
other driver only while the ride is `requested` (and visible to them per the reservation rule) or has an open
hand-off offer; everyone else `403 "Not allowed"`. `404 "Ride not found"`.

**POST /rides/{id}/accept** (driver; no body) -> `200 Ride` (involved). Sets `driver_id`, `status:"accepted"`,
creates leg 1 and an `accepted` event. `403` not a driver / `"You cannot accept your own ride"` / reserved for
another driver; `409 "Ride is no longer available"` unless `status=requested` (the update is atomic, one winner).

**POST /rides/{id}/status** `{"status": "arriving"|"in_progress"|"completed"|"cancelled"|"accepted"}` -> `200 Ride`
(caller's view).
- Only the **assigned** driver (`driver_id`) may advance: `accepted -> arriving -> in_progress -> completed` (strictly
  one step at a time). The rider may send only `cancelled` (else `403 "Riders can only cancel"`). Anyone else `403`.
- `kind=delivery`: `in_progress` and `completed` are refused with `409 "Deliveries must be advanced with the pickup and delivery PIN"`.
- `cancelled` follows the cancel rules below; `accepted` or any non-adjacent move: `409 "Invalid status transition: <from> -> <to>"`.
  `400` for a value outside the five names.
- On `completed`: `completed_at` set, `final_fare` set (SPEC 5.4), custody event `completed`, last leg `completed`,
  and `payment_status` becomes `paid` (plus a Payment row `reference:"cash"`) when the method is `cash`.

**POST /rides/{id}/cancel** `{reason?<=200}` (body optional) -> `200 Ride`. Allowed from `requested`, `accepted`,
`arriving` by the rider or the assigned driver; from `in_progress` **only by the assigned driver**. Else `403`/`409
"Ride already finished"`. Writes a `cancelled` event, closes any open hand-off, purges PINs.

### 3.5 Delivery and custody endpoints

All return `200 Ride` (involved view of the caller) unless stated. PINs are 4-digit strings; malformed PIN `422 "PIN must be 4 digits"`
(not counted as an attempt); wrong PIN `422 "Incorrect PIN. N attempts left."`; locked `429 "Too many wrong PIN attempts. Try again in N minutes."` with `Retry-After`.

**POST /rides/{id}/pickup** `{pin}`: the assigned driver; `kind=delivery` only (`409` otherwise); `status` must be `arriving`
(`409`). The pickup PIN is the code the sender gives the driver. Success: `status:"in_progress"`, `started_at` set,
event `pickup_verified` (`verified:true`).

**POST /rides/{id}/handoff/offer** `{meet_address (1-200), note? (<=200)}`: current custodian only; requires `relay=true`
(`409 "Relay hand-off was not enabled for this delivery"`), `status=in_progress` (`409`), no open offer (`409`), fewer
than 4 legs (`409`). Creates `handoff_pin` and returns **Ride with `handoff.pin` visible to the caller**. Event `handoff_offered`.

**POST /rides/{id}/handoff/accept** `{pin}`: any other driver (not the custodian, not the rider); an offer must be open (`409`).
On the right PIN custody transfers: previous leg `handed_off` (its `to` = meet address), new leg `seq+1` for the caller with
`from` = meet address and `to` = drop-off, `driver_id`/`custodian_id` = caller, offer closed, event `handoff_accepted`
(`verified:true`). Status stays `in_progress`. The fare is unchanged (SPEC 5.4 covers more than 2 legs).

**POST /rides/{id}/handoff/cancel** (no body): the current custodian withdraws an open offer (`409` if none). Event `handoff_cancelled`.

**POST /rides/{id}/deliver** `{pin, note? (<=200), photo?}`: current custodian; `kind=delivery`; `status=in_progress`.
`photo` is a data URL `data:image/jpeg;base64,...` or `data:image/png;base64,...`; decoded size <= 400 KB (`422`),
verified with `getimagesizefromstring` (must be a real JPEG/PNG, each side 16-8000 px, else `422`); stored as a file
in the data directory and **never** web-served. `leave_with="door"` requires a photo (`422 "A proof photo is required when leaving at the door"`).
Success: `status:"completed"`, `completed_at`, `final_fare`, last leg `completed`, event `delivered` (`verified:true`, note = `note`),
`has_proof` true when a photo was stored, any open hand-off closed, PINs purged, cash method becomes `paid`.

**POST /rides/{id}/exception** `{reason (3-200)}`: current custodian, `status` in accepted/arriving/in_progress (`409`
otherwise). Sets `flag` to the reason, event `exception`; status unchanged. The flag stays on the record.

**GET /rides/{id}/custody** -> `200 {ride_id, kind, status, custodian_id, custodian_name, legs:[Leg], events:[CustodyEvent]}`. Allowed for the rider and any
driver who has had a leg; `403` otherwise. Works for every kind (non-delivery kinds have created/accepted/arriving/started/completed events).

**GET /rides/{id}/proof** -> `200` with the image bytes (`Content-Type: image/jpeg|image/png`, `Cache-Control: private, no-store`,
`X-Content-Type-Options: nosniff`) for the rider or a driver with a leg; `404` when there is no proof or the file was purged
(30 days after completion). Browsers cannot attach the token to an `<img src>`: the frontend fetches it with the
`Authorization` header and shows a `blob:` URL.

### 3.6 Ratings and receipts

**POST /rides/{id}/rate** `{stars (1-5 integer), tip? (0-100, 2 decimals), comment? (<=200)}` -> `200
{"ok":true,"stars":5,"tip":2.0,"comment":"","ratee":{"id":3,"rating":4.92,"rating_count":21}}`.
`status` must be `completed` (`409`). The rider rates `driver_id` (the final custodian); any driver with a leg rates the rider.
Once per rater per ride (`409 "You already rated this ride"`). A tip from a driver is `422 "Only riders can tip"`.
Updates `rating_sum/rating_count` and `rating = round(sum/count, 2)`. The tip is stored on the ride (`tip`), is 100% the
driver's, and is included in the amount `/pay` charges when the rating is submitted **before** paying (SPEC 5.5).

**GET /rides/{id}/receipt** -> rider or involved driver (else `403`):
```json
{"receipt_no":"RB-000042","ride_id":42,"kind":"delivery","mode":"dropoff","tier":"standard","status":"completed",
 "final":true,"issued_at":"2026-12-06T18:02:15Z","created_at":"2026-12-06T18:00:00Z","completed_at":"2026-12-06T18:02:15Z",
 "pickup_address":"500 Mission St, San Francisco, CA","dropoff_address":"2100 Webster St, Oakland, CA",
 "scheduled_time":"","driver_name":"Marcus Lee","leg_count":2,
 "lines":[{"key":"base","label":"Base fare","amount":2.5},{"key":"distance","label":"Distance (6 mi)","amount":8.4},
          {"key":"time","label":"Time (16 min)","amount":4.91},{"key":"relay","label":"Relay hand-off","amount":2.0},
          {"key":"booking_fee","label":"Booking fee","amount":2.5}],
 "fare_total":20.31,"tip":2.0,"total":22.31,
 "payment_method":"venmo","payment_label":"Venmo","payment_status":"paid","paid_amount":22.31,"demo":true}
```
`final` is false until completed (then `fare_total` is the estimate). `lines` is the Quote `lines` captured at creation, plus a
`relay_extra` line when more than 2 legs were billed. `paid_amount` is the sum of paid Payments; `demo` is true when the payment was simulated.

### 3.7 Payments

**GET /payments/methods** (no auth) -> always six items in this order: `stripe, cashapp, venmo, paypal, zelle, cash`:
`{"method":"venmo","label":"Venmo","enabled":false,"live":false,"selectable":true,"note":"Demo - simulated","handle_hidden":true}`.
`enabled` is true for `cash` and for any method with server configuration (a valid handle; Stripe needs a secret key);
`live === enabled` (both exist so clients may use either). `selectable` = `enabled || demo`. `note` is
`"Demo - simulated"` for a non-enabled method in demo mode, else `""`. Handles are never returned here. Labels:
"Credit / Debit Card", "Cash App", "Venmo", "PayPal", "Zelle", "Cash". Clients grey out `enabled:false` methods, show `note`,
and still allow selecting them when `selectable` is true.

**GET /payments/history** -> `200 [Payment]`, caller's payments, newest first, max 100.

**POST /rides/{id}/pay** (rider only, no body). The ride must be `completed` (`409 "Payment is available after the trip is completed"`);
cancelled rides: `409`. Amount = `final_fare + tip`. Idempotent: when already paid it returns `200` with `payment_status:"paid"`,
`already_paid:true` and creates nothing. Response keys: `ride_id, amount, method, label, payment_status, demo, handle, deeplink, instructions`
plus the case-specific keys below.

| Case | `payment_status` | Details |
|------|------------------|---------|
| Method not configured (demo mode) | `paid` | `demo:true`, `handle:""`, `deeplink:""`, `instructions:"Demo mode - no money moves"`. Payment row `reference:"demo"` |
| Cash App / Venmo / PayPal / Zelle configured | `pending` | `demo:false`, `handle` and `deeplink` built from the configured handle (Zelle: `deeplink:""`), `instructions` text, `confirm_required:true`. Becomes `paid` only after `/pay/confirm` (honour system: the rider says "I paid"; the platform cannot see the transfer) |
| Stripe configured | `pending` | `checkout_url`, `session_id`, `confirm_required:true`. The server creates a Stripe Checkout Session with curl using the configured secret (SPEC 5.6) |
| Cash | `paid` | Cash is auto-paid when the ride completes; response has `already_paid:true`, `instructions:"Pay your driver in cash."` |
| Not configured and demo off | - | `409 "This payment method is not available"` |

**POST /rides/{id}/pay/confirm** (rider only) -> `200 {ride_id, amount, method, label, payment_status:"paid"}`.
- Handle methods: body `{}`; needs a pending Payment from `/pay` (`409 "Start payment first"`); sets Payment and ride `paid`.
- Stripe: body `{session_id}` must equal the session stored for this ride (`422` otherwise); the server fetches the session from Stripe
  and requires `payment_status=="paid"`, `client_reference_id==ride id`, currency usd and `amount_total==cents` (else `409 "Payment not completed yet"`;
  Stripe unreachable `502`).
- Simulated, cash, or already paid: idempotent `200`.

### 3.8 Public tracking (no auth)

**GET /track/{share_token}** -> `200`:
```json
{"kind":"delivery","milestone":"in_transit",
 "milestones":[{"key":"planned","label":"Planned","done":true,"at":"2026-12-06T18:00:00Z"},
               {"key":"authorized","label":"Authorized","done":true,"at":"2026-12-06T18:00:20Z"},
               {"key":"in_transit","label":"In transit","done":true,"at":"2026-12-06T18:01:05Z"},
               {"key":"delivered","label":"Delivered","done":false,"at":null}],
 "status":"in_progress","eta_text":"In transit - about 9 min left","driver_first_name":"Marcus",
 "vehicle_summary":"Silver Toyota Camry","pickup_area":"San Francisco, CA","dropoff_area":"Oakland, CA",
 "updated_at":"2026-12-06T18:01:05Z"}
```
Exactly these keys, nothing more: no ids, PINs, phones, plate, item text, notes, proof, or exact addresses.
`driver_first_name` and `vehicle_summary` (`"<color> <make> <model>"`) are `null` before a driver accepts. Area rule (SPEC 5.7):
the part of the address after the first comma (skipping a leading unit segment), else the first 3 words with digit-bearing words removed.
`eta_text` values: requested "Waiting for a driver" (scheduled: "Scheduled - waiting for a driver"); accepted "Driver assigned";
arriving "Driver arriving at pickup"; in_progress "In transit - about N min left" (N = max(1, est_minutes minus minutes since started)),
"In transit - arriving shortly" when overdue, hourly "In progress"; completed "Delivered" (delivery) or "Completed";
cancelled "Cancelled". `404 {"detail":"Tracking link not found"}` for an unknown/malformed token or one expired
14 days after completion/cancellation. Rate limited (`track`). Reading it advances demo rides lazily (SPEC 6).

### 3.9 Driver endpoints

All need a driver role, else `403 "Switch your account to driver mode first"`.

**POST /drivers/online** `{is_online, lat?, lng?}` -> `200 {is_online, lat, lng}`. Call again with new coordinates to update position.
**GET /drivers/vehicles** -> `200 [Vehicle]`. **POST /drivers/vehicles** `{make, model, year?, color?, plate?, seats?, tier?}` -> `201 Vehicle`.
`make`/`model` 1-40 required, `year` 1980..next year (default 2020), `color` <=24, `plate` <=12, `seats` 1-15 (default 4, cargo 2),
`tier` default `standard` (`400` unknown). The first vehicle is the default. `409 "Vehicle limit reached"` above 5.
**DELETE /drivers/vehicles/{id}** -> `200 {"ok":true}`; `404` if not yours; if the default is removed the lowest remaining id becomes default.

**GET /drivers/earnings** -> `200`:
```json
{"completed_trips":12,"gross":400.0,"service_fee":60.0,"take_home":358.0,"tips":18.0,"fuel_spend":64.2,
 "net_after_fuel":293.8,"jobs_by_kind":{"ride":8,"delivery":3,"freight":1}}
```
Per completed ride the caller drove, the caller's share is `final_fare / number_of_legs`; `gross = sum(shares)`, `service_fee = round(gross*0.15,2)`,
`take_home = round(gross*0.85, 2) + tips` (100% of tips from rides where the caller was the final driver), `net_after_fuel = take_home - fuel_spend`
(rounded to 2 decimals). `jobs_by_kind` counts completed jobs per kind that include one of the caller's legs.

**POST /drivers/fuel** `{date?, gallons, price_per_gallon, total?, odometer?, station?}` -> `201 FuelLog`. `date` `YYYY-MM-DD` (default today UTC, not
more than 1 day in the future); `gallons` 0 < g <= 200; `price_per_gallon` 0 < p <= 20; `total` optional (default `round(gallons*price,2)`; when
given it must be within 1.00 of that); `odometer` integer 0-2,000,000 or omitted; `station` <=60. Max 2,000 logs per driver (`409`).
**GET /drivers/fuel?limit=** -> `200 [FuelLog]`, newest `date` then `id` first, `limit` 1-200 (default 100).
**DELETE /drivers/fuel/{id}** -> `200 {"ok":true}`; `404` if not yours.
**GET /drivers/fuel/summary** -> `200 {"spend":64.2,"gallons":18.4,"avg_price":3.489,"logs_count":4}`; `avg_price = round(spend/gallons, 3)` (0 when no logs).

---------------------------------------------------------------------------------------------------

## 4. State machine summary

```
requested --accept--> accepted --status--> arriving --status--> in_progress --status--> completed      (ride, freight)
                                                      --pickup(PIN)-> in_progress --deliver(PIN)--> completed   (delivery)
requested|accepted|arriving --cancel (rider or assigned driver)--> cancelled
in_progress --cancel (assigned driver only)--> cancelled
in_progress (delivery, relay=true): handoff/offer -> handoff/accept(PIN) -> same status, new custodian
```
`completed` and `cancelled` are final. Every transition appends a custody event and bumps the ride's `updated_at`.
Full actor/transition table: SPEC 4.

## 5. Changes from the previous API (intentional)

| Area | Before | Now |
|------|--------|-----|
| Errors | pydantic lists with 422 | `{"detail": string}`; state conflicts are `409` (ride taken, finished, duplicate email) |
| Timestamps | naive local-looking ISO | ISO UTC with `Z` |
| `/rides/nearby` | public, full driver names and plates | auth required, "First L.", no plate |
| `ride.rider` for drivers | full user incl. email, phone | RiderMini; phone only to the assigned driver while live |
| `GET /rides/{id}` | any driver could read any ride | only parties, or drivers who may see an open request / hand-off |
| Status changes | any party, any order | only the assigned driver, one step at a time; riders only cancel |
| `POST /rides/{id}/pay` | marked handle payments paid at once | `pending` until `/pay/confirm`; simulated unless configured; completed rides only |
| `/payments/methods` | returned business handles | never returns handles; availability flags and notes |
| Tiers | standard, xl, lux | adds `cargo` |
| Auth | PBKDF2, id-only token, 6-char passwords | `{uid,exp}` signed token, 7 day expiry, password_hash, 8+ chars, rate limits |
| Fare for hourly rides | used the rider's own `hourly_rate` field | 45.00 base (or the preferred driver's rate), tier multiplier applied |
| Ride create | `dropoff_address` optional | required for dropoff mode; consent required for rides |
| Account | no deletion | `DELETE /auth/me` anonymises |
