# RideshareB API contract v1.1.0

RideshareB, by You See Solutions. Ride. Hire by the hour. Hand off deliveries.

This file is the single source of truth for the PHP backend (`server/api`) and the React frontend
(`frontend/src`). They are built in parallel from it. If code and this file disagree, this file wins
and the code is fixed. Companion document: `docs/SPEC.md` (schema, state machines, pricing, demo
behaviour, UI, tests). Section 5.2 lists what changed from the v1.0 draft.

Contents: 1 Conventions, 2 Objects, 3 Endpoints, 4 State machine summary, 5 Changes.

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
- `HEAD` behaves like `GET` without a body. Unknown path: `404 {"detail":"Not found"}`. Known path,
  wrong method: `405 {"detail":"Method not allowed"}` with an `Allow` header.
- Body size limit 64 KB, except `POST /rides/{id}/deliver` (700 KB). Larger: `413`.

### 1.2 Authentication

- Header: `Authorization: Bearer <token>`. The client also sends the same value in `X-RB-Authorization`
  (some shared hosts strip or replace `Authorization`). The server inspects, in this order, `Authorization`,
  `HTTP_AUTHORIZATION`, `REDIRECT_HTTP_AUTHORIZATION`, `X-RB-Authorization` and uses the **first source whose
  value matches** `/^Bearer\s+(\S+)$/i`. A source holding anything else (for example Basic credentials injected
  by the host or a WAF) is skipped, not treated as an error. No match: `401 "Not authenticated"`.
- Token = `b64url(payloadJSON) + "." + b64url(hmac)`. `payloadJSON` is exactly `{"uid":<int>,"exp":<int>}`;
  `hmac` = HMAC-SHA256 over the ASCII string `b64url(payloadJSON)` with the key from the secret file (SPEC 2.4).
  `b64url` = base64url, no padding. Lifetime 7 days (`exp = now + 604800`); throwaway demo accounts get 24 hours
  (`exp = now + 86400`).
- Verification order (any failure is `401 "Invalid or expired token"`): total length <= 300 characters; exactly one
  `.`; both halves strictly decoded base64url (alphabet `A-Za-z0-9_-` only, canonical re-encoding must match);
  HMAC compared with `hash_equals` **before** the payload is JSON-decoded; payload must decode to an object with
  exactly the keys `uid` and `exp`, both PHP integers (a string `"7"` or a float is rejected); `exp > now`.
- Account checks after the signature: the user exists, is not deleted (anonymised), is not a demo account while
  demo mode is off, and its throwaway demo lifetime (`expires_at`) has not passed.
- **Revocation.** Each user has `tokens_valid_after` (epoch). The issue time is derived as `iat = exp - 604800`;
  a token with `iat <= tokens_valid_after` is rejected. `POST /auth/logout-all` and `PUT /auth/password` set
  `tokens_valid_after = now`; the fresh token returned by `PUT /auth/password` is issued with
  `exp = now + 604801` so its derived `iat` is strictly later. Account deletion kills every token. Ordinary logout
  on one device just discards the token client-side (stateless). Demo accounts cannot use either endpoint.
- Password: 8 to 72 bytes. Stored with `password_hash` (argon2id when available, else bcrypt).
- Authenticated endpoints answer `401 {"detail":"Not authenticated"}` or `401 {"detail":"Invalid or expired token"}`.
  On any `401` the client clears its token.
- "Driver" in this document means a user with `role` of `driver` or `both`. "Rider" means any authenticated user
  acting as the owner of a ride. "Live driver" means online with a fresh heartbeat (1.7).

### 1.3 Errors

Body is always `{"detail": "<human readable message>"}`. Validation errors may add
`"field": "<request field name>"`. `detail` is always a string (never a list).

| Code | Meaning in this API |
|------|---------------------|
| 400 | Body is not valid JSON, not an object, not valid UTF-8; or an **enum** value is unknown (`kind`, `mode`, `tier`, `role`, `payment_method`, `item_size`, `leave_with`, `status`, `as`, `reason`, `which`) |
| 401 | Missing/invalid/expired/revoked token, deleted account, wrong email or password at login |
| 403 | Authenticated party who lacks the needed role or right: not a driver, rider calling a driver action on their own ride, wrong password on a password-checked action, demo account protected |
| 404 | Unknown route; unknown resource; **a ride (or offer) the caller may not see is reported as not found** (never 403, so ids cannot be enumerated); demo endpoints when demo is off |
| 405 | Method not allowed |
| 409 | State conflict or precondition: illegal status transition, ride already taken, driver not eligible (offline, no suitable vehicle, live job), already rated, duplicate email, limits reached, payment not yet possible |
| 413 | Request body too large |
| 422 | JSON is well formed but a value is missing/out of range/badly formatted; wrong PIN; schedule outside the allowed window; unavailable payment method or driver |
| 423 | PIN permanently locked for a ride until the rider issues a new PIN (3.5) |
| 429 | Rate limit, quota, cooldown or PIN lockout. Always sends `Retry-After: <seconds>` |
| 500 | Unexpected error. `{"detail":"Internal server error"}`, no internals leaked |
| 502 | Stripe could not be reached or answered with an error |
| 503 | Database unavailable (`/health` reports it), or demo capacity exhausted |

**Evaluation order** (so behaviour is deterministic): rate limit (429) -> authentication (401) -> resource lookup
**and visibility** (404; anything the caller may not see is "not found") -> role/permission (403) -> body
shape/enum/format (400, 422) -> state and preconditions (409) -> secret checks (PIN lock 429/423, PIN mismatch 422).

Concurrency: every mutating endpoint is atomic (SPEC 2.6). When two requests race, one wins and the other gets the
normal `409` for the state it finds; no endpoint answers `500` for a lost race or a UNIQUE-constraint collision.

### 1.4 Rate limits, quotas and client identity

Limits are stored in SQLite with fixed windows. The **client key** is derived from the client IP (SPEC 2.7):
`REMOTE_ADDR` unless `trust_proxy` is configured, in which case the Nth entry **from the right** of
`X-Forwarded-For` (`trust_proxy_hops`, default 1) after `FILTER_VALIDATE_IP`; IPv6 addresses are keyed by their /64
prefix. Keys are stored hashed, never as raw IPs.

| Bucket | Applies to | Key | Limit |
|--------|-----------|-----|-------|
| `login` | `POST /auth/login` (every attempt) | client | 10 per 10 minutes |
| `login_email` | **failed** logins, checked **before** the password is verified | sha256(lower-case email **and client**) | 10 failures per 15 minutes. A hard lock for the source of the failures only: failures from other addresses never lock the owner out |
| `login_email_all` | **failed** logins, slows guessing spread over many addresses | sha256(lower-case email) | 60 failures per hour; applies only to a client address that has **not** signed in to that account in the last 14 days (a familiar address is never refused for failures from elsewhere) |
| `pwcheck` | **wrong password** on `DELETE /auth/me` and `PUT /auth/password` (also counts into `login`) | user id | 5 failures per 15 minutes |
| `hash_ip` | every costly password hash or verify (login, signup, password change, account deletion) | client | 30 per minute |
| `auth_global` | the same hash operations, circuit breaker for a shared host's CPU | site wide | 120 per minute |
| `signup` | `POST /auth/signup` (every attempt) | client | 5 per hour |
| `demo` | `POST /demo/login` | client | 20 per hour. Capacity never refuses a visitor: one client address keeps at most 6 live partitions (its oldest is deleted to make room) and, at 300 live accounts (config `demo_max_live`), the oldest idle partitions are deleted instead of answering `503` |
| `quote` | `POST /rides/quote` | client | 240 per minute |
| `browse` | `GET /rides/nearby`, `/rides/available`, `/rides/handoffs` | client and user | 60 per minute each; `/rides/nearby` is **10 per minute and 120 per hour per user** |
| `accept_day` | `POST /rides/{id}/accept`, counted after a job is really taken | user | 60 per 24 hours (`429`) |
| `read` | every other authenticated `GET` | client | 600 per minute |
| `write` | every other `POST`/`PUT`/`DELETE` | client | 120 per minute |
| `track` | `GET /track/{share_token}` | client | 60 per minute |
| `ride_create` | `POST /rides` | user | 30 per 24 hours (demo accounts 15) |
| `rider_cancel` | rider cancels of requested rides | user | the 4th cancel within 10 minutes starts a 60 s cooldown on `POST /rides` (`429`) |
| `driver_cancel` | driver cancel from accepted/arriving | user | after 3 within 60 minutes `accept` answers `429` until the oldest ages out |
| PIN guard | pickup, handoff accept, deliver | ride, scope, user | SPEC 4.4 (5 wrong tries then a 10 minute lock; lifetime caps) |

Exceeded: `429 {"detail":"Too many requests. Try again later."}` plus `Retry-After` (the message may be more specific
for quotas and cooldowns). `login_email`, `login_email_all` and `pwcheck` count only failures. `hash_ip` and `auth_global` are spent only
when a hash really runs, after every cheap check (validation, existing e-mail, per-user and per-email limits), and the client
budget is spent first, so a refused request never feeds the shared counter and one address can never fill it alone (30 < 120). Test knobs: config `rate_limit_scale`
and `now_offset` (SPEC 2.3), never set in production.

