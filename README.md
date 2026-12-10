# RideshareB

**Ride. Hire by the hour. Hand off deliveries.**
*by You See Solutions*

RideshareB is a mobile-first web app (a PWA) for three kinds of movement, with a rider side and a driver side in one install:

| Type | What it is |
|------|------------|
| **Rides** | People: a single trip, or **hire by the hour** (several stops, extra time, several trips), booked for now or for later. |
| **Deliveries** | Objects handed from one person to another: **PIN-verified pickup**, a **chain-of-custody timeline**, an optional **driver-to-driver relay hand-off** at a meet point, a **proof-of-delivery photo**, and a **public tracking link** for the recipient. |
| **Freight** | A cargo van by the trip or by the hour. No passengers. |

> **This is a proof of concept.** The public site runs in **demo mode**: payments are simulated ("Demo - no money moves"), demo drivers are simulated, and the map is a stylised illustration, not GPS. Read [docs/SECURITY.md](docs/SECURITY.md) before you put real money or real people on it.

Live demo target: <https://rideshareb.youseesolutions.com>

![A delivery with its custody timeline](docs/screenshots/delivery-tracking-custody-390x844.jpg)
![A driver on an active job](docs/screenshots/driver-active-job-390x844.jpg)

## Features

- **Booking**: Ride, Deliver and Freight in one form with a live fare estimate; up to 8 stops; schedule from 15 minutes to 30 days ahead; hourly hires from 1 to 24 hours with a hire clock, "Add hours", "Add a stop" and "End hire".
- **Deliveries**: pickup PIN and delivery PIN (4 digits, issued to the sender, rotated on request, locked after repeated wrong tries); door drop-offs with a required proof photo; relay hand-off between two drivers with its own PIN; custody events with who, what and when; a recipient link that shows progress but never exact addresses or PINs.
- **Driver mode**: go online, requests list (including scheduled jobs and relay hand-off offers), one active job with a single big action per step, earnings, fuel log, vehicles (including cargo vans).
- **Payments**: cash always; Cash App, Venmo, PayPal, Zelle (only when the server config has that handle) and Stripe card (only when a secret key is configured). With nothing configured, or while demo mode is on, everything except cash is **simulated and labelled**, and no payment handle or deeplink is ever shown.
- **Privacy**: minimum data stored; account deletion (anonymise) from the Account page or `DELETE /api/auth/me`; proof photos auto-deleted; precise addresses reduced to areas for other parties and after 7 days; no analytics, no cookies, no third-party scripts.
- **Mobile and accessibility**: works at 360x800 (Android), 390x844 (iPhone) and on desktop (centred in a phone-width frame); 44 px touch targets, labelled inputs, visible focus, reduced-motion respected; dark by default with a light theme toggle.
- **Installable**: add to the home screen on iPhone and Android; an app-shell service worker; see [docs/MOBILE_PACKAGING.md](docs/MOBILE_PACKAGING.md) for app-store packaging (not yet done).

## Quick start (local)

Needs PHP 8.1+ with `pdo_sqlite` (8.3 recommended), and Node 22 (or 20.19+) with npm for the first frontend build. No Python or Node is needed at runtime.

```bash
./start.sh                      # builds the frontend if needed, serves http://127.0.0.1:3000 in demo mode
APP_PORT=8080 ./start.sh        # another port;  REBUILD=1 ./start.sh forces a frontend rebuild
```

`start.sh` assembles `dist-dev/` (built frontend + `server/api`) and serves it with PHP's built-in server and `server/dev_router.php`. The database, signing key and proof photos live in `./rb-data/` (git-ignored). Developing the frontend with hot reload: `npm --prefix frontend run dev` (Vite proxies `/api` to `RB_API_ORIGIN`, default `http://127.0.0.1:8100`).

Docker (the same image works on Railway):

```bash
docker build -t rideshareb .
docker run --rm -p 8080:8080 -v rideshareb-data:/var/www/rb-data rideshareb     # http://localhost:8080
```

## Demo logins

