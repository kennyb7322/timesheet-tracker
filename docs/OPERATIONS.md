# Operating RideshareB

Day-to-day running of a deployed RideshareB: how to tell it is healthy, where the logs and data are, how demo data cleans itself up and how to reset it, and what to do when something breaks. Setup is in [DEPLOY.md](DEPLOY.md); security background is in [SECURITY.md](SECURITY.md).

## Health endpoint

`GET /api/health` needs no sign-in and touches the database, so it proves PHP, the data folder and SQLite all work.

| Answer | Meaning |
|--------|---------|
| `200 {"ok":true,"status":"ok","service":"rideshareb","version":"1.1.0","db":true,"demo":true}` | healthy. `demo` says which mode is running. |
| `503 {"ok":false,"status":"error",...,"db":false,"demo":...}` | the database cannot be opened or written (data folder missing, permissions, disk full, lock). |
| `500 {"detail":"Unsafe data directory"}` | the configured data folder is not allowed (relative, inside the web root or app folder, contains `..`, or under `public_html`). Fix `data_dir`. |
| anything else, HTML, or a timeout | PHP or the web server is down or misconfigured; look at the host's error log. |

Use it for uptime monitoring (a keyword check for `"ok":true`, every minute or five). Railway's health check and the Docker `HEALTHCHECK` already call it. `GET /api/payments/methods` is a good second probe after configuration changes: it shows which payment methods are enabled.

A fuller check after a deployment is `python3 tests/smoke_live.py https://HOST` (creates throwaway demo accounts, drives a ride through its lifecycle; demo mode only).

## Where things are

```
<data_dir>/                          the data folder, outside the web root (mode 0700, owned by the web server user)
  <db_file>                          SQLite database (+ -wal and -shm while running)
  <secret_file>                      64 hex characters: the token-signing key (mode 0600)
  proof/                             proof-of-delivery photos <rideId>-<16 hex>.jpg|png (served only through the API)
  app.log, app.log.1                 request log, rotated at 2 MB (one older generation kept)
  php-error.log                      PHP and application errors
  .htaccess, index.html, web.config  deny-all files the app writes on first run (defence in depth)
```

| Setup | Data folder |
|-------|-------------|
| Hostinger | `/home/ACCOUNT/domains/SITE/rb-data` (next to `public_html`), as set in `rb-config.php` |
| Docker or Railway | `/var/www/rb-data`, a volume |
| Local `./start.sh` | `./rb-data` (git-ignored) |
| Tests | a throwaway folder under the system temp directory |

The web root holds only code and the built app: replacing it never touches data, and nothing in it is secret except the stub `api/config.php`.

## Logs

| Log | Contents | Notes |
|-----|----------|-------|
| `app.log` | one line per API request: UTC time, method, path, status, duration, a salted hash of the client address | no bodies, tokens, PINs or passwords; tracking paths are masked to `/track/*`. The hash lets you tell clients apart (and check proxy settings) without storing addresses. |
| `php-error.log` | errors the app logs, for example `stripe session create failed with status ...`, `housekeeping failed`, unexpected exceptions | generic messages go to the client; the detail is here. |
| Web server log | access and error log of Apache or LiteSpeed | Hostinger: hPanel, the site's error log. Docker: `docker logs rideshareb` (Apache writes to stderr and stdout). |

Things worth searching for: status `500` or `503` in `app.log`; a burst of `429`; many `401` from one hash; `Unsafe data directory`; `Database unavailable`. Look at the size of `proof/` and the free space of the account or volume weekly.

## What runs by itself (no cron needed)

Housekeeping runs **inside normal requests, at most once an hour**, after the response has been sent. It deletes rate-limit rows older than 2 days, PIN-attempt rows of finished jobs older than 2 days, proof photos 30 days after completion (24 hours for demo jobs), takes drivers offline that have not sent a heartbeat for an hour, closes stale requests (see below) and purges expired demo groups. Quiet sites therefore clean up when the next visitor arrives.

Stale-request handling, so nothing hangs forever (the same rules run when a job is read or changed, not only hourly): an unaccepted request is cancelled after 30 minutes ("No driver found"; scheduled ones 30 minutes after the pickup time); an accepted job the driver never starts is cancelled after 3 hours and flagged; a trip with no activity is closed after 12 hours (rides and freight) or 48 hours (deliveries); an hourly hire completes itself 30 minutes after the rider asks to end it, or 3 hours after its booked time runs out; a driver who cancels before the trip starts puts the job back on the list.

## Demo mode operations