### 1.5 Types and units

- Ids: integers. `share_token`: 16 lowercase hex characters. PINs: strings of exactly 4 digits
  (`"0042"`, never numbers).
- Timestamps: ISO-8601 UTC with `Z`, whole seconds: `"2026-12-06T18:30:00Z"`. `null` when unset.
  `scheduled_time` is the one exception: it is echoed exactly as the client sent it (with its offset), or `""` for
  "now". The same instant is always also available as `scheduled_at` (ISO UTC) on rides and `scheduled_for` on
  the public tracking object.
- Money: USD, JSON numbers rounded to 2 decimals (`14.98`, `7.0`). Distances in miles, fuel in US gallons.
  Coordinates are decimal degrees.
- Booleans are JSON booleans. Empty text is `""` (never `null`) except where a field says `null`.

### 1.6 Who sees what (viewer views and need-to-know rules)

Ride JSON is built for the caller. Three views exist; an endpoint states which one it returns.
**Visibility is also authorisation**: a ride that is not visible to the caller in any view is `404`.

| Field group | `owner` (the rider) | `involved` (driver who has/had a leg) | `browse` (other eligible drivers: `/rides/available`, `/rides/handoffs`) |
|-------------|---------------------|----------------------------------------|-------------------------------------------------------------------------|
| Core: ids, kind, mode, tier, status, milestones, schedule (`scheduled_time`, `scheduled_at`), `expires_at`, fares, `payment_method`, `payment_status`, `payment_reference`, `item_size`, `leave_with`, `relay`, `preferences`, `passengers`, `duration_hours`, `est_minutes`, `distance_miles`, `stops_count`, `stops_done`, `upcoming` | yes | yes | yes |
| Addresses and coordinates | exact | exact **for the viewer's own leg only** (rule A) | **areas only** (`rb_area`, SPEC 5.7); coordinates rounded to 2 decimals (about 1 km); `stops: []` |
| `item_desc` | yes | yes | `""` |
| Contact and free text: `notes`, `recipient_name`, `recipient_phone`, `handoff_instructions`, `share_contact_*`, `consent`, rider `phone` | yes | only for the **current custodian** once the driver has arrived: status `arriving` or `in_progress` (rule B, staged release below); otherwise `""` / `false` | `""` / `false` |
| `pins`, `share_token` | yes (keys present) | **keys absent** | **keys absent** |
| `handoff.pin` | never | only the driver who offered it | never |
| `legs`, `custody_events` | yes | yes (`legs[].from/to` exact only on the viewer's own leg, areas otherwise) | `[]` |
| `rider` object | omitted | RiderMini (full name; `phone` per rule B and `share_phone`; **first name only** while the stage below applies) | RiderMini with **first name only**, no phone |

**Staged release to the custodian.** Accepting is open to anyone who signs up, so a job does not hand over a person's details at once:
`upcoming` (accepted, `scheduled_at` more than 60 minutes away): pickup and drop-off are **areas** with 2-decimal coordinates, `stops: []`,
no contact fields, rider first name only. Once the job is within the hour the next stage applies and the same call returns it. `enroute`
(accepted and on the way): the **exact pickup** (to get there), the drop-off as an **area**, no `stops`, no contact fields, rider first name only.
From `arriving` ("I've arrived") on: exact addresses, stops, notes, recipient, hand-off instructions, `share_contact_*`, the rider's full name
and, with `share_phone`, the phone. Demo deliveries carry their PIN hint in `handoff_instructions`, so it shows from `arriving` as well.
| `driver` object | yes (live position per rule C) | yes (no position) | `null` |
| `preferred_driver_id`, `reserved_until` | yes | `null` | `null`; the preferred driver gets `reserved_for_me: true` instead |
| `pickup_distance_mi`, `pickup_eta_min` | `null` | `null` | driver-relative (3.4) |
| `my_rating` | yes | yes | `null` |

- **Rule A (need to know).** Exact `pickup_address`/coordinates only for drivers whose leg starts at the pickup
  (leg 1); exact `dropoff_address`/coordinates only for the driver whose leg ends at the drop-off (the final leg).
  A driver whose leg ended in a hand-off sees the drop-off as an area; a second-leg driver sees the pickup as an area.
  Hand-off offers (`browse` view) show the exact **meet address** (`handoff.meet_address`) and areas for everything else
  until the offer is accepted.
- **Rule B (contact data).** Contact details are visible only to the current custodian while the job is live. A
  handed-off driver, and any driver after completion or cancellation, sees `""`. The rider's `phone` is included only
  when the ride's `share_phone` is true (default true for `ride` and `freight`, false for `delivery`).
- **Rule C (live position).** `driver.current_lat/current_lng` are real values only in the `owner` view and only
  while the ride is accepted/arriving/in_progress and the driver's heartbeat is fresh; every other time they are
  `0.0`. Positions are never exposed for past rides.
- Seven days after completion or cancellation, `involved` views reduce all addresses to areas.
- Partition (rule D): demo accounts and real accounts never see each other's rides or drivers (SPEC 6.2). The five
  simulated drivers are the only accounts visible on both sides.

The public tracking endpoint (3.8) is a separate, much smaller shape.

### 1.7 Driver presence ("live")

A driver is **live** only when `is_online` is true **and** `position_at` (set by `POST /drivers/online`, which also
serves as the heartbeat) is within the last 300 seconds. The app sends a heartbeat every 60 s while online and
visible. Going offline clears the stored coordinates. Only live drivers appear in `/rides/nearby`, may be chosen as
`preferred_driver_id`, see `/rides/available` and `/rides/handoffs`, and may accept. A tier/vehicle is "serving" a
ride tier per SPEC 4.6 (standard rides: any non-cargo vehicle; xl: xl or lux; lux: lux; cargo: cargo).

---------------------------------------------------------------------------------------------------

## 2. Objects

### 2.1 User (`user`)
```json
{"id":7,"name":"Dana Kim","email":"dana@example.com","phone":"","role":"rider",
 "default_payment_method":"cash","rating":5.0,"rating_count":0,"avatar_color":"#5B8DEF",
 "is_online":false,"hourly_rate":45.0,"is_demo":false}
```
`role` is `rider|driver|both`. `rating` = running average (5.0 until the first rating). `hourly_rate` is a driver
attribute (default 45.0, allowed 30-100). `default_payment_method` defaults to `cash`. `is_online` is the stored flag
(a driver without a fresh heartbeat is not live even if this is true).

### 2.2 Vehicle
`{id, driver_id, make, model, year, color, plate, seats, tier, is_default}`; `tier` is `standard|xl|lux|cargo`.

### 2.3 DriverMini (`ride.driver`; `/rides/nearby` items use a similar shape, see 3.3)
`{id, name, rating, rating_count, avatar_color, current_lat, current_lng, hourly_rate, vehicle, is_demo}`
where `vehicle` is the **vehicle snapshot taken when this driver's current leg started** (a Vehicle, or `null` before
accept). The driver cannot swap it afterwards, and a vehicle in use by a live leg cannot be deleted.
`current_lat/current_lng`: rule C in 1.6.

### 2.4 RiderMini (`ride.rider`)
`{id, name, rating, rating_count, avatar_color, is_demo}` plus `phone` per rule B in 1.6. Never contains an email.
In the `browse` view `name` is the first name only.

### 2.5 Leg
`{seq, driver_id, driver_name, status, from, to, vehicle}`; `status` is `active|handed_off|completed|cancelled`.
`from`/`to` are address strings (leg 1 `from` = pickup address; after a hand-off the leg's `to` is the meet address
and the next leg's `from` is the meet address; the last leg's `to` is the drop-off). A ride has **at most 2 legs**.
`vehicle` is the snapshot (Vehicle or `null`).

### 2.6 CustodyEvent
`{id, ts, type, actor_id, actor_name, actor_role, note, verified}`.
`type` is one of `created, accepted, arriving, started, pickup_verified, handoff_offered, handoff_cancelled,
handoff_accepted, exception, delivered, completed, cancelled, driver_cancelled, extended, stop_added, stop_reached,
reported, pins_rotated`. `actor_role` is `rider|driver|system` (`system` for expiry and demo-clock actions).
`verified` is true only for events authenticated by a PIN (`pickup_verified`, `handoff_accepted`, `delivered` with a PIN).
Events are append-only and ordered by `id`.

### 2.7 Milestone
`{key, label, done, at}`. Always exactly four entries, in order: `planned` "Planned", `authorized` "Authorized",
`in_transit` "In transit", `delivered` "Delivered" (label is "Arrived" when `kind` is `ride`). `at` is the ISO time the
milestone was reached, else `null`. Mapping: planned = status requested; authorized = accepted/arriving; in_transit =
in_progress; delivered = completed. Top-level `milestone` is one of
`planned|authorized|in_transit|delivered|cancelled` (a cancelled ride keeps the `done` flags it had reached and
reports `"cancelled"`). A ride re-queued after a driver cancel goes back to `planned`.

### 2.8 Handoff (`ride.handoff`, `null` when no offer is open)
`{open:true, meet_address, note, offered_at, offered_by_id, pin?}`; `pin` only for the offering driver.

