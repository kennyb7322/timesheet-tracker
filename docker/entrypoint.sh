#!/bin/sh
# Prepares the data directory, then hands over to the stock php:apache entrypoint.
# A mounted volume usually arrives owned by root; Apache's workers run as www-data and must be able to write there.
set -eu
DIR="${RB_DATA_DIR:-/var/www/rb-data}"
mkdir -p "$DIR"
chown www-data:www-data "$DIR" 2>/dev/null || true
chmod 0700 "$DIR" 2>/dev/null || true
# Files created by an earlier run as another user (restored backups, root shells): fix ownership without touching the rest.
find "$DIR" ! -user www-data -exec chown www-data:www-data {} + 2>/dev/null || true
exec docker-php-entrypoint "$@"
