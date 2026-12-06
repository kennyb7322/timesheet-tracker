# Hostinger hosting notes (verified 6 December 2026)

Measured on `rideshareb.youseesolutions.com` with a temporary read-only probe page, since removed.

| Item | Result | What it means for RideshareB |
|---|---|---|
| Web server | LiteSpeed (reads `.htaccess`; `mod_rewrite`, `mod_headers`, `mod_expires` present) | The production `.htaccess` in this repo works as written. |
| PHP | 8.3.37, `memory_limit` 512M, `max_execution_time` 300, `open_basedir` empty | No special settings needed. |
| Extensions | `pdo_sqlite`, `sqlite3`, `mbstring`, `curl`, `openssl`, `gd`, `intl`, `fileinfo` present; `sodium` absent | The backend needs only `pdo_sqlite` and `json`; `curl` is used only for Stripe. Nothing depends on `sodium`. |
| Password hashing | `PASSWORD_ARGON2ID` available | Argon2id is used. |
| SQLite | 3.54.1; `PRAGMA journal_mode=WAL` returns `wal`; create, insert and read work | WAL mode is supported on this filesystem. |
| Data folder | The folder above the web root (`/home/<account>/domains/<site>/`) is writable | `rb-data/` is created next to `public_html/`, outside the web root. |
| Client address | `REMOTE_ADDR` already holds the visitor's real address (also in `X-Forwarded-For` and `X-Real-IP`) | Leave `trust_proxy` false. Per-address rate limits work as is. |
| HTTPS | `HTTPS=on`, `X-Forwarded-Proto: https` | HSTS can be sent when the request is HTTPS. |
| Caching | An `x-lscache` header reaches PHP (server-level page cache exists) | API responses must keep `Cache-Control: no-store`, and no `X-LiteSpeed-Cache-Control` header is sent. |

## Uploading

Files go up through the file-manager upload address from the Hostinger API call `hosting_files_generate-upload-url`
(resumable TUS protocol; send `X-Auth` and `X-Auth-Rest`). The same file-manager API accepts `DELETE` on
`.../api/resources/public_html/<path>` for removing a file. Upload `.htaccess` last so new rules never point at files that are not there yet.
Hostinger leaves a placeholder `default.php` in a new site; an `index.html` takes precedence, so it can stay.