### 2.9 Quote (also embedded in the receipt)
```json
{"kind":"ride","mode":"dropoff","tier":"standard","base":2.5,"distance_miles":4.5,"distance_source":"estimate",
 "distance_charge":6.3,"est_minutes":12,"time_charge":3.68,"stop_charge":0.0,"size_charge":0.0,"relay_charge":0.0,
 "booking_fee":2.5,"min_fare_adjustment":0.0,"total":14.98,
 "lines":[{"key":"base","label":"Base fare","amount":2.5},
          {"key":"distance","label":"Distance (4.5 mi)","amount":6.3},
          {"key":"time","label":"Time (12 min)","amount":3.68},
          {"key":"booking_fee","label":"Booking fee","amount":2.5}]}
```
Hourly: `{kind, mode:"hourly", tier, hourly_rate, hours, time_charge, stop_charge, size_charge:0.0, relay_charge:0.0,
booking_fee, min_fare_adjustment:0.0, total, lines}`. `distance_source` is `"coordinates"` (computed by the server
from both coordinate pairs, SPEC 5.2) or `"estimate"` (rider-entered). `lines` omit zero rows except `booking_fee`, and
always sum to `total` (+/- 0.01). Line keys: `base, distance, time, min_fare_adjustment, hourly, hourly_actual, stops,
size, relay, booking_fee` (`hourly_actual` appears only on receipts of completed hourly rides, 3.6).
The fare is an **estimate** for single trips (the price shown at booking is the price billed) and a **maximum** for hourly
hires (billed by time used, SPEC 5.4).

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
 "rider_id":7,"driver_id":3,"custodian_id":3,"preferred_driver_id":null,"reserved_until":null,"reserved_for_me":false,
 "pickup_address":"500 Mission St, San Francisco, CA","pickup_lat":37.7749,"pickup_lng":-122.4194,
 "dropoff_address":"2100 Webster St, Oakland, CA","dropoff_lat":0.0,"dropoff_lng":0.0,
 "pickup_distance_mi":null,"pickup_eta_min":null,
 "stops":[],"stops_count":0,"stops_done":0,"preferences":[],
 "scheduled_time":"","scheduled_at":null,"expires_at":null,"upcoming":false,
 "duration_hours":0.0,"distance_miles":6.0,"distance_source":"estimate","est_minutes":16,"passengers":0,"notes":"",
 "item_desc":"Box of ceramics","item_size":"small","recipient_name":"Sam Lee",
 "recipient_phone":"+14155550123","handoff_instructions":"Ring twice","leave_with":"recipient",
 "relay":true,"consent":false,"share_phone":false,"share_contact_name":"","share_contact_phone":"",
 "fare_estimate":20.31,"final_fare":0.0,"tip":0.0,"payment_method":"venmo","payment_status":"pending",
 "payment_reference":"","end_requested_at":null,
 "created_at":"2026-12-06T18:00:00Z","accepted_at":"2026-12-06T18:00:20Z",
 "started_at":"2026-12-06T18:01:05Z","completed_at":null,
 "legs":[{"seq":1,"driver_id":3,"driver_name":"Marcus Lee","status":"active",
          "from":"500 Mission St, San Francisco, CA","to":"2100 Webster St, Oakland, CA",
          "vehicle":{"id":3,"driver_id":3,"make":"Toyota","model":"Camry","year":2022,
                     "color":"Silver","plate":"DEMO-101","seats":4,"tier":"standard","is_default":true}}],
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
- Baseline fields keep their previous names and types: `id, rider_id, driver_id, mode, tier, pickup_*, dropoff_*,
  stops [{address,lat,lng}], preferences [string], scheduled_time, duration_hours, distance_miles, passengers, notes,
  status, fare_estimate, final_fare, payment_method, payment_status, created_at, driver, rider`.
- `driver_id` is the **current custodian** (changes on a relay hand-off; after completion it is the driver who finished).
  `custodian_id` always equals `driver_id`. `null` until accepted (and again after a driver cancel re-queues the ride).
- `preferred_driver_id`/`reserved_until`: owner view only. `reserved_until` = `created_at + 120 s` while a preferred
  driver holds a reservation; `null` otherwise or once the window has passed. Other views: `null`; the preferred driver
  sees `reserved_for_me: true` in browse.
- `scheduled_at`: the instant of `scheduled_time` as ISO UTC (`null` for "now"). `expires_at`: for `status=requested`,
  the instant the request auto-cancels (SPEC 4.5: 30 minutes after it was queued, or 30 minutes after `scheduled_at`);
  `null` otherwise. `upcoming`: true for an accepted ride whose `scheduled_at` is more than 60 minutes away.
- `fare_estimate` is fixed at creation (changed only by `extend`/`stops`). `final_fare` is `0.0` until completed, then
  equals the amount billed (SPEC 5.4); `0.0` for cancelled rides, which are never charged. UIs show
  `final_fare || fare_estimate`. `tip` is the **charged** tip (only a tip given before any payment exists, SPEC 5.5).
- `distance_source`: `coordinates|estimate` (how `distance_miles` was derived); `""` for hourly rides.
- `pins` (owner only): `{pickup, delivery}` for deliveries while the status is requested through in_progress; `delivery`
  is `null` when `leave_with` is `door` (the photo is the proof); `null` for other kinds and after completion or
  cancellation (PINs are purged). `share_token` is a string for every kind (owner view).
- `flag`: `null` or the text of the latest exception or report. `handoff_open` mirrors `handoff != null`.
- `rider` appears only in `involved` and `browse` views. `my_rating` is `{stars,tip,comment,at}` or `null`.
- `stops_count`/`stops_done`: number of intermediate stops and how many the driver has marked reached.
  `end_requested_at`: ISO time the rider asked to end an hourly hire (3.4 `report`), else `null`.
- `payment_reference`: `""` until paid or reported, `reported` while a rider's "I paid" awaits the driver, then `demo|cash|driver-confirmed|stripe`; drivers' UIs label `cash` and
  `cash` payments as unverified.
- `pickup_distance_mi`/`pickup_eta_min` (browse only): distance from the caller's last position to the **rounded**
  pickup point (so it cannot be used to locate the exact address), 0.1 mi steps, and `max(2, round(mi / 0.4))` minutes;
  `null` when the caller's position is unknown.
- For non-delivery kinds `item_size`, `leave_with` are `""` and `relay` is `false`; freight uses `item_size` as a load size.
- `started_at`: when the status became in_progress; `null` before.

### 2.11 Other
- **Payment** (history): `{id, ride_id, amount, method, status, reference, created_at}`; `status` is
  `pending|paid|failed` (`failed` marks a pending payment that was replaced when the rider switched method);
  `reference` is a short label (`"demo"`, `"cash"`, `"reported"`, `"driver-confirmed"`, `"stripe"`), never a handle, deeplink or provider id.
- **FuelLog**: `{id, driver_id, date, gallons, price_per_gallon, total, odometer, station, created_at}`;
  `odometer` is an integer or `null`.

---------------------------------------------------------------------------------------------------

## 3. Endpoints

Index (A = authentication required):

| Method | Path | A | Summary |
|--------|------|---|---------|
| GET | /health | no | liveness + demo flag |
| POST | /demo/login | no | mint a throwaway demo account (demo mode only) |
| POST | /auth/signup | no | create account |
| POST | /auth/login | no | log in |
| POST | /auth/logout-all | yes | revoke every token of this account |
| PUT | /auth/password | yes | change password, returns a fresh token |
| GET / PUT / DELETE | /auth/me | yes | profile / update / anonymise account |
| POST | /rides/quote | no* | price a trip (*auth only with `preferred_driver_id`) |
| GET | /rides/nearby | yes | live drivers near a point |
| POST | /rides | yes | create a ride, delivery or freight request |
| GET | /rides | yes | my requests (as rider) |
| GET | /rides/available | yes (driver) | open requests (coarse) |
| GET | /rides/driving | yes | jobs I have driven or am driving |
| GET | /rides/handoffs | yes (driver) | open relay hand-off offers (coarse) |
| GET | /rides/{id} | yes | one ride |
| POST | /rides/{id}/accept | yes (driver) | take a request |
| POST | /rides/{id}/status | yes | advance or cancel |
| POST | /rides/{id}/cancel | yes | cancel |
| POST | /rides/{id}/report | yes (rider) | record a problem, or ask to end an hourly hire |
| POST | /rides/{id}/extend | yes (rider) | add hours to an hourly hire |
| POST | /rides/{id}/stops | yes (rider) | add a stop |
| POST | /rides/{id}/stops/next | yes (driver) | mark the next stop reached |
| POST | /rides/{id}/pickup | yes (driver) | PIN-verified pickup (deliveries) |
| POST | /rides/{id}/handoff/offer | yes (driver) | offer relay hand-off |
| POST | /rides/{id}/handoff/accept | yes (driver) | accept relay hand-off with PIN |
| POST | /rides/{id}/handoff/cancel | yes (driver) | withdraw the offer |
| POST | /rides/{id}/deliver | yes (driver) | PIN-verified delivery + proof |
| POST | /rides/{id}/exception | yes (driver) | log a problem |
| POST | /rides/{id}/pins/rotate | yes (rider) | issue new PINs |
| POST | /rides/{id}/demo/advance | yes (rider) | demo only: start the simulated driver / scheduled trip now |
| GET | /rides/{id}/custody | yes | chain-of-custody timeline |
| GET | /rides/{id}/proof | yes | proof-of-delivery image |
| POST | /rides/{id}/rate | yes | rate and tip |
| GET | /rides/{id}/receipt | yes | structured receipt |
| POST | /rides/{id}/pay | yes (rider) | start/complete payment |
| POST | /rides/{id}/pay/confirm | yes (rider) | confirm payment |
| GET | /payments/methods | no | payment method availability |
| GET | /payments/history | yes | my payments |
| GET | /track/{share_token} | no | public tracking |
| POST | /drivers/online | yes (driver) | online toggle, position and heartbeat |
| GET / POST | /drivers/vehicles | yes (driver) | list / add vehicle |
| DELETE | /drivers/vehicles/{id} | yes (driver) | remove vehicle |
| GET | /drivers/earnings | yes (driver) | earnings |
| GET / POST | /drivers/fuel | yes (driver) | list / add fuel log |
| DELETE | /drivers/fuel/{id} | yes (driver) | delete fuel log |
| GET | /drivers/fuel/summary | yes (driver) | fuel totals |