- **Throwaway accounts** last 24 hours. A group of demo accounts and everything it created (jobs, custody events, ratings, payments, fuel logs, vehicles, proof photos) is removed once its newest account has expired, so the data disappears within 24 to 48 hours without any action.
- **Capacity**: at most 300 live throwaway accounts (above that `POST /api/demo/login` answers `503`) and 20 new ones per address per hour.
- **Simulated drivers** (five, near the pickup) and the sender "Demo Sender" are created on demand the first time something needs them; you never seed anything by hand.
- Visitors never see each other's data, and real accounts never see demo data.

### Resetting demo data

You normally do not need to. To force a clean slate on a **demo-only site** (never on a site with real accounts):

1. Stop traffic for a moment (on Hostinger, rename `.htaccess` to `.htaccess.off`; in Docker, `docker stop`).
2. In the data folder delete the database files (`<db_file>`, `<db_file>-wal`, `<db_file>-shm`) and the `proof/` folder. Keep `<secret_file>`, or delete it as well to sign everybody out.
3. Restore traffic. The first request creates a new database; simulated accounts reappear on demand.

A safer variant that keeps the old data for inspection: change `db_file` in the configuration to a new name, and later delete the old file yourself. Changing the setting takes effect on the next request; the configuration file is read on every request.

On a site that was once in demo mode and is now live, leave the database alone: demo accounts cannot sign in when demo is off and are hidden everywhere; housekeeping removes them when they expire.

## Routine

| When | Do |
|------|----|
| Continuously | uptime monitor on `/api/health` |
| Daily | glance at `php-error.log`; confirm last night's backup file exists ([DEPLOY.md](DEPLOY.md#backups-of-rb-data)) |
| Weekly | free space; size of `proof/`; copy backups off the account; skim `app.log` for 5xx and 429 bursts |
| Monthly | restore a backup on staging; check the PHP version in the host panel (keep it on a supported release); rebuild and redeploy to pick up dependency fixes (`python3 tools/build_hostinger.py`, or rebuild the Docker image so the base image is refreshed) |
| After every deployment | the post-deploy checklist in [DEPLOY.md](DEPLOY.md#post-deploy-checklist) |

## Incident quick reference

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Everything answers `500` with `Unsafe data directory` | `data_dir` is relative, under `public_html`, inside the app or web root, or missing | Set an absolute folder outside the web root ([DEPLOY.md](DEPLOY.md#what-you-need)) |
| `503` from `/api/health`, `"db":false` | folder missing or not writable, disk or quota full, file permissions after a restore | Create or chmod the folder (0700, owned by the web user), free space, then re-check |
| Occasional `503 {"detail":"Busy, retry"}` | SQLite write lock during a burst (waits up to 5 seconds) | Normal under load; the app retries. If constant, reduce traffic or move to a larger plan |
| Every visitor is rate limited together (`429` for new people) | behind a proxy or CDN with `trust_proxy` off, so all visitors share one address | Run the proxy check, set `trust_proxy` and `trust_proxy_hops` ([DEPLOY.md](DEPLOY.md#post-deploy-checklist)) |
| Everybody was signed out | `secret_file` was replaced, deleted or renamed | Expected after any of those; restore the old key file to bring old sessions back |
| Sign-in works but the API answers `401 Not authenticated` | the host strips the `Authorization` header and the `.htaccess` was not uploaded | Upload `.htaccess` (the app also reads `X-RB-Authorization`, and the rule in `.htaccess` passes the header to PHP) |
| Blank page or stale app after a deployment | an old service worker or cached `index.html` | Reload once; check `Cache-Control` of `index.html` and `sw.js` is `no-cache` |
| Card payments answer `502` | Stripe unreachable from the host, or the key is wrong | Check `php-error.log`, the key (`sk_...`), outbound HTTPS from the host |
| Payment methods missing in live mode | handle empty or invalid (only `A-Za-z0-9._@$+-`, 1 to 64 characters) | Correct the handle; check `GET /api/payments/methods` |
| Scheduled or expiry behaviour looks wrong | `now_offset` or `rate_limit_scale` left set (test knobs) | Remove them from the configuration and the environment |
| Suspected token theft | any | Delete or rename the signing key file (everyone signs in again), and ask affected users to change their password (which also signs out their other devices) |
| Proof photos stop being stored | site quota reached (`proof_quota_mb`) or disk full | Raise the quota, free space, or wait for the 30-day deletion |

## Changing configuration

Edit `rb-config.php` (or the environment variables) and save: the file is read on every request, no restart is needed (in Docker, changing environment variables needs a container restart). Use `GET /api/health` (shows `demo`) and `GET /api/payments/methods` (shows which methods are enabled; it never contains a handle) to confirm the change took effect.
