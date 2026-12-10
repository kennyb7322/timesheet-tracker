# syntax=docker/dockerfile:1
# RideshareB: PHP 8.3 + Apache + SQLite (pdo_sqlite). No Python or Node at runtime.
#
#   docker build -t rideshareb .
#   docker run --rm -p 8080:8080 -v rideshareb-data:/var/www/rb-data rideshareb        # demo mode, http://localhost:8080
#
# Railway and other platforms that inject $PORT work as they are (Apache listens on $PORT, default 8080).
# The data directory (database, signing key, proof photos, logs) is /var/www/rb-data: mount a volume there or the data
# disappears with the container. It lives outside the web root (/var/www/html) on purpose.
# Configuration comes from environment variables (RB_DEMO, RB_HANDLE_*, RB_STRIPE_SECRET, ...): see docs/DEPLOY.md.

# ---- stage 1: build the single page app ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci --no-audit --no-fund || npm install --legacy-peer-deps --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- stage 2: PHP + Apache ---------------------------------------------------------------------------------------------
FROM php:8.3-apache AS runtime

# pdo_sqlite, sqlite3, mbstring, curl and openssl ship with the official image; fail the build early if that ever changes.
RUN php -r 'foreach (["pdo_sqlite", "sqlite3", "curl", "mbstring", "openssl", "json"] as $e) { if (!extension_loaded($e)) { fwrite(STDERR, "missing PHP extension: $e\n"); exit(1); } }' \
 && a2enmod rewrite headers deflate setenvif \
 && a2dismod -f autoindex \
 && rm -f /etc/apache2/conf-enabled/serve-cgi-bin.conf

COPY docker/apache-rb.conf /etc/apache2/conf-available/rb.conf
COPY docker/php-rb.ini /usr/local/etc/php/conf.d/zz-rb.ini
COPY docker/entrypoint.sh /usr/local/bin/rb-entrypoint

# Apache listens on $PORT (Railway sets it; the default keeps `docker run -p 8080:8080` working).
ENV PORT=8080
RUN a2enconf rb \
 && sed -ri 's/^Listen 80$/Listen ${PORT}/' /etc/apache2/ports.conf \
 && sed -ri 's/<VirtualHost \*:80>/<VirtualHost *:${PORT}>/' /etc/apache2/sites-available/000-default.conf \
 && chmod 0755 /usr/local/bin/rb-entrypoint

# Application: built SPA + API + the same .htaccess files the Hostinger bundle uses. Root-owned and not writable by www-data.
COPY --from=frontend /build/frontend/dist/ /var/www/html/
COPY server/api/ /var/www/html/api/
COPY server/htaccess.docroot /var/www/html/.htaccess
COPY server/htaccess.assets /var/www/html/assets/.htaccess
RUN rm -f /var/www/html/api/config.php

# Data directory, outside the web root. RB_ALLOW_HTTP=1 turns the HTTPS redirect off (TLS is the platform's or the reverse proxy's job here);
# unset it if this container is exposed directly on a TLS-enabled Apache.
RUN mkdir -p /var/www/rb-data && chown www-data:www-data /var/www/rb-data && chmod 0700 /var/www/rb-data
ENV RB_DATA_DIR=/var/www/rb-data \
    RB_DEMO=1 \
    RB_ALLOW_HTTP=1
VOLUME ["/var/www/rb-data"]

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["php", "-r", "$c = stream_context_create(['http' => ['timeout' => 4]]); exit(@file_get_contents('http://127.0.0.1:' . getenv('PORT') . '/api/health', false, $c) === false ? 1 : 0);"]

ENTRYPOINT ["rb-entrypoint"]
CMD ["apache2-foreground"]