Routing: static segments win over `{id}` (`/rides/available` is never read as an id); `{id}` is digits only.

### 3.1 System

**GET /health** -> `200 {"ok":true,"status":"ok","service":"rideshareb","version":"1.1.0","db":true,"demo":true}`.
Creates the database on first call. If SQLite cannot be opened: `503` with `ok:false, status:"error", db:false`.
Clients read `demo` once at start-up to show the Demo ribbon.

**POST /demo/login** `{"as":"rider"|"driver", "pair"?: "<16 hex>"}` -> `200 {token, user, expires_in, pair}`.
Every call **mints a fresh throwaway account** (`name` "Demo Rider"/"Demo Driver", email `demo-<hex>@demo.invalid`, random
unknown password, `role:"both"`, `is_demo:true`, a green Kia Telluride xl vehicle `DEMO-200`) that expires after 24 hours
(`expires_in` 86400) and is deleted with its rides, proofs, fuel logs and vehicles by housekeeping. `pair` is the demo
**partition id**: omitted, the server generates one and returns it; supplied (16 lower-case hex), the new account joins that
partition. Accounts of one pair see each other's rides and drivers; accounts of different pairs, and real accounts, never do
(SPEC 6.2). The frontend keeps the pair in `localStorage` (`rb_demo_pair`) so "Try the demo as driver" after "as rider"
lands in the same partition, and `demo.html` passes one pair to both frames. `400` bad `as`/`pair`; `404` when demo mode
is off; `429` per-IP bucket `demo`; `503 "Demo is busy. Try again later."` above 300 live throwaway accounts or if the simulated accounts cannot be seeded. Counts in the
`demo` bucket, not `login`. Demo accounts cannot change `name`, `phone` or `role` and cannot log in with a password.

### 3.2 Auth

**POST /auth/signup** `{name, email, phone?, password, role?}` -> `201 {token, user, expires_in}`.
Rules: `name` 1-60 chars; `email` valid, <=120, stored lower-case, and **not** in any `.invalid` domain (the reserved
anonymised and demo domains) -> `422`; `phone` <=24 chars of `0-9+()-. `; `password` 8-72 bytes; `role` `rider|driver|both`
(default `rider`; else `400`). `409 "An account with that email already exists"` (including when two signups race: the
UNIQUE collision is a `409`, never `500`); `422` for the rest.

**POST /auth/login** `{email, password}` -> `200 {token, user, expires_in}`; `401 "Incorrect email or password"` (same
message and similar timing for unknown email; demo accounts cannot log in). The per-(email, client) failure lock and, for
unfamiliar addresses, the per-email cap are checked before the hash is verified (1.4); a client that has signed in to the
account before is not refused because of failures from other addresses.

**POST /auth/logout-all** (no body) -> `200 {"ok":true}`. Sets `tokens_valid_after = now`: every token of the account,
including the caller's, stops working. `403 "Demo accounts cannot do that"` for demo accounts.

**PUT /auth/password** `{current_password, new_password}` -> `200 {token, user, expires_in}` (fresh token, all older tokens
revoked). `new_password` 8-72 bytes and different from the current one (`422`). Wrong current password:
`403 "Incorrect password"` and it counts in `pwcheck` (5 failures per 15 min -> `429`). Demo accounts: `403`.

**GET /auth/me** -> `200 user`.

**PUT /auth/me** any of `{name, phone, default_payment_method, hourly_rate, role}` -> `200 user`.
`400` for unknown enum; `422` for `hourly_rate` outside **30-100**, bad `name`/`phone`;
`409` when switching `role` to `rider` while the user is the custodian of a **live** job (accepted/arriving/in_progress that
is not `upcoming`); a switch to `rider` releases the user's `upcoming` accepted jobs back to `requested` (event
`driver_cancelled`) and sets `is_online` false. Demo accounts may only change `default_payment_method` and `hourly_rate`;
`name`, `phone` and `role` answer `403 "Demo accounts cannot change that"`.

**DELETE /auth/me** `{"password":"...", "cancel_active"?: true}` -> `200 {"ok":true}`. Anonymises the account (SPEC 7.3) and
invalidates every token. `403 "Incorrect password"` (not 401, so the client keeps its session; counts in `pwcheck`),
`403 "Demo accounts cannot be deleted"` (they expire on their own), `409 "Finish or cancel your active rides first"` (rider with
a ride in requested..in_progress, or driver who is custodian of a live job; upcoming jobs never block). With
`cancel_active: true` the server first closes everything: the user's rider rides in requested/accepted/arriving/in_progress
become `cancelled` (system note "Account deleted"), jobs they hold as driver in accepted/arriving are re-queued and
in_progress jobs are `cancelled`. The client offers this as a second, explicit confirmation after the `409`. Stale rides
also resolve on their own (SPEC 4.5), so the right to erasure never depends on another party.

### 3.3 Quote and discovery

**POST /rides/quote** `{kind?, mode?, tier?, distance_miles?, pickup_lat?, pickup_lng?, dropoff_lat?, dropoff_lng?,
duration_hours?, stops?, item_size?, relay?, preferred_driver_id?}` -> `200 Quote` (2.9). Defaults: `kind:"ride"`,
`mode:"dropoff"`, `tier:"standard"` (`"cargo"` when `kind` is `freight`), `stops:0`, `item_size:"small"`, `relay:false`.
It applies **exactly the validation of `POST /rides`** for the fields it shares, so a quote never shows a price that create
rejects: `400` bad enum; `422` when `kind=delivery` and `mode=hourly`, when `kind=freight` and `tier!="cargo"`, when
`kind=ride` and `tier="cargo"`, `stops` outside 0-8 (and any stops for `kind=delivery`), `duration_hours` (hourly) outside
1-24 or not a multiple of 0.5, and, for dropoff mode, either both coordinate pairs present (distance computed, `422
"Trip is too long"` above 500 mi) or `distance_miles` in 0.5-500. The client **never sends an hourly rate**: it is 45.00,
or the preferred driver's rate when `preferred_driver_id` is given. A request with `preferred_driver_id` needs a valid token
(`401` otherwise) and answers `422 "Driver unavailable"` unless that driver is live, serves the tier and is visible to the
caller (one generic message for every failure). `item_size` and `relay` only affect `kind=delivery`. Formulas: SPEC section 5.

**GET /rides/nearby?lat=&lng=&tier=** (default `37.7749,-122.4194`; `tier` optional, "drivers who serve that tier") -> `200 [ ... ]`,
at most 20, nearest first, excluding the caller. Only **live** drivers with a known position, in the caller's partition
(rule D), plus the simulated drivers in demo mode. Item:
`{id, name, rating, rating_count, avatar_color, lat, lng, hourly_rate, eta_min, distance_mi, vehicle, is_demo}`
where `id` is an **opaque handle** (`h` + 20 hex): a per-viewer HMAC of the driver, valid for the current 30-minute window and the
one before, never the account id, different for every viewer, so it can neither be matched across viewers nor followed over time;
its only use is as `preferred_driver_id` in `POST /rides/quote` and `POST /rides` (an integer id is still accepted there). `name` is
"First L.", `vehicle` is a Vehicle with `plate` set to `""`, **`lat/lng` snapped to 2 decimals** (a grid cell of about 1 km), and
`distance_mi` (rounded to 0.1) and `eta_min = max(2, round(distance_mi / 0.4))` are measured to the **cell**, never to the exact
point. Drivers more than **15 miles** from the query point are never listed. The simulated drivers are positioned **around the
requested point** (SPEC 6.3), so ETAs are sensible anywhere. `400` bad `tier`; `422` bad `lat`/`lng`. Rate limited per user
(1.4: 10 per minute, 120 per hour).

### 3.4 Rides: create, list, drive, lifecycle

**POST /rides** -> `201 Ride (owner view)`. Request:

