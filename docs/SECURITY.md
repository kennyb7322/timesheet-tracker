# RideshareB security notes

RideshareB is a **proof of concept** built to be safe to run on the public internet in **demo mode**, where no money moves and no real people are matched. This page lists the controls that exist, the limits you must know about, and what to harden **before real money or real riders and drivers** are involved. Deployment steps are in [DEPLOY.md](DEPLOY.md); day-to-day running is in [OPERATIONS.md](OPERATIONS.md).

Reporting a problem: tell You See Solutions privately (the site owner); please do not post exploit details publicly.

## Controls in place

### Architecture and secrets

- **One origin, no cookies, no CORS.** The app and the API share a host. Authentication is a bearer token in a request header, so cross-site request forgery does not apply, and no `Access-Control-*` header is ever sent.
- **Secrets never live in git or in the web root.** The Stripe key and payment handles are configuration. `server/api/config.php` is git-ignored and excluded from the bundle; on Hostinger the real file sits outside every `public_html` and `api/config.php` is a two-line stub that includes it. Environment variables override the file (Docker, Railway).
- **The data folder is outside the web root and the app enforces it.** The database, signing key and proof photos live in `data_dir`. The API refuses to start (`500 Unsafe data directory`) when the path is relative, inside the document root, inside the application folder, contains `..`, or has `public_html` in its path. The folder is created with mode 0700, the signing key with 0600 (created once, exclusively), and the app also writes deny-all files into it as a second layer. Use long random `db_file` and `secret_file` names.
- **Denied by the web server, in layers.** `.htaccess` rewrites answer 403 for `api/lib/`, `api/tests/`, every PHP file in `api/` except `index.php`, `config*.php`, `MANIFEST.json`, dotfiles, and database, key and log files by extension; `api/lib/.htaccess` is deny-all on its own; every PHP module and config file starts with a guard that exits when it is requested directly. `tools/check_bundle.py` asserts these rules and simulates them on every build.
- **No third-party code at runtime**: no analytics, ads, tag managers, CDN scripts, web fonts or map tiles. The PHP side uses only built-in extensions. The frontend dependencies are fixed by `package-lock.json` and bundled at build time.

### Transport and browser hardening

