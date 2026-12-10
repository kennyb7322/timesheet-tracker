# Deploying RideshareB

Two supported targets, both running the same code: **Hostinger shared hosting** (Apache or LiteSpeed, PHP 8.x, SQLite) and **Docker** (`php:8.3-apache`, also used for Railway). There is no Python or Node at runtime.

Contents: [What you need](#what-you-need) · [Build the bundle](#build-the-bundle) · [Hostinger step by step](#hostinger-step-by-step) · [Post-deploy checklist](#post-deploy-checklist) · [Updating and rolling back](#updating-and-rolling-back) · [Docker and Railway](#docker-and-railway) · [Configuration reference](#configuration-reference) · [From demo to live payments](#from-demo-to-live-payments) · [Backups](#backups-of-rb-data)

## What you need

- A site (or subdomain) with **HTTPS** and PHP **8.1 or newer** (8.3 is what the live target runs) with `pdo_sqlite`. `curl` is needed only for Stripe. `docs/HOSTING_NOTES.md` records what was measured on the Hostinger plan: PHP 8.3.37, `pdo_sqlite` present, SQLite WAL mode works, `REMOTE_ADDR` already holds the visitor's address.
- The site must be served from the **root of its own host name** (for example `rideshareb.youseesolutions.com`), not from a sub-folder: the app's manifest and service worker use `/`.
- A folder for data **outside the web root**. The app refuses to start (`500 Unsafe data directory`) if the data folder is relative, inside the document root, inside the application folder, contains `..`, or has `public_html` anywhere in its path.

## Build the bundle

On any machine with Node 22 (or 20.19+), npm and Python 3.11:

```bash
python3 tools/build_hostinger.py
```

This runs `npm ci` (falling back to `npm install --legacy-peer-deps`), builds the frontend, and writes:

| Output | What |
|--------|------|
| `dist-hostinger/` | The folder to put in the site's document root |
| `rideshareb-hostinger.zip` | The same files, flat, in a deterministic zip |
| `dist-hostinger/MANIFEST.json` | SHA-256 and size of every file (the web server refuses to serve it) |

The script then runs `tools/check_bundle.py`, which fails the build if the bundle contains `config.php`, tests, databases, keys, source maps, a listed word, a secret-looking string, if the API tree is incomplete, if any PHP file has a syntax error, or if the `.htaccess` policy (HTTPS redirect, deny rules, CSP and the other headers, cache rules) is weakened. It also simulates the rewrite rules against the real file tree to confirm that `lib/`, config files, databases and dotfiles are denied. The simulation approximates Apache; the live checks below are the real proof.

All three outputs are git-ignored build products.

## Hostinger step by step

Names in capitals are yours: `ACCOUNT` is the account folder name shown in File Manager (for example `u123456789`), `SITE` the domain folder.

### 1. Prepare the site

1. In hPanel create the subdomain (for example `rideshareb.youseesolutions.com`) and wait until it is active.
2. Turn on SSL for it and enable **Force HTTPS**. (The bundle's `.htaccess` also redirects HTTP to HTTPS.)
3. Choose **PHP 8.3** (or newer) for the site in hPanel, *Advanced, PHP Configuration*.

### 2. Create the data folder and the configuration, outside `public_html`

In File Manager (or SFTP) next to the `public_html` folder, never inside it:

```
/home/ACCOUNT/domains/SITE/rb-data/          the data folder (empty; the app creates what it needs, mode 0700)
/home/ACCOUNT/rb-config.php                   the real configuration
```

`rb-config.php` (start from `api/config.sample.php`; it must begin with the guard line):

```php
<?php
if (!defined('RB_APP')) { http_response_code(404); exit; }
return [
    'demo'        => true,                                  // keep true until you have worked through "From demo to live payments"
    'data_dir'    => '/home/ACCOUNT/domains/SITE/rb-data',  // absolute, outside every public_html
    'db_file'     => 'rb-9f3c1a7e52d04b86.sqlite',          // long random names so the files are not guessable
    'secret_file' => 'rb-key-61c8e0b7a3f2d915.key',
    'handles'     => ['cashapp' => '', 'venmo' => '', 'paypal' => '', 'zelle' => ''],
    'stripe_secret' => '',
    'public_url'  => 'https://rideshareb.youseesolutions.com',
];
```

Generate your own random names (for example `openssl rand -hex 8`); the values above are only an illustration of the shape. Names may contain letters, digits, `.`, `_`, `-`.

### 3. Upload the bundle

1. In hPanel File Manager open the site's **document root** (the folder that holds, or will hold, `index.html`), enable *show hidden files*, upload `rideshareb-hostinger.zip` and choose **Extract** into that folder. The zip is flat: `index.html`, `assets/`, `api/`, `.htaccess` end up directly in the document root. (Uploading with SFTP instead works too: upload everything, **`.htaccess` last**, so the rules never point at files that are not there yet.)
2. Delete the uploaded zip from the document root afterwards.
3. Hostinger leaves a placeholder `default.php` in a new site. An `index.html` takes precedence, so it may stay; deleting it is tidier.

### 4. Point the app at its configuration

Create `api/config.php` in the document root with exactly this (a two-line stub that pulls in the real file, so nothing secret sits in the web root):

```php
<?php if (!defined('RB_APP')) { http_response_code(404); exit; }
return require '/home/ACCOUNT/rb-config.php';
```

On hosts where you can set environment variables you can skip the file entirely: every key below also exists as an `RB_*` environment variable, and the variable wins over the file.

### 5. Run the post-deploy checklist (next section)

## Post-deploy checklist

Run these against your real address (`HOST` below). Every line must come out as stated. Keep `curl`'s `-L` off so redirects are visible.

| # | Check | Command | Expect |
|---|-------|---------|--------|
| 1 | The API answers | `curl -s https://HOST/api/health` | `{"ok":true,"status":"ok","service":"rideshareb",...,"db":true,"demo":true}` |
| 2 | Modules and config are denied | `curl -s -o /dev/null -w '%{http_code}\n' https://HOST/api/lib/auth.php` and the same for `/api/config.php`, `/api/config.sample.php`, `/api/lib/` | `403` (or `404`): an error page, never PHP source, JSON or a blank 200 |
| 3 | Other private files are denied | same for `/MANIFEST.json`, `/.htaccess`, `/api/.htaccess` | `403` |
| 4 | The data folder is not web-reachable | `curl -s -o /dev/null -w '%{http_code}\n' https://HOST/rb-data/DB_FILE` (your real `db_file` name) | `404` or `403`; also confirm in File Manager that the folder is **not** under `public_html` |
| 5 | HTTP goes to HTTPS | `curl -sI http://HOST/ \| head -3` | `301` with `Location: https://HOST/` |
| 6 | Security headers | `curl -sI https://HOST/ \| grep -iE 'content-security-policy\|strict-transport\|x-frame\|referrer-policy\|permissions-policy\|x-content-type'` | all six present; the CSP starts `default-src 'self'; script-src 'self'` |
| 7 | Caching | `curl -sI https://HOST/index.html \| grep -i cache-control` and the same for one file under `/assets/` | `no-cache`; `public, max-age=31536000, immutable` |
| 8 | No handles in demo | `curl -s https://HOST/api/payments/methods` | only `cash` is `enabled`; the other methods carry the note `Demo - simulated`; no handle or link anywhere |
| 9 | The files are the ones you built | download the document root, then `python3 tools/build_hostinger.py --verify <downloaded folder>` | `verify: OK` (extra `api/config.php` is expected) |
| 10 | Client address (proxy check) | see below | each device shows its own public address |
| 11 | Phone test | open the site on a phone, tap **Demo as rider**, then **Add to Home Screen** or **Install app** | the demo ribbon shows; the app installs |

**Proxy check (item 10).** Upload a temporary `ipcheck.php` to the document root:

```php
<?php header('Content-Type: text/plain'); echo $_SERVER['REMOTE_ADDR'], "\n", $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '-';
```

Open it from a phone on mobile data and from your home network, then **delete it**. If `REMOTE_ADDR` shows each device's own public address (as measured on the Hostinger plan), leave `trust_proxy` off. If both show the same address (a shared proxy or CDN in front) and `X-Forwarded-For` carries the visitor, set `trust_proxy` to `true` and `trust_proxy_hops` to the number of proxies that append to the header (usually 1), then check again. Leaving it off behind a shared proxy makes every visitor share one rate-limit bucket; turning it on without a proxy would let anyone fake their address.

**Optional full smoke test** (creates throwaway demo accounts that expire in 24 hours): `python3 tests/smoke_live.py https://HOST`. Add `LOOPS=95` as an environment variable to wait for the whole simulated trip lifecycle.

If check 1 answers `500` with `Unsafe data directory`, the data folder in `rb-config.php` is wrong (see [What you need](#what-you-need)); the reason is in the host's PHP error log. If it answers `503`, the data folder is not writable.

## Updating and rolling back

**Update**
1. Back up first ([Backups](#backups-of-rb-data)). The app upgrades its database schema by itself on the first request after an update, and upgrades are forward only.
2. Build the new zip. Upload and extract over the document root. Do **not** delete `api/config.php` and never touch `rb-data/`. Upload `.htaccess` last.
3. Re-run checks 1, 2, 6 and 9. Visitors get the new app on their next visit: the service worker updates in the background and the new version is used the next time the app is opened.

**Roll back**: re-extract the previous zip (keep each release's zip). If the new version changed the database schema, restore the database backup taken in step 1 as well, because an older app cannot read a newer schema.

## Docker and Railway

```bash
docker build -t rideshareb .
docker run -d --name rideshareb -p 8080:8080 \
  -v rideshareb-data:/var/www/rb-data \
  rideshareb                                  # demo mode, http://localhost:8080
```

What the image does: builds the frontend in a Node stage, then runs `php:8.3-apache` with `rewrite`, `headers`, `deflate` and `setenvif` enabled; the same two `.htaccess` files as the Hostinger bundle; PHP in production settings (`docker/php-rb.ini`); the data folder `/var/www/rb-data` (a volume, outside the web root `/var/www/html`, fixed up to the right owner at start); Apache listening on **`$PORT`** (default 8080); a health check on `/api/health`. The image sets `RB_DATA_DIR=/var/www/rb-data`, `RB_DEMO=1` and `RB_ALLOW_HTTP=1`.

`RB_ALLOW_HTTP=1` switches the `.htaccess` HTTPS redirect off, because inside a container TLS is the platform's or your reverse proxy's job. If you terminate TLS in this Apache itself, unset it.

Configure with environment variables (`-e RB_DEMO=0 -e RB_HANDLE_ZELLE=...`), or mount a config file and set `RB_CONFIG`:

```bash
docker run -d -p 8080:8080 -v rideshareb-data:/var/www/rb-data \
  -v /srv/rideshareb/rb-config.php:/etc/rideshareb/config.php:ro -e RB_CONFIG=/etc/rideshareb/config.php rideshareb
```

**Railway**
1. New project, deploy from the GitHub repository. `railway.json` selects the Dockerfile and sets the health check to `/api/health`.
2. Add a **volume** to the service mounted at `/var/www/rb-data`. Without it the database is lost on every deploy.
3. Variables: `RB_DEMO=1` to start. Railway sets `PORT` itself. Add `RB_PUBLIC_URL=https://<your-domain>`.
4. Railway's edge proxy adds `X-Forwarded-For`; inside the container every visitor otherwise looks like the proxy. Set `RB_TRUST_PROXY=1` and `RB_TRUST_PROXY_HOPS=1` (raise the hop count if another proxy, such as a CDN, sits in front). Verify with the data folder's `app.log`: its last column is a hash of the client address and must differ between a phone on mobile data and your home network.
5. Generate a domain (or attach yours) and run the checklist above, adjusting items 4, 9 and 10.

The `.dockerignore` keeps `server/api/config.php`, `rb-data/` and test files out of the build context, and the Dockerfile deletes any `config.php` it copied.

## Configuration reference

Resolution order, later wins: built-in defaults, the PHP file named by `RB_CONFIG` (else `api/config.php`), then environment variables. The file is read on every request.

| `config.php` key | Environment variable | Type, default | Meaning |
|------------------|----------------------|---------------|---------|
| `demo` | `RB_DEMO` | bool, `true` | Demo mode (see below) |
| `data_dir` | `RB_DATA_DIR` | string, required | Absolute data folder outside the web root |
| `db_file` | `RB_DB_FILE` | `rideshareb.sqlite` | Database file name inside `data_dir` |
| `secret_file` | `RB_SECRET_FILE` | `secret.key` | Token-signing key file name inside `data_dir` (created once, 64 hex characters, mode 0600) |
| `handles.cashapp`, `.venmo`, `.paypal`, `.zelle` | `RB_HANDLE_CASHAPP`, `RB_HANDLE_VENMO`, `RB_HANDLE_PAYPAL`, `RB_HANDLE_ZELLE` | strings, empty | Payment handles: 1 to 64 characters from `A-Za-z0-9._@$+-`; invalid or empty = method not offered. **Ignored while demo is on** |
| `stripe_secret` | `RB_STRIPE_SECRET` | string, empty | Must start with `sk_`. Empty = card payments off. **Ignored while demo is on** |
| `stripe_api_base` | `RB_STRIPE_API_BASE` | `https://api.stripe.com` | For tests only; leave alone |
| `public_url` | `RB_PUBLIC_URL` | empty | Canonical origin for Stripe return links; empty = taken from the request's `Host` |
| `trust_proxy` | `RB_TRUST_PROXY` | bool, `false` | Read the visitor address from `X-Forwarded-For` (only behind a proxy you control) |
| `trust_proxy_hops` | `RB_TRUST_PROXY_HOPS` | int, `1` | How many proxies append to `X-Forwarded-For` |
| `demo_max_live` | `RB_DEMO_MAX_LIVE` | int, `300` | Live throwaway demo accounts; a full pool deletes the oldest idle partitions instead of refusing |
| `proof_quota_mb` | `RB_PROOF_QUOTA_MB` | int, `1024` | Cap on stored proof photos for the whole site (each user also has a 200 MB cap) |
| `demo_autodispatch_seconds`, `demo_handoff_accept_seconds`, `demo_speed` | `RB_DEMO_AUTODISPATCH_SECONDS`, `RB_DEMO_HANDOFF_ACCEPT_SECONDS`, `RB_DEMO_SPEED` | `20`, `30`, `1.0` | Demo timings; leave as they are |
| `rate_limit_scale`, `now_offset` | `RB_RATE_LIMIT_SCALE`, `RB_NOW_OFFSET` | `1.0`, `0` | **Tests only. Never set in production** (they weaken rate limits and move the clock) |

Docker and the `.htaccess` also read `RB_ALLOW_HTTP` (see above).

**What demo mode changes**: the API reports `demo:true` and the app shows a small "Demo" ribbon; visitors can mint throwaway accounts; simulated drivers appear and accept requests automatically; every payment method except cash is simulated and labelled "Demo - no money moves", whatever handles or keys are configured, and no handle or payment link is ever shown. With demo off, none of that exists and the simulated accounts cannot sign in.

## From demo to live payments

Do not flip `demo` to `false` on a whim. The public site is a proof of concept. Work through this list on a **staging host first** (a second subdomain with its own `rb-data`), and only then on the real one.

**1. Decide what you are taking live, and whether you may.** Running a ride or courier service normally involves licences or permits, insurance, driver vetting and tax handling that depend on your location. RideshareB does none of that: it has no identity verification, no background checks, no document checks, and no email verification. Get advice before real people ride or drive.

**2. Understand what the payment methods really are.**
- **Cash**: always available, recorded as paid when chosen (trust based).
- **Cash App, Venmo, PayPal, Zelle**: the handles are **one set of handles for the whole site** (yours). The rider pays in that app and taps **I paid**, which only reports it: the trip counts as paid (and as the driver's earnings) when the driver taps **I received the payment**. The server cannot see or verify the transfer, and the money lands with you, not with the driver: you reconcile in each app and settle with drivers outside RideshareB. Only enable a method you will reconcile.
- **Stripe card**: Checkout Sessions created and confirmed by the server (`/pay`, `/pay/confirm`), amount checked against the stored amount. This code has been tested against a **fake Stripe server only**, never against Stripe itself. The app accepts only keys that start with `sk_`.

**3. Rehearse in Stripe's test mode.** On staging: `demo` false, `stripe_secret` set to a test key (`sk_test_...`), `public_url` set. Complete a full ride with a Stripe test card, confirm the ride shows paid, the amount in the Stripe dashboard equals the receipt (fare plus tip), and a cancelled or abandoned checkout leaves the ride unpaid. Only then swap in the live key, in `rb-config.php` outside the web root, never in a file under the web root, never in git.

**4. Replace the demo wording.** `privacy.html` (source: `frontend/public/privacy.html`) and parts of the app say "This is a demonstration". Edit the privacy text to match your real operation, and add terms of service, acceptable-use and refund language that counsel has reviewed, then rebuild.

**5. Start the live database clean.** A database that was once in demo mode is safe to take live (demo accounts cannot sign in when demo is off and are hidden everywhere), but a clean start is simpler to reason about: stop traffic, move the old `rb-data/` aside, let the app create a fresh one.

**6. Flip and verify.** Set `demo` to `false` (config file or `RB_DEMO=0`), set the handles you will reconcile and/or the Stripe key. Then:
- `GET /api/health` shows `"demo":false`; the ribbon and the demo buttons are gone; `POST /api/demo/login` answers `404`.
- `GET /api/payments/methods` lists exactly cash plus the methods you configured, with the right labels; unset methods are not enabled.
- Sign up two real accounts (one rider, one driver with a real vehicle). With **no simulated drivers**, requests wait for a real driver: have the driver go online and accept.
- Run a small real transaction per enabled method and confirm each one lands where you expect.
- Delete the test accounts through the app (Account, Delete account) and confirm the anonymisation.
- Re-run the whole [post-deploy checklist](#post-deploy-checklist), and take a backup.

**7. Work through [SECURITY.md](SECURITY.md), "Before real money"**, then switch on monitoring (see [OPERATIONS.md](OPERATIONS.md)).

**Rolling back to demo** is setting `demo` back to `true`. Real accounts and rides stay; demo visitors never see them.

## Backups of `rb-data`

`rb-data/` holds everything that cannot be rebuilt:

| Item | Why it matters |
|------|----------------|
| the database (`db_file`, plus `-wal` and `-shm` while running) | all accounts, trips, payments, custody events |
| the signing key (`secret_file`) | losing it only signs everybody out, but keep it with the database |
| `proof/` | proof-of-delivery photos (deleted by the app 30 days after completion) |
| `app.log`, `php-error.log` | logs; optional |

Copying the live database file while the app runs can capture a half-written state. Use SQLite's own snapshot, which is safe at any time. Save this as `/home/ACCOUNT/rb-backup.php` (outside every `public_html`) and edit the three paths:

```php
<?php
$db   = '/home/ACCOUNT/domains/SITE/rb-data/rb-9f3c1a7e52d04b86.sqlite';   // your db_file
$dir  = '/home/ACCOUNT/rb-backups';                                        // outside public_html
$keep = 14;                                                                // newest copies to keep
@mkdir($dir, 0700, true);
$dest = $dir . '/rideshareb-' . gmdate('Ymd-His') . '.sqlite';
$pdo  = new PDO('sqlite:' . $db);
$pdo->exec('VACUUM INTO ' . $pdo->quote($dest));      // consistent snapshot, needs SQLite 3.27+ (Hostinger has 3.54)
$files = glob($dir . '/rideshareb-*.sqlite'); sort($files);
foreach (array_slice($files, 0, max(0, count($files) - $keep)) as $f) @unlink($f);
echo "ok $dest\n";
```

Schedule it in hPanel, *Advanced, Cron Jobs*, once a day: `/usr/bin/php /home/ACCOUNT/rb-backup.php` (use the PHP path hPanel shows). Then, at least weekly, copy `/home/ACCOUNT/rb-backups/` and `rb-data/secret.key` and `rb-data/proof/` **off the hosting account** (download them, or use Hostinger's backup tools if your plan has them).

**Restore**: stop traffic (rename `.htaccess` temporarily), put the chosen snapshot in `rb-data/` under the name `db_file`, delete any `-wal` and `-shm` files next to it, keep the existing `secret.key`, restore `.htaccess`, then run checklist items 1 and 8. Practise a restore on staging once before you need it.

**Docker**: the same script works with `docker exec rideshareb php ...`; a volume copy is `docker run --rm -v rideshareb-data:/d -v "$PWD":/b alpine tar czf /b/rb-data.tgz -C /d .` (take a `VACUUM INTO` snapshot first, or stop the container, so the database is consistent).