| Field | Type / rule |
|-------|-------------|
| `kind` | `ride|delivery|freight`, default `ride` |
| `mode` | `dropoff|hourly`, default `dropoff`; deliveries must be `dropoff` (`422` otherwise) |
| `tier` | `standard|xl|lux|cargo`. `ride`: not cargo. `freight`: must be `cargo`. `delivery`: any. Default `standard` (`cargo` for freight) |
| `pickup_address` | required, 1-200 chars |
| `pickup_lat`, `pickup_lng` | numbers in range. When both are sent the pickup coordinates are "known"; when omitted they default to SF centre `37.7749, -122.4194` and are "unknown" |
| `dropoff_address` | required for `dropoff` mode (1-200); `""` for hourly |
| `dropoff_lat`, `dropoff_lng` | default `0`; `0` means unknown |
| `distance_miles` | dropoff mode. **Distance rule (PoC: there is no geocoder, so typed addresses are not checked against coordinates):** when pickup **and** drop-off coordinates are both known the server computes the distance (haversine x 1.25 road factor, rounded to 0.1 mi, SPEC 5.2), **ignores any client value**, and rejects a result above 500 mi with `422 "Trip is too long"` (field `dropoff_address`). Otherwise `distance_miles` is required, 0.5 to 500 (else `422`, field `distance_miles`), and is the rider's own estimate. Drivers see the distance and fare in browse before accepting |
| `stops` | `[{address (<=200), lat?, lng?}]`, at most 8; **1.50 each in both modes**; not allowed for `delivery` (`422`) |
| `preferences` | up to 20 keys from the catalogue of SPEC 5.9 that applies to the kind (ride preferences for `ride`, handling presets for `delivery`/`freight`); unknown key `422`; two keys of one exclusive group `422` |
| `scheduled_time` | `""` (now) or ISO-8601 **with offset** (`2026-12-07T09:30:00-08:00` or `...Z`), <=40 chars. Must be >= now+15 min and <= now+30 days, else `422` (a value without offset or unparseable is also `422`). The server stores and returns the parsed `scheduled_at` |
| `duration_hours` | hourly: 1 to 24 in steps of 0.5, else `422`; ignored for dropoff |
| `passengers` | `ride`: 1 up to the tier capacity (standard 3, xl 5, lux 3; default 1), else `422`; `freight` and `delivery`: forced to 0 (cargo vans carry no passengers) |
| `notes` | <=300 chars |
| `payment_method` | `stripe|cashapp|venmo|paypal|zelle|cash`; default = the user's `default_payment_method`, falling back to `cash` when that method is unavailable. An **explicit** unavailable method is `422 "Payment method not available"` (`cash` always OK; in demo mode every method is selectable and simulated) |
| `consent` | bool. **Required true** for `kind=ride`; else `422` "Consent is required to share trip status with your driver" |
| `share_phone` | bool: let the current driver see the rider's account phone while the job is live. Default `true` for `ride` and `freight`, `false` for `delivery` |
| `share_contact_name` (<=60), `share_contact_phone` (<=24) | optional trusted contact; shown only to the current driver while live. The server never contacts them: the rider shares the tracking link themselves |
| `preferred_driver_id` | optional ("find a car"): the opaque handle from `/rides/nearby` (or an integer account id). The driver must be live, serve the tier, be in the caller's partition and not be the caller; any failure, including a handle issued to someone else or an expired one, is one generic `422 "Driver unavailable"`. The hourly fare uses that driver's rate (30-100) and is **not** re-priced if another driver accepts after the 120 s window (drivers see the fare before accepting) |
| delivery only: `item_desc` | required, 1-120 |
| `item_size` | `small|medium|large`, default `small` (`400` otherwise) |
| `recipient_name` | required, 1-60 |
| `recipient_phone` | optional, <=24 chars of `0-9+()-. ` |
| `handoff_instructions` | optional, <=200 |
| `leave_with` | `recipient|door`, default `recipient`. `door`: **no delivery PIN is issued; a proof photo is the proof** |
| `relay` | bool, default false: allow **one** driver-to-driver hand-off at a meet point (fee in the fare) |
| freight only: `item_desc` | optional, <=120 (what is being moved) |
| `item_size` | for freight a load size `small|medium|large` (few items / half van / full van), no surcharge |
| `recipient_name`, `recipient_phone` | for freight, optional on-site contact at the drop-off |

The server computes `fare_estimate` from the same Quote formulas (the client never sends a price), sets
`status:"requested"`, `share_token` for every kind, distinct `pickup_pin` and `delivery_pin` for deliveries
(no delivery PIN for `leave_with=door`), and writes a `created` custody event. The count of open rides is taken in the
same transaction as the insert: `409 "You have too many open requests"` when the rider already has 5 rides in
requested..in_progress (demo accounts 3). Quotas (1.4): `429` above 30 creations per 24 h (demo 15) or during the
cancel cooldown. Rides inherit the creator's demo partition.

**GET /rides?status=&kind=&limit=** -> `200 [Ride]` (owner view), my rides as rider, newest first. `limit` 1-100
(default 100). `400` bad `status`/`kind`. Due stale requests are expired first (SPEC 4.5).

**GET /rides/available?kind=&tier=&limit=** (driver) -> `200 [Ride]` (**browse view**): `status=requested`, newest
first, `limit` <= 50 (default 50). Shown only to **live** drivers who own at least one vehicle serving the ride's tier, and
only rides in the caller's partition; a caller who is not live or has no vehicle gets `200 []`. Excludes rides the caller
owns. A ride with `preferred_driver_id` is listed only for that driver while `now < created_at + 120 s`; afterwards for
every eligible driver. Scheduled rides are included (`scheduled_time` non-empty: "Scheduled" badge). Browse core fields
include `preferences`, `passengers`, `duration_hours`, `stops_count`, `est_minutes`, `distance_miles`, `fare_estimate`,
`pickup_distance_mi`, `pickup_eta_min`; addresses are areas (1.6). `403` when not a driver. Bucket `browse`. In demo mode
the list is topped up with a few labelled simulated requests (SPEC 6.5).