- HTTPS is enforced by an `.htaccess` redirect (and by the host's Force HTTPS); HSTS (`max-age=15552000`) is sent on HTTPS responses by both the web server rules and the API.
- Security headers on everything: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer` (tracking tokens travel in the URL), `Permissions-Policy: geolocation=(self), camera=(self), microphone=()`. API responses add `Cache-Control: no-store`.
- The CSP is `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; frame-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`. No inline scripts exist in any page (`tests/run_bundle.sh` fails if one appears), so injected script cannot run, which is the main protection for the token stored in the browser. The same-origin frame allowances exist only because `demo.html` shows two copies of the app side by side.
- Cache rules: HTML, the service worker and the manifest are always revalidated; `/assets/` is content-hashed and immutable; the service worker never caches `/api`.

### Authentication and abuse control

- **Passwords**: 8 to 72 bytes, stored with `password_hash` (Argon2id where the host has it, otherwise bcrypt). A login for an unknown email still runs a hash so response time does not reveal which emails exist.
- **Tokens**: `base64url(payload).base64url(HMAC-SHA256)` with a key kept in the data folder. They are parsed strictly, the signature is checked with `hash_equals` before the payload is decoded, and the payload must contain exactly two integers. Lifetime 7 days (demo accounts 24 hours). Revocation: **Sign out everywhere** and **change password** invalidate every earlier token; account deletion kills all of them.
- **Rate limits** (stored in SQLite, keyed by a salted hash of the client address, IPv6 by /64): logins 10 per 10 minutes per address and 10 failures per 15 minutes per email; sign-ups 5 per hour per address; 120 password checks per minute site-wide as a circuit breaker; demo sign-ins 20 per hour; quotes 240 per minute; other reads and writes have generous caps; 30 ride requests per day per user (15 for demo accounts); cancel cooldowns. Wrong passwords on account deletion and password change are limited too. Exceeding a limit returns `429` with `Retry-After`.
- **PIN guard** for pickup, hand-off and delivery: 5 wrong tries lock the PIN entry for 10 minutes, with per-offer and lifetime caps (a permanently locked PIN needs the sender to issue new ones). PINs come from `random_int`, are purged when the job ends, and never appear in logs.
- **Authorisation on the server**: prices, state changes, who may see what, and PIN checks are all decided server-side. A job a caller may not see answers `404`, never `403`, so identifiers cannot be enumerated. Other parties see addresses reduced to an area until they have accepted the job; after a hand-off the first driver loses contact details; involved drivers see areas only 7 days after completion.
- **Public tracking links** carry 64 random bits, show a redacted view (progress, first name, vehicle, areas, never exact addresses or PINs), are rate limited, and expire 14 days after the job ends.

### Input, uploads and storage

- Every SQL statement is prepared; no input is concatenated into SQL. Request bodies are capped (64 KB; 700 KB for the proof photo). Strings are validated as UTF-8, trimmed, length-capped, and control characters are rejected.
- **Proof photos**: only the delivery endpoint accepts them. The type is decided by looking at the bytes (JPEG or PNG), not by what the client declares; size cap 400 KB decoded, dimension caps, a per-user cap (200 MB) and a site cap; random file names; the file is served only through an authenticated endpoint to people on that job; deleted 30 days after completion (24 hours for demo accounts). The app shrinks the photo in the browser before upload.
- Errors are generic to the client (`Internal server error`); details go to the server log without request bodies, tokens, PINs or passwords.
- Concurrency: every state change runs in one immediate SQLite transaction, so two racing requests cannot both win; a stress test (`tests/integration/run_soak.sh`) exercises this.

### Privacy

- Data kept is the minimum the features need (see `/privacy.html`). No tracking of any kind; location is read only when the user taps **Use my location**; drivers' coordinates exist only while they are online and are not stored on past jobs.
- **Account deletion** (`DELETE /api/auth/me` or the Account page, password required) anonymises the profile (name, email, phone, password), blanks notes, recipient details and custody-event notes on the user's jobs, replaces addresses with areas and rounds coordinates, deletes vehicles, fuel logs and proof photos, and kills the old tracking links. Payments stay as a financial record with the reference blanked.
- **Details are released in stages.** Anyone can sign up as a driver and accept a job, so an accepted job first shows only what is needed to get there: an area for jobs more than an hour away, the exact pickup (and the drop-off as an area) for a job that is on its way, and names, phone numbers, notes and exact addresses only once the driver has arrived. A driver can accept at most 60 jobs a day and hold 10 upcoming ones. Still open: drivers are not vetted (identity, licence, insurance); add an approval step before a public launch.
- **The driver map is coarse.** `/rides/nearby` shows a per-viewer opaque handle (never the account id), positions snapped to about 1 km, distance and ETA measured to that cell, nothing beyond 15 miles, at most 10 queries a minute and 120 an hour per user. A car is still recognisable by first name, rating and vehicle: that is what "find a car" is.
- **Sign-in cannot be switched off by one person.** The hard lock after repeated wrong passwords is per (e-mail, client address), so someone who knows an e-mail address locks out only their own address; a cap of 60 failures an hour per e-mail slows guessing spread over many addresses and never applies to an address that signed in to that account in the last 14 days. The shared limit on costly password hashes counts only hashes that really run and is fed at most 30 a minute per client address.
- Retention: PINs purged at completion or cancellation, proof photos 30 days, tracking links 14 days, rate-limit rows 2 days (familiar sign-in sources, kept as a hash of e-mail and client, 14 days), stale requests closed automatically, demo accounts and everything they created removed after 24 to 48 hours.

### Demo isolation

Demo and real data never mix: demo visitors get isolated throwaway accounts (the pool is bounded without ever turning a visitor away: a client address keeps at most 6 partitions and a full pool deletes its oldest idle partitions), real users never see demo jobs, and with demo mode off the simulated and throwaway accounts cannot sign in at all. While demo is on, every non-cash payment is simulated whatever configuration exists, so a handle or key set by mistake still cannot be charged or shown.

## Known limits of a proof of concept

Read these as the honest edges of this build, not as a complete list.

| Area | Limit |
|------|-------|
| Accounts | No email verification, no password reset (a forgotten password cannot be recovered), no multi-factor authentication, no CAPTCHA. Sign-up is open and limited only by per-address rate limits. |
| Identity and safety | No identity, licence, insurance or background checks for drivers; no way for a rider to verify a driver beyond the vehicle snapshot and ratings; no in-app emergency button. Do not run a real service on this alone. |
| Token storage | The token is kept in `localStorage`, so a successful script injection would steal it. The CSP is the defence; `style-src` still allows `'unsafe-inline'` (React inline styles) and two Google Fonts hosts that the app does not use. Tokens are stateless: apart from the revocation actions above, a stolen token works until it expires. |
| Rate limiting | Per address only. Attackers with many addresses, or users behind one shared address, are not handled well. With `trust_proxy` set wrongly, every visitor shares one bucket (or anyone can fake an address). |
| Payments | Cash App, Venmo, PayPal and Zelle cannot be verified by the server. The rider's "I paid" is only a **report**: the trip stays awaiting payment and out of the driver's earnings until a driver of the trip confirms the money arrived (`POST /rides/{id}/pay/received`). The handles are the operator's, so money does not reach drivers through the app: reconcile in each app, or leave those methods off and offer only card and cash. Stripe is the only verified rail, its code has been **tested against a fake server only**, there are no webhooks (confirmation is by fetching the session), no refunds, no disputes handling, no email receipts, no tax handling, and only keys starting `sk_` are accepted. |
| Location | No geocoder and no routing: typed addresses are never verified and distance is an estimate the rider confirms (only coordinate picks are computed). The map is illustrative. A driver could accept a job whose distance was understated; drivers see distance and fare before accepting. |
| PINs | Four digits (10,000 combinations), protected by lockouts, not by entropy. They prove a hand-over only as far as the people involved are honest. |
| Photos | The browser strips metadata by redrawing the image; the server does not re-encode, so a photo uploaded straight to the API keeps any embedded metadata. |
| Storage | One SQLite file on one server: no replication, one writer at a time, limits set by the hosting plan. Backups are manual or cron based ([DEPLOY.md](DEPLOY.md)). |
| Operations | No admin interface, no audit log of operator actions, no alerting. Logs are plain files. |
| Supply chain | `npm ci` needs `legacy-peer-deps` because `vite-plugin-pwa` declares Vite 7 as its newest supported version while the project uses Vite 8. There is no automated dependency scanning in this repository. The Docker image is only as current as its last rebuild. |
| Testing | The contract suite (188 tests), the configuration matrix, the soak test, the browser specs and the bundle checks are in the repository. There has been **no independent security review or penetration test**. |
| Hosting | The `.htaccess` rules were exercised in a simulation and on the target host's documented feature set, not in a full Apache run during the build; follow the live checks in [DEPLOY.md](DEPLOY.md) after every deployment. |

## Before real money

Work through this list, in roughly this order, before enabling live payments or letting real riders and drivers use the service.

1. **Legal and regulatory**: licences or permits for passenger and courier services where you operate, insurance for drivers and cargo, driver vetting, tax handling, consumer terms, a reviewed privacy notice and a data-subject request process. Replace the demo wording in `frontend/public/privacy.html` and the app.
2. **Account safety**: add email verification and password reset (needs outbound mail), consider multi-factor authentication, add bot protection (for example a CAPTCHA or Turnstile style challenge) on sign-up and login, and notify users on password change.
3. **Payments**: rehearse Stripe in test mode end to end, add webhook confirmation as a second path, define refunds and disputes, keep the live key only in the out-of-web-root configuration, rotate it on any suspicion. For handle-based methods, decide who reconciles them and how drivers are paid, or leave those methods off.
4. **Driver onboarding and safety**: identity, licence and vehicle checks, a support channel, an in-app way to reach emergency help and report a driver or rider.
5. **Location**: add a geocoder and routing provider (and review the privacy impact) so distance and addresses are verified rather than declared.
6. **Perimeter**: put a CDN or web application firewall in front (and then set `trust_proxy` correctly and re-run the proxy check), add network-level rate limiting, remove the unused Google Fonts hosts from the CSP, and consider a longer HSTS period once HTTPS is settled.
7. **Session model**: decide whether to keep tokens in `localStorage` with the strict CSP, shorten their lifetime, or move to an HttpOnly cookie design (which brings CSRF protection back into scope).
8. **Monitoring and response**: an uptime monitor on `/api/health`, alerts on 5xx and disk use, log retention, an incident plan, and a rehearsed secret rotation (delete the signing key file to sign everyone out; replace the Stripe key).
9. **Data resilience**: automated backups off the hosting account and a restore you have practised.
10. **Independent review**: a code review or penetration test of the PHP API and the browser app, and a dependency audit of the frontend build, with fixes before launch.