In demo mode there are no passwords to remember. On the sign-in screen tap **Demo as rider** or **Demo as driver**: each tap creates a throwaway account that lives 24 hours, and visitors never see each other's data. **Side-by-side demo** (`/demo.html`) shows a rider and a driver phone next to each other sharing one demo group, which is the easiest way to test alone:

1. Open `/demo.html`. In the driver frame go online (a demo vehicle is already there); its Requests list shows simulated requests.
2. In the rider frame book a ride or a delivery. Because a person is online as a driver, dispatch waits about 60 seconds so you can accept it yourself, or tap **Demo: send a simulated driver now**.
3. Deliveries: give the pickup PIN from the rider's PIN card to the driver frame, then the delivery PIN at the end. Relay: offer the hand-off, then accept it in a second driver tab (**Add a second driver**) or wait 30 seconds for a simulated driver.
4. Scheduled ride: book for tomorrow, accept it as the driver, then tap **Demo: start this trip now**.

You can also create a normal account with **Sign up** (name, email, optional phone, password of 8-72 characters). Demo mode also seeds five simulated drivers near the pickup point so "find a car" is never empty.

## How it fits together

```
 Phone / desktop browser (PWA)                       Hostinger shared hosting  or  Docker (php:8.3-apache)
 ┌───────────────────────────────┐   HTTPS           ┌───────────────────────────────────────────────┐
 │ React 19 + Vite SPA           │ ───────────────►  │ Apache / LiteSpeed  (.htaccess: HTTPS, rewrites,│
 │ rider mode  |  driver mode    │  JSON  /api/*     │   security headers, deny rules)               │
 │ service worker (app shell)    │ ◄───────────────  │ PHP 8.3  server/api/index.php + lib/*.php     │
 └───────────────────────────────┘                   │ SQLite (PDO) in rb-data/ - outside the web root│
                                                     └───────────────────────────────────────────────┘
```

| Path | What |
|------|------|
| `frontend/` | React 19 + Vite + `vite-plugin-pwa` source (`src/`, `public/`, `index.html`, `demo.html`) |
| `server/api/` | The PHP API: `index.php` front controller, `lib/*.php` modules, `config.sample.php` |
| `server/htaccess.docroot`, `server/htaccess.assets` | The production `.htaccess` files (HTTPS redirect, rewrites, CSP and other headers, deny rules, cache rules) |
| `server/dev_router.php` | Router for `php -S` (development and tests) |
| `tools/build_hostinger.py` | Builds the Hostinger bundle and zip; `tools/check_bundle.py` checks it; `tools/assemble_dev.sh` builds the dev docroot |
| `Dockerfile`, `docker/`, `railway.json` | Container image and Railway settings |
| `mobile/` | Capacitor configuration for store packaging (see [docs/MOBILE_PACKAGING.md](docs/MOBILE_PACKAGING.md)) |
| `tests/` | Contract tests (Python `unittest`, standard library only), integration tests, Playwright browser specs |
| `docs/` | The documentation set below |

One origin, one process type: the API and the app are served from the same host, so there are no CORS headers and no cookies (bearer tokens in a header). The server decides prices, state changes, visibility and PIN checks; the client only displays.

## Configuration

Configuration is resolved in this order, later wins: built-in defaults, then a PHP config file (`RB_CONFIG`, or `server/api/config.php`, git-ignored), then environment variables. Copy `server/api/config.sample.php` to start. The keys that matter most:

