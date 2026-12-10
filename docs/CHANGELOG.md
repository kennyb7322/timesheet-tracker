# Changelog

RideshareB by You See Solutions. Versions follow the API and server version reported by `GET /api/health` (`1.1.0` at the time of writing). Dates are UTC.

## Review round 1 (unreleased)

Fixes from the security, UX and content-hygiene reviews. API details are in [API.md](API.md), the trade-offs in [SECURITY.md](SECURITY.md).

- **Sign-in availability**: the shared hash circuit breaker is spent only when a hash really runs, after a 30 a minute per-address budget; the hard e-mail lock is per (e-mail, address) with a 60 an hour e-mail cap that never applies to a familiar address.
- **Privacy**: `/rides/nearby` returns opaque per-viewer handles, 1 km positions, a 15 mile radius and 10 queries a minute; accepted jobs release names, phone numbers, notes and exact addresses in stages (areas, then the pickup, then everything on arrival); 60 accepts a day.
- **Demo pool**: a full pool, or one address holding more than 6 partitions, deletes the oldest idle partition instead of refusing; "Demo as ..." reuses a still-valid demo session.
- **Payments**: "I paid" for Cash App, Venmo, PayPal and Zelle is a report; the trip is paid and counted as earnings when the driver confirms (`POST /rides/{id}/pay/received`).
- **UI**: "Demo as driver" opens driver mode; the rating stars are one row and sheets no longer open the keyboard; the booking form starts with Where and When, collapses preferences, contact and payment, and keeps the consent line next to the Request button (the hint scrolls to what is missing); a live ride has a tracking link; the trip-complete card (rate, pay) is at the top and Pay never waits for the rating; copy buttons for handle payments; the Back button closes sheets and tabs instead of leaving the app; a cold start without network keeps the saved session on screen; landscape and keyboard-open viewports keep a usable scroll area; privacy links on sign-in, Account and the tracking page.
- **Content hygiene**: the private word list lives outside the repository (`tools/wordlist.py`); `tools/check_bundle.py` also scans history (`--history`) and staged changes (`--staged`); `tools/install_hooks.sh` adds pre-commit and pre-push scans; the internal checklist left the repository.

## 1.1.0 - 2026-12-10: first public proof of concept

### What the product does

- **Rides**: single trip or hire by the hour (1 to 24 hours in half-hour steps, hire clock, add hours, add a stop, end hire), up to 8 stops, now or scheduled from 15 minutes to 30 days ahead, Standard, XL and Lux cars, preference chips.
- **Deliveries**: PIN-verified pickup and delivery, chain-of-custody timeline, optional relay hand-off between two drivers with its own PIN, door drop-off with a required proof photo, a public tracking link that never shows exact addresses or PINs, delivery problem reporting.
- **Freight**: cargo van by the trip or by the hour, no passengers, on-site contact, load size and handling presets.
- **Driver mode** in the same app: go online with a heartbeat, requests (including scheduled jobs and relay hand-off offers), one active job with a button per step, earnings, fuel log, vehicles.
- **Payments**: cash always; Cash App, Venmo, PayPal and Zelle only when the server configuration has that handle; Stripe card only when a secret key is configured. Everything except cash is **simulated and labelled "Demo - no money moves"** while demo mode is on, and no handle or payment link is ever shown in that case.
- **Demo mode**: throwaway accounts (24 hours), simulated drivers and requests, a side-by-side rider and driver page, fast-forward buttons, a persistent "Demo" ribbon.
- **Privacy and safety**: minimum data, account deletion (anonymise), proof photo and PIN retention limits, area-only addresses for other parties, rate limits, PIN lockouts, strict security headers.
- **Accessibility and mobile**: 360x800, 390x844 and desktop phone-frame layouts, 44 px touch targets, labelled inputs, visible focus, reduced-motion support, dark default with a light theme, installable PWA.

### Platform

- Backend rewritten as **PHP 8.3 + SQLite (PDO)** under `server/api` (front controller, modules, config sample). It runs on Hostinger shared hosting and in Docker. 188 contract tests, a two-configuration matrix and a concurrency soak test cover it.
- Frontend: React 19 + Vite + `vite-plugin-pwa` under `frontend/`.
- The earlier Python (FastAPI) prototype backend and its tooling (`backend/`, `main.py`, `pyproject.toml`, `uv.lock`, `.python-version`, the old task list) were **removed**; nothing at runtime needs Python or Node.

### Release engineering (this release)

- **`tools/build_hostinger.py`**: one command builds the frontend and assembles `dist-hostinger/` (built app + `server/api`, no `config.php`, no tests) with the production `.htaccess`, `MANIFEST.json` (SHA-256 per file) and `rideshareb-hostinger.zip` (flat, deterministic). `--verify DIR` compares an uploaded folder with its manifest.
- **`tools/check_bundle.py`**: structure, word and secret scans, `.htaccess` policy lines, a simulation of the rewrite rules (lib/, config files, databases and dotfiles denied; HTTPS redirect; SPA fallback), zip against tree, PHP syntax. Runs on every build; `--repo` scans tracked files.
- **Production `.htaccess`** (`server/htaccess.docroot`, `server/htaccess.assets`): HTTPS redirect that leaves the health probe alone, no directory listing, SPA fallback only for extensionless paths, `/api/*` to the front controller, deny rules, CSP and the other security headers, `no-cache` for the shell, immutable hashed assets, HSTS on HTTPS.
- **Docker**: `php:8.3-apache` image (replaces the Python image) with a Node build stage, data volume `/var/www/rb-data`, `$PORT` support, health check, production PHP settings; `railway.json` health check at `/api/health`.
- **`start.sh`** rewritten for local use (build, assemble, `php -S` with `server/dev_router.php`). `.gitignore` and `.dockerignore` rewritten.
- **Service worker** replaced by a minimal hand-written `frontend/src/sw.js` (app-shell precache and a navigation fallback; `/api` never cached) built on Workbox's precaching and routing modules instead of the generated worker and its runtime library. A visitor's first page load is controlled from the next load on.
- `frontend/.npmrc` sets `legacy-peer-deps` so a plain `npm ci` works (`vite-plugin-pwa` 1.2 declares Vite 7 as its newest supported major while the project uses Vite 8).
- **Mobile packaging**: `mobile/capacitor.config.json` and [MOBILE_PACKAGING.md](MOBILE_PACKAGING.md). No native build has been produced.
- **Tests**: `tests/run_bundle.sh` (bundle checks, the contract suite against the bundle's own `api/`, and a browser spec for the manifest, the exact CSP, `demo.html` frames and the service worker offline); `tests/run_contract.sh` accepts `RB_BUNDLE`, and drops proxy settings so test servers cannot reach beyond localhost.
- **Documentation**: README, [USER_GUIDE](USER_GUIDE.md), [DEPLOY](DEPLOY.md), [SECURITY](SECURITY.md), [OPERATIONS](OPERATIONS.md), [MOBILE_PACKAGING](MOBILE_PACKAGING.md), this changelog; `docs/SPEC.md` brought in line with the shipped tooling.

### Known limits

See [SECURITY.md](SECURITY.md): demo-only payments, handle payments are reported by the rider and confirmed by the driver, Stripe is tested against a fake server only, no email verification or password reset, no geocoding, no independent security review.

## Earlier

- API contract and specification drafts: v1.0 (draft) and v1.1 (review round); see `docs/API.md` section 5 and `docs/SPEC.md` section 11.