**GET /rides/driving?status=&scope=** -> `200 [Ride]` (involved view): rides where the caller has (or had) a leg, newest
first, max 100. `scope`: `live` (caller is custodian, status accepted/arriving/in_progress, not upcoming), `upcoming`
(caller is custodian, accepted, `upcoming` true), `past` (completed, cancelled, or the caller's leg was handed off);
omitted = all. `400` bad `scope`.

**GET /rides/handoffs** (driver) -> `200 [Ride]` (**browse view**, `handoff` present, **no pin**): rides with an open
offer, `status=in_progress`, whose current custodian is not the caller and whose rider is not the caller, in the caller's
partition, to a **live** driver with a vehicle serving the ride tier. Addresses are areas except `handoff.meet_address`.
Bucket `browse`.

**GET /rides/{id}** -> `200 Ride`. View: `owner` for the rider; `involved` for a driver with a leg; `browse` for any
other driver only while the ride is `requested` (or has an open hand-off offer) **and** is visible to them under the same
rules as the list endpoints (partition, live, serving vehicle, reservation window). Everyone else:
`404 "Ride not found"` (also for ids that do not exist; ids are never confirmed to non-parties).

**POST /rides/{id}/accept** (driver; optional body `{vehicle_id?}`) -> `200 Ride` (involved). Sets `driver_id`,
`status:"accepted"`, creates leg 1 with a **vehicle snapshot** (`vehicle_id` if given and suitable, else the default vehicle
when it serves the tier, else the lowest-id vehicle that does), writes an `accepted` event. Errors in order: `404` not
visible to the caller; `403` not a driver or `"You cannot accept your own ride"`; `409 "Ride is no longer available"`
unless `status=requested` (atomic guarded update, one winner); then the eligibility preconditions, all `409`:
`"Go online to accept jobs"` (not live), `"Add a vehicle before accepting jobs"`, `"Your vehicle does not match this
job"` (tier or seats; also an unknown/unsuitable `vehicle_id`), `"Finish your current job first"` (the caller already
has a live job; **upcoming** scheduled jobs are exempt but capped at 10: `"Too many upcoming jobs"`), `"You cancelled
this ride earlier"`; and `429 "Too many cancellations. Try again later."` per the `driver_cancel` quota.

**POST /rides/{id}/status** `{"status": "arriving"|"in_progress"|"completed"|"cancelled"|"accepted"}` -> `200 Ride`
(caller's view).
- Only the **assigned** driver (`driver_id`) may advance: `accepted -> arriving -> in_progress -> completed` (strictly
  one step at a time). The rider may send only `cancelled` (else `403 "Riders can only cancel"`). Anyone else `404`.
- `kind=delivery`: `in_progress` and `completed` are refused with `409 "Deliveries must be advanced with the pickup and delivery PIN"`.
- **Scheduled gates**: `arriving` before `scheduled_at - 60 min` is `409 "Too early for this scheduled trip"`;
  `in_progress` before `scheduled_at - 15 min` likewise. (A demo rider can lift the gates, 3.4 `demo/advance`.)
- **Minimum duration**: `completed` less than 30 seconds after `started_at` is `409 "The trip has only just started"`.
- `cancelled` follows the cancel rules below; `accepted` or any non-adjacent move: `409 "Invalid status transition: <from> -> <to>"`.
  `400` for a value outside the five names.
- On `completed`: `completed_at` set, `final_fare` set (SPEC 5.4, hourly rides are billed by time used), custody event
  `completed`, last leg `completed`, and `payment_status` becomes `paid` (plus a Payment row `reference:"cash"`) when the method is `cash`.

**POST /rides/{id}/cancel** `{reason?<=200}` (body optional) -> `200 Ride`, same rules as `status: cancelled`:
- **Rider**: from `requested`, `accepted`, `arriving` always (terminal `cancelled`). From `in_progress` only when the job
  is **stale or flagged**: (a) no driver-side activity for 60 minutes **and** the custodian has no fresh heartbeat for 15
  minutes (or is offline/deleted), or (b) the custodian has logged an exception on the ride (event `exception`, any kind). Otherwise
  `409 "Trip in progress. Report a problem if your driver is not responding."`
- **Assigned driver**: from `accepted`/`arriving` the ride is **re-queued, not cancelled**: `status:"requested"`,
  `driver_id:null`, the leg removed, event `driver_cancelled`, no preferred-driver window, the queue clock restarted; the
  response is `200 {"ok":true,"requeued":true,"ride_id":<id>}`; the cancelling driver cannot take that ride again. From
  `in_progress` the ride becomes terminal `cancelled` (Ride returned).
- **System**: expiry (SPEC 4.5), custody event `cancelled` with `actor_role:"system"`.
- Cancelled rides are **never charged** (`final_fare` stays `0.0`; `/pay` answers `409`). A terminal cancel writes a
  `cancelled` event, closes any open hand-off and purges PINs. Finished rides: `409 "Ride already finished"`.

**POST /rides/{id}/report** `{reason: "not_completed"|"ended"|"problem", note?<=200}` (rider only) -> `200 Ride` (owner).
Records a dispute or request in the chain of custody (event `reported`, up to 5 per ride; it does not reset the staleness
clock). `ended`: `mode=hourly`, `status=in_progress` (else `409`); sets `end_requested_at` (a second call is a no-op); the
driver is expected to complete the trip, and if they have not within 30 minutes the server completes it as of
`end_requested_at` (SPEC 4.5). `not_completed`: `in_progress`, or `completed` within 7 days; sets `flag` to "Rider reports the
trip was not completed"; status unchanged. `problem`: any status except `requested`. `400` bad `reason`.

**POST /rides/{id}/extend** `{hours}` (rider; `mode=hourly`; status requested/accepted/arriving/in_progress, else `409`)
-> `200 Ride` (owner). `hours` is a multiple of 0.5 from 0.5 to 12 and `duration_hours + hours <= 24` (`422`). Raises
`duration_hours` and `fare_estimate` at the ride's frozen hourly rate (the maximum a hire can bill), writes event `extended`.

**POST /rides/{id}/stops** `{address (1-200), lat?, lng?}` (rider; `kind` ride or freight; status requested..in_progress)
-> `200 Ride` (owner). Appends a stop, `+1.50` to `fare_estimate`, event `stop_added`. `409 "Stop limit reached"` at 8 stops.

**POST /rides/{id}/stops/next** (assigned driver, `status=in_progress`, no body) -> `200 Ride` (involved). Increments
`stops_done` (`409 "No more stops"` when equal to `stops_count`), event `stop_reached` (note = the stop's area).

**POST /rides/{id}/demo/advance** (rider; **demo mode only**, else `404`) -> `200 Ride` (owner). For a `requested` ride it
sends a simulated driver now. For an `accepted` or `arriving` ride (held by anyone) it lifts the schedule gates for that ride
and, when a simulated driver holds it, starts the simulated trip now (SPEC 6.4). `409 "Nothing to fast-forward"` otherwise.

### 3.5 Delivery and custody endpoints

All return `200 Ride` (involved view of the caller) unless stated. PINs are 4-digit strings; malformed PIN
`422 "PIN must be 4 digits"` (not counted as an attempt); wrong PIN `422 "Incorrect PIN. N attempts left."`; user locked
`429 "Too many wrong PIN attempts. Try again in N minutes."` with `Retry-After`; lifetime cap reached
`423 "Too many wrong PIN attempts on this delivery. Ask the sender for a new PIN."` (no `Retry-After`; cleared only by
`pins/rotate`). Counter semantics: SPEC 4.4.

**POST /rides/{id}/pickup** `{pin}`: the assigned driver; `kind=delivery` only (`409` otherwise); `status` must be `arriving`
(`409`); the scheduled gate of 3.4 applies. The pickup PIN is the code the sender gives the driver. Success:
`status:"in_progress"`, `started_at` set, event `pickup_verified` (`verified:true`).

**POST /rides/{id}/handoff/offer** `{meet_address (1-200), note? (<=200)}`: current custodian only; requires `relay=true`
(`409 "Relay hand-off was not enabled for this delivery"`), `status=in_progress` (`409`), no open offer (`409`), and no
earlier hand-off (`409 "This delivery was already handed off once"`; a ride has at most 2 legs). Creates `handoff_pin`
(different from the pickup and delivery PINs), resets the offer's attempt counters, and returns **Ride with `handoff.pin`
visible to the caller**. Event `handoff_offered`.

**POST /rides/{id}/handoff/accept** `{pin}`: any other **eligible** driver (live, serving vehicle, partition, not the
custodian, not the rider, and without a live job: `409 "Finish your current job first"`). `404` unless an offer is open **and**
visible to the caller (so the endpoint does not reveal rides or relay state to drivers who could not take the offer). On the
right PIN custody transfers: previous leg `handed_off` (its `to` = meet address), new leg `seq 2` for the caller with
`from` = meet address, `to` = drop-off and a vehicle snapshot, `driver_id`/`custodian_id` = caller, offer closed, event
`handoff_accepted` (`verified:true`). Status stays `in_progress`. The rider and drivers who already hold a leg of the ride get `403`. The fare is unchanged (the relay fee was charged at booking).
More than 30 wrong tries in total on one offer withdraw it automatically (event `handoff_cancelled`); the custodian must
offer again to get a new PIN.

**POST /rides/{id}/handoff/cancel** (no body): the current custodian withdraws an open offer (`409` if none). Event `handoff_cancelled`.

**POST /rides/{id}/deliver** `{pin?, note? (<=200), photo?}`: current custodian; `kind=delivery`; `status=in_progress`.
`leave_with=recipient`: `pin` (the delivery PIN) is required. `leave_with=door`: `pin` is not asked for or checked; a photo
is required (`422 "A proof photo is required when leaving at the door"`). `photo` is a data URL `data:image/jpeg;base64,...`
or `data:image/png;base64,...`; decoded size <= 400 KB (`422`), verified with `getimagesizefromstring` (must be a real
JPEG/PNG, each side 16-8000 px, else `422`); stored as a file in the data directory and **never** web-served. A user may
store at most 200 MB of proofs and the site has a global cap; beyond that `422 "Photo storage is full"`.
Success: `status:"completed"`, `completed_at`, `final_fare`, last leg `completed`, event `delivered` (`verified:true` when a PIN
was checked, note = `note`), `has_proof` true when a photo was stored, any open hand-off closed, PINs purged, cash method becomes `paid`.

**POST /rides/{id}/exception** `{reason (3-200)}`: current custodian, `status` in accepted/arriving/in_progress (`409`
otherwise). Sets `flag` to the reason, event `exception`; status unchanged. At most 10 exceptions per ride (`409`). A ride with a logged exception may be cancelled by
the rider and by the custodian (3.4); the public tracking page shows "Delivery issue reported" (3.8). A failed delivery is closed by
cancelling (no charge), with the driver expected to return the item; there is no separate "returned" state in v1.

**POST /rides/{id}/pins/rotate** `{which?: "pickup"|"delivery"|"both"}` (rider; `kind=delivery`; status
requested/accepted/arriving/in_progress): issues new PINs (never equal to each other or to an open hand-off PIN), clears the
wrong-try counters and locks of the rotated scope, writes event `pins_rotated`, returns `Ride (owner)` with the new PINs.
`409` when rotating `pickup` after pickup was verified, or `delivery` for a `leave_with=door` ride. `400` bad `which`. `which` defaults to `both`,
which silently skips a PIN that no longer applies (`409` when none is left); at most 20 rotations per ride (`409`).

**GET /rides/{id}/custody** -> `200 {ride_id, kind, status, custodian_id, custodian_name, legs:[Leg], events:[CustodyEvent]}`.
Allowed for the rider and any driver who has had a leg; `404` otherwise. Works for every kind (non-delivery kinds have
created/accepted/arriving/started/completed events).

**GET /rides/{id}/proof** -> `200` with the image bytes (`Content-Type: image/jpeg|image/png`, `Cache-Control: private, no-store`,
`X-Content-Type-Options: nosniff`) for the rider or a driver with a leg; `404` for everyone else, when there is no proof or the
file was purged (30 days after completion; 24 hours for demo accounts). Browsers cannot attach the token to an
`<img src>`: the frontend fetches it with the `Authorization` header and shows a `blob:` URL.

### 3.6 Ratings and receipts

**POST /rides/{id}/rate** `{stars (1-5 integer), tip? (0-100, 2 decimals), comment? (<=200)}` -> `200
{"ok":true,"stars":5,"tip":2.0,"tip_charged":true,"comment":"","ratee":{"id":3,"rating":4.92,"rating_count":21}}`.
`status` must be `completed` (`409`). The rider rates `driver_id` (the final custodian); any driver with a leg rates the rider.
Once per rater per ride (`409 "You already rated this ride"`, also when two calls race). A tip from a driver is
`422 "Only riders can tip"`. Updates `rating_sum/rating_count` and `rating = round(sum/count, 2)` (simulated demo drivers'
aggregates are frozen). The tip is 100% the driver's. `tip_charged` is true, and the tip becomes the ride's charged `tip`
(added to what `/pay` charges), **only when no payment exists yet**; once a payment is pending or paid the tip is recorded
as `tip_charged:false` and the UI says "Tip recorded - settle directly with your driver" (SPEC 5.5).

**GET /rides/{id}/receipt** -> rider or involved driver (else `404`):
```json
{"receipt_no":"RB-000042","ride_id":42,"kind":"delivery","mode":"dropoff","tier":"standard","status":"completed",
 "final":true,"issued_at":"2026-12-06T18:02:15Z","created_at":"2026-12-06T18:00:00Z","completed_at":"2026-12-06T18:02:15Z",
 "pickup_address":"500 Mission St, San Francisco, CA","dropoff_address":"2100 Webster St, Oakland, CA",
 "scheduled_time":"","driver_name":"Marcus Lee","leg_count":2,
 "lines":[{"key":"base","label":"Base fare","amount":2.5},{"key":"distance","label":"Distance (6 mi)","amount":8.4},
          {"key":"time","label":"Time (16 min)","amount":4.91},{"key":"relay","label":"Relay hand-off","amount":2.0},
          {"key":"booking_fee","label":"Booking fee","amount":2.5}],
 "fare_total":20.31,"tip":2.0,"total":22.31,
 "payment_method":"venmo","payment_label":"Venmo","payment_status":"paid","payment_reference":"demo","paid_amount":22.31,"demo":true}
```
`final` is false until completed (then `fare_total` is the estimate). `lines` is the Quote `lines` captured at creation (updated by
`extend`/`stops`); for a **completed hourly ride** the `hourly` line is replaced by
`{"key":"hourly_actual","label":"Hire time (1.5 h billed of 3 h booked)","amount":91.13}` so the lines sum to `fare_total`.
The receipt shows the same address detail as the caller's view of the ride (areas for involved drivers after 7 days).
`paid_amount` is the sum of paid Payments; `demo` is true when the payment was simulated.

### 3.7 Payments

**GET /payments/methods** (no auth) -> always six items in this order: `stripe, cashapp, venmo, paypal, zelle, cash`:
`{"method":"venmo","label":"Venmo","enabled":false,"live":false,"selectable":true,"note":"Demo - simulated","handle_hidden":true}`.
**Real payment rails exist only when demo mode is off.** With `demo=true`, `enabled` is true for `cash` only and every other
method is simulated whatever the server configuration holds (so the "Demo - no money moves" label is always true). With
`demo=false`, `enabled` is true for `cash` and for any method with server configuration (a valid handle; Stripe needs a
secret key). `live === enabled` (both exist so clients may use either). `selectable` = `enabled || demo`. `note` is
`"Demo - simulated"` for a non-enabled method in demo mode, else `""`. Handles are never returned here. Labels:
"Credit / Debit Card", "Cash App", "Venmo", "PayPal", "Zelle", "Cash". Clients grey out `enabled:false` methods, show `note`,
and still allow selecting them when `selectable` is true.

**GET /payments/history** -> `200 [Payment]`, caller's payments, newest first, max 100.

**POST /rides/{id}/pay** (rider only; optional body `{method?}`). The ride must be `completed` (`409 "Payment is available after
the trip is completed"`); cancelled rides: `409` (never charged). `method`, when given while no Payment is `paid`, switches
the ride's payment method (it must be selectable, else `422`; the previous pending Payment becomes `failed`); this lets a
rider recover when a method stops working. The amount is `round2(final_fare + tip)`, converted to **cents once and stored on the
Payment row** together with the Stripe session id; later calls and `/pay/confirm` use the stored values, never a recomputation.
Idempotent: when already paid it returns `200` with `payment_status:"paid"`, `already_paid:true` and creates nothing; when a
pending Payment for the same method exists it is returned unchanged (one open Payment per ride, enforced by the database).
Response keys: `ride_id, amount, method, label, payment_status, demo, handle, deeplink, instructions` plus the case-specific keys below.

| Case | `payment_status` | Details |
|------|------------------|---------|
| Demo mode, any non-cash method | `paid` | `demo:true`, `handle:""`, `deeplink:""`, `instructions:"Demo - no money moves"`. Payment row `reference:"demo"` |
| Cash App / Venmo / PayPal / Zelle configured (demo off) | `pending` | `demo:false`, `handle` and `deeplink` built from the configured handle (Zelle: `deeplink:""`), `instructions` text, `confirm_required:true`. `/pay/confirm` (the rider's "I paid") only **reports** the payment (`payment_reference:"reported"`, still `pending`, `reported:true`); it becomes `paid` (`reference:"driver-confirmed"`) when a driver of the trip confirms receipt with `/pay/received`. The platform cannot see these transfers, so an unverified report never counts as earnings |
| Stripe configured (demo off) | `pending` | `checkout_url`, `session_id`, `confirm_required:true`. The server creates a Stripe Checkout Session with curl using the configured secret (SPEC 5.6) |
| Cash | `paid` | Cash is auto-paid when the ride completes; response has `already_paid:true`, `instructions:"Pay your driver in cash."` |
| Not configured and demo off | - | `409 "This payment method is not available"` |

**POST /rides/{id}/pay/confirm** (rider only) -> `200 {ride_id, amount, method, label, payment_status, ...}`.
- Handle methods: body `{}`; needs a pending Payment from `/pay` (`409 "Start payment first"`); records the report: `200 {payment_status:"pending", reported:true, message}`
  and the ride shows `payment_reference:"reported"`. Calling `/pay` again returns the same pending Payment with `reported:true` and **no** handle or deeplink.
  The rider may still switch method (cash or another app), which replaces the report. Nothing is paid and no earnings are counted until the driver confirms.
- Stripe: body `{session_id}` must equal the session stored on the pending Payment (`422` otherwise); the server fetches the
  session from Stripe and requires `payment_status=="paid"`, `client_reference_id==ride id`, currency usd and
  `amount_total==` the **stored** cents (else `409 "Payment not completed yet"`; Stripe unreachable `502`).
- Simulated, cash, or already paid: idempotent `200`.

**POST /rides/{id}/pay/received** (a driver who drove a leg of the completed trip) -> `200 {ride_id, amount, method, label, payment_status:"paid"}`.
The driver confirms that a Cash App, Venmo, PayPal or Zelle payment arrived. Works whether or not the rider tapped "I paid" first (a pending
Payment is marked paid; without one a paid Payment is created), sets Payment and ride `paid` with `reference:"driver-confirmed"` and from then
on the trip counts in `/drivers/earnings` (`paid_trips`, `gross`, `take_home`). `404` for anyone else, `409` before completion, `409` for
`stripe` (confirmed by Stripe only) and `cash` (recorded automatically). Idempotent.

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
 "scheduled_for":null,"flagged":false,"leg":1,"legs_total":2,
 "updated_at":"2026-12-06T18:01:05Z"}
```
Exactly these keys, nothing more: no ids, PINs, phones, plate, item text, notes, proof, or exact addresses.
`driver_first_name` and `vehicle_summary` (`"<color> <make> <model>"`) are `null` before a driver accepts. `scheduled_for` is the
ISO UTC pickup time of a scheduled ride, else `null`. `flagged` is true while the ride has an exception flag; `leg` is the current
leg number (`null` before accept) and `legs_total` is 2 for a relay delivery, else 1. Area rule (SPEC 5.7): the part of the address
after the first comma (skipping a leading unit segment), else the first 3 words with digit-bearing words removed.
`eta_text` values: requested "Waiting for a driver" (scheduled: "Scheduled - waiting for a driver"); accepted "Driver assigned";
arriving "Driver arriving at pickup"; in_progress "In transit - about N min left" (N = max(1, est_minutes minus minutes since started)),
"In transit - arriving shortly" when overdue, hourly "In progress"; **flagged and not finished: "Delivery issue reported"**; completed
"Delivered" (delivery) or "Completed"; cancelled "Cancelled". `404 {"detail":"Tracking link not found"}` for an unknown/malformed token
or one expired 14 days after completion/cancellation. Rate limited (`track`). Reading it advances demo rides and expiry lazily
(SPEC 4.5, 6.4).

### 3.9 Driver endpoints

All need a driver role, else `403 "Switch your account to driver mode first"`.

**POST /drivers/online** `{is_online, lat?, lng?}` -> `200 {is_online, lat, lng, heartbeat_seconds:60}`. Going online requires at
least one vehicle (`409 "Add a vehicle first"`) and records `position_at = now`; **call it again every 60 seconds as a heartbeat**
(with new coordinates when known; without coordinates the previous ones are kept). A driver whose last heartbeat is older than 300
seconds is not live (1.7). Going offline sets `lat`/`lng` to `null` and clears the stored position. `lat`/`lng` are `null` when unknown.
**GET /drivers/vehicles** -> `200 [Vehicle]`. **POST /drivers/vehicles** `{make, model, year?, color?, plate?, seats?, tier?}` -> `201 Vehicle`.
`make`/`model` 1-40 required, `year` 1980..next year (default 2020), `color` <=24, `plate` <=12, `seats` 1-15 (default 4, cargo 2),
`tier` default `standard` (`400` unknown). The first vehicle is the default. `409 "Vehicle limit reached"` above 5 (demo accounts 3;
counted in the same transaction as the insert).
**DELETE /drivers/vehicles/{id}** -> `200 {"ok":true}`; `404` if not yours; `409 "Vehicle is in use by an active job"` while a live leg
snapshots it; if the default is removed the lowest remaining id becomes default; removing the last vehicle also takes the driver offline.

**GET /drivers/earnings** -> `200`:
```json
{"completed_trips":12,"paid_trips":10,"gross":400.0,"service_fee":60.0,"take_home":358.0,"tips":18.0,
 "unpaid_gross":50.0,"unsettled_tips":4.0,"fuel_spend":64.2,"net_after_fuel":293.8,
 "jobs_by_kind":{"ride":8,"delivery":3,"freight":1}}
```
Per completed ride the caller drove, the caller's share is `final_fare / number_of_legs` (relay deliveries split equally between the
two legs: a documented simplification). Only rides with `payment_status = paid` count in `gross`, `service_fee`, `take_home`, `tips` and
`paid_trips`: `gross = sum(shares)`, `service_fee = round(gross*0.15,2)`, `take_home = round(gross*0.85, 2) + tips`, where `tips` is 100% of
the **charged** tips (`tip_charged`) of paid rides on which the caller was the final driver; `net_after_fuel = take_home - fuel_spend`
(rounded to 2 decimals). `unpaid_gross` is the shares of completed rides that are not yet paid; `unsettled_tips` is tips recorded but not
charged through the app, plus tips on unpaid rides. `completed_trips` and `jobs_by_kind` count every completed job that includes one of
the caller's legs. Payments by handle are reported by the rider and confirmed by the driver; `cash` is unverified; the UI says so.

**POST /drivers/fuel** `{date?, gallons, price_per_gallon, total?, odometer?, station?}` -> `201 FuelLog`. `date` `YYYY-MM-DD` (default today UTC, not
more than 1 day in the future); `gallons` 0 < g <= 200; `price_per_gallon` 0 < p <= 20; `total` optional (default `round(gallons*price,2)`; when
given it must be within 1.00 of that); `odometer` integer 0-2,000,000 or omitted; `station` <=60. Max 2,000 logs per driver (demo 50; `409`, counted
in the insert's transaction).
**GET /drivers/fuel?limit=** -> `200 [FuelLog]`, newest `date` then `id` first, `limit` 1-200 (default 100).
**DELETE /drivers/fuel/{id}** -> `200 {"ok":true}`; `404` if not yours.
**GET /drivers/fuel/summary** -> `200 {"spend":64.2,"gallons":18.4,"avg_price":3.489,"logs_count":4}`; `avg_price = round(spend/gallons, 3)` (0 when no logs).

---------------------------------------------------------------------------------------------------

## 4. State machine summary

```
requested --accept--> accepted --status--> arriving --status--> in_progress --status--> completed      (ride, freight)
                                                      --pickup(PIN)-> in_progress --deliver(PIN|photo)--> completed   (delivery)
requested|accepted|arriving --cancel (rider)--> cancelled
accepted|arriving --cancel (assigned driver)--> requested (re-queued, event driver_cancelled)
in_progress --cancel (assigned driver; rider only when stale or flagged)--> cancelled
requested (30 min) | accepted/arriving (3 h idle) | in_progress (12 h, delivery 48 h idle) --system expiry--> cancelled
hourly in_progress --rider "ended" + 30 min, or booked time + 3 h--> completed (billed by time used)
in_progress (delivery, relay=true): handoff/offer -> handoff/accept(PIN) -> same status, new custodian (once)
```
`completed` and `cancelled` are final. Every transition appends a custody event and bumps the ride's `updated_at`.
Full actor/transition table and expiry rules: SPEC 4.

## 5. Changes

### 5.1 From the previous (baseline) API (intentional)

| Area | Before | Now |
|------|--------|-----|
| Errors | pydantic lists with 422 | `{"detail": string}`; state conflicts are `409` (ride taken, finished, duplicate email); rides you may not see are `404` |
| Timestamps | naive local-looking ISO | ISO UTC with `Z` |
| `/rides/nearby` | public, full driver names and plates | auth required, live drivers within 15 miles only, "First L.", no plate, opaque per-viewer handle instead of the id, 2-decimal coordinates |
| `ride.rider` for drivers | full user incl. email, phone | RiderMini; phone only to the current driver while live and shared |
| `GET /rides/{id}` | any driver could read any ride | only parties, or eligible drivers for an open request / hand-off |
| `/rides/available` | exact addresses, any user | coarse addresses, eligible live drivers with a serving vehicle |
| Status changes | any party, any order | only the assigned driver, one step at a time; riders only cancel |
| Driver cancel | ride becomes cancelled | ride is re-queued |
| `POST /rides/{id}/pay` | marked handle payments paid at once | `pending` until `/pay/confirm`; simulated unless configured and demo is off; completed rides only |
| `/payments/methods` | returned business handles | never returns handles; availability flags and notes |
| Tiers | standard, xl, lux | adds `cargo` |
| Auth | PBKDF2, id-only token, 6-char passwords | `{uid,exp}` signed token, 7 day expiry, revocable, password_hash, 8+ chars, rate limits |
| Fare for hourly rides | used the rider's own `hourly_rate` field | 45.00 base (or the preferred driver's rate), tier multiplier applied, billed by time used |
| Ride create | `dropoff_address` optional | required for dropoff mode; consent required for rides |
| Account | no deletion | `DELETE /auth/me` anonymises |

### 5.2 From the v1.0 draft of this contract (review round, v1.1.0)

- **Demo isolation**: `/demo/login` mints throwaway accounts in a `pair` partition; demo and real data never mix; real
  payment rails are off while demo is on; demo accounts cannot rename themselves or change role.
- **Location privacy**: driver position only to the rider while a ride is live; `position_at` heartbeat (live = 300 s); nearby coordinates
  snapped to 2 decimals, an opaque per-viewer handle instead of the id and a 15-mile radius; positions cleared on going offline.
- **Browse view is coarse** (areas, 2-decimal coordinates, first name, no contact data, no reservation fields); contact data goes only to the
  current custodian; leg-scoped addresses; involved views drop to areas after 7 days.
- **404 instead of 403** for rides a caller may not see; generic `422 "Driver unavailable"`.
- **Client identity and limits**: `X-Forwarded-For` rightmost-hops rule, /64 keys, per-email login limiter, global auth breaker, password-check
  bucket, per-user quotas, `read`/`browse` buckets.
- **Tokens**: strict parsing, first-Bearer header choice, `tokens_valid_after` revocation, `POST /auth/logout-all`, `PUT /auth/password`.
- **Lifecycle**: expiry of stale requests and jobs, rider cancel of stale or flagged jobs, driver cancel re-queues, `POST /rides/{id}/report`,
  `cancel_active` on account deletion, scheduled start gates, minimum trip duration, `upcoming`/`scheduled_at`/`expires_at`.
- **Accept gates**: live + vehicle serving the tier + seats + one live job (10 upcoming), vehicle snapshot per leg, `vehicle_id` on accept,
  preferred driver must be live and serving.
- **Billing**: hourly hires billed by time used (1 h minimum, capped at the booked hours, `hourly_actual` line), `extend`, `stops`, `stops/next`;
  relay capped at one hand-off (no fare uplift); stops charged 1.50 in both modes; quote and create share one validator (stops 0-8, hours 1-24 in
  0.5 steps, distance 0.5-500, coordinate-derived distance with a 1.25 road factor); freight carries no passengers; passengers capped by tier;
  hourly rates 30-100 and no client hourly rate.
- **PIN handling**: 15-minute windows with a reset at lock expiry, per-offer cap of 30, lifetime cap of 25 -> `423`, `pins/rotate`, distinct PINs,
  door deliveries use a photo instead of a PIN.
- **Payments**: stored cents and session per Payment, `method` switch on `/pay`, default method `cash`, `payment_reference`, `tip_charged`,
  earnings split into paid / unpaid / unsettled.
- **Preferences** are a validated catalogue (SPEC 5.9); `/rides/quote` accepts coordinates and `preferred_driver_id`.
- **Public tracking** adds `scheduled_for`, `flagged`, `leg`, `legs_total`.
- **Data hygiene**: anonymisation covers legs, item text, preferences and flags; reserved `.invalid` e-mail domains.