| Key | Env var | Default | Meaning |
|-----|---------|---------|---------|
| `demo` | `RB_DEMO` | `true` | Demo mode (simulated payments, simulated drivers, throwaway accounts) |
| `data_dir` | `RB_DATA_DIR` | none (required) | **Absolute** folder for the database, signing key and proof photos; must be outside the web root |
| `db_file`, `secret_file` | `RB_DB_FILE`, `RB_SECRET_FILE` | `rideshareb.sqlite`, `secret.key` | File names inside the data folder (use long random names in production) |
| `handles` | `RB_HANDLE_CASHAPP`, `_VENMO`, `_PAYPAL`, `_ZELLE` | empty | Payment handles; a method with no handle is not offered. Ignored while demo is on |
| `stripe_secret` | `RB_STRIPE_SECRET` | empty | Stripe secret key (`sk_...`); empty = card payments off. Ignored while demo is on |
| `public_url` | `RB_PUBLIC_URL` | empty | Canonical site address used for Stripe return links |
| `trust_proxy`, `trust_proxy_hops` | `RB_TRUST_PROXY`, `RB_TRUST_PROXY_HOPS` | `false`, `1` | Only when a proxy in front appends the visitor address; see [docs/DEPLOY.md](docs/DEPLOY.md) |
| `proof_quota_mb` | `RB_PROOF_QUOTA_MB` | `1024` | Cap for stored proof photos |

No payment handle or secret is ever committed or shipped in the bundle: the sample config has empty values.

## Testing

```bash
tests/run_contract.sh                     # contract tests against the PHP API (about 4 minutes); PORT=... to change the port
tests/integration/run_config_matrix.sh    # demo off with nothing configured, demo on with handles set (they must never surface)
tests/integration/run_soak.sh 50 30       # 50 threads for 30 s: SQLite locking under concurrency
tests/run_e2e.sh                          # Playwright specs at 390x844, 360x800 and 1280x800 (needs Playwright's Chromium)
tests/run_bundle.sh                       # the built Hostinger bundle: policy checks, contract tests, service worker and CSP in a browser
python3 tools/check_bundle.py --repo      # content hygiene scan of the tracked files (plus --history and --staged; tools/install_hooks.sh turns on the git hooks)
```

The contract tests use only the Python standard library and start their own PHP server on an isolated data directory.

The content hygiene scan reads a private word list from a file **outside** the repository (`RB_WORDLIST_FILE`, a git-ignored `.wordlist.local`, or
`~/.config/rideshareb/wordlist.txt`; see `tools/wordlist.py`). Without it only the old brand names are checked and the scan says so; on a release machine
set `RB_REQUIRE_WORDLIST=1` so that a missing list fails the build.

## Build and deploy

```bash
python3 tools/build_hostinger.py          # frontend build + dist-hostinger/ + rideshareb-hostinger.zip + MANIFEST.json + checks
```

Upload the zip's contents to the site's document root on Hostinger, create the data folder and config **outside** `public_html`, then run the post-deploy checks. Step by step, including Docker/Railway, switching from demo to live payments and backups: [docs/DEPLOY.md](docs/DEPLOY.md).

## Documentation

| Document | For |
|----------|-----|
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Riders, senders, freight customers, drivers; installing on iPhone and Android |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Hostinger step by step, Docker and Railway, `config.php` keys, going live, backups |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Health endpoint, logs, data folder, resetting demo data, routine checks |
| [docs/SECURITY.md](docs/SECURITY.md) | Controls in place, known limits of a proof of concept, what to harden before real money |
| [docs/MOBILE_PACKAGING.md](docs/MOBILE_PACKAGING.md) | PWA install today; Capacitor and Bubblewrap/TWA routes to the app stores |
| [docs/API.md](docs/API.md) | The wire contract between app and server |
| [docs/SPEC.md](docs/SPEC.md) | Schema, state machines, pricing, demo behaviour, UI, tests |
| [docs/HOSTING_NOTES.md](docs/HOSTING_NOTES.md) | What was measured on the Hostinger plan |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Release notes |

## Limits you should know about

- There is **no map provider and no geocoder**: typed addresses are not looked up, distance for typed addresses is an estimate the user confirms, and the map is labelled "Illustrative route - not live GPS". "Use my location" works only when tapped.
- Handle-based payments (Cash App, Venmo, PayPal, Zelle) are **reported** by the payer and confirmed by the driver ("I received the payment"); the server cannot verify them. Stripe is the only rail the server confirms, and its code has been tested against a fake Stripe server only.
- No email verification, password reset by email, identity checks or driver background checks exist. Do not rely on this build to run a regulated service as it stands.

Maker: You See Solutions. No open-source licence has been granted for this code.
