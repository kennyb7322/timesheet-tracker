#!/usr/bin/env python3
"""Release checks for the RideshareB deployment bundle (Python 3.11, standard library only).

    python3 tools/check_bundle.py [DIR]              check dist-hostinger (default) : structure, word scan, secrets, .htaccess
    python3 tools/check_bundle.py DIR --zip FILE     also check that the zip holds exactly the files listed in DIR/MANIFEST.json
    python3 tools/check_bundle.py --repo             scan the files tracked by git for the listed words and old brand names
    python3 tools/check_bundle.py --history [REV...] scan every added line and commit message in the git history (default: all refs)
    python3 tools/check_bundle.py --staged           scan the staged changes (used by tools/hooks/pre-commit)

Exit status 0 = every check passed, 1 = at least one failed (each failure is printed).

What it checks
  1. structure   required files exist; nothing that must never ship (config.php, tests, databases, keys, source maps, dotfiles
                 other than .htaccess, node_modules, Python files).
  2. words       the private word list of the content hygiene scan (read at run time from a file outside the repository, see
                 tools/wordlist.py, so no tracked file or commit spells it) plus the old brand names.
  3. secrets     private key blocks, live or test payment keys, fixed demo passwords, cloud and VCS tokens.
  4. .htaccess   the policy lines (CSP, headers, deny rules, caching) AND a small simulation of the rewrite rules against the real
                 bundle tree, to prove that lib/, config files, databases and dotfiles are denied. There is no Apache in the
                 build environment, so the simulation is an approximation of mod_rewrite: docs/DEPLOY.md lists the live curl checks.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# --------------------------------------------------------------------------------------------------------------------------
# Terms that must never ship: the old brand names (built in) and a private list that lives outside this repository
# (tools/wordlist.py). Nothing here spells the private list.
# --------------------------------------------------------------------------------------------------------------------------
sys.path.insert(0, str(Path(__file__).resolve().parent))
import wordlist  # noqa: E402

WORD_PATTERNS, TERMS_SOURCE = wordlist.load_patterns()
REQUIRE_TERMS = wordlist.require_terms()

SECRET_PATTERNS = [
    ("PEM private key or certificate block", re.compile(rb"-----BEGIN [A-Z ]+-----")),
    ("bare BEGIN (not an SQL transaction)", re.compile(rb"\bBEGIN\b(?!\s+(?:IMMEDIATE|TRANSACTION|DEFERRED|EXCLUSIVE)\b)")),
    ("live payment key", re.compile(rb"\b(?:sk|rk|pk)_live", re.I)),
    ("test payment key", re.compile(rb"\b(?:sk|rk)_test_[A-Za-z0-9]{8,}")),
    ("webhook secret", re.compile(rb"\bwhsec_[A-Za-z0-9]{8,}")),
    ("fixed demo password", re.compile(rb"password123", re.I)),
    ("AWS access key", re.compile(rb"\bAKIA[0-9A-Z]{16}\b")),
    ("GitHub token", re.compile(rb"\bgh[pousr]_[A-Za-z0-9]{20,}")),
    ("Slack token", re.compile(rb"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("placeholder payment handle of the old brand", re.compile(rb"\$U[C]S[R]ides", re.I)),
]

REQUIRED_FILES = [
    "index.html", "demo.html", "privacy.html", "manifest.webmanifest", "sw.js", "registerSW.js", "theme-init.js", "favicon.svg",
    "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
    ".htaccess", "assets/.htaccess", "MANIFEST.json",
    "api/index.php", "api/config.sample.php", "api/.htaccess", "api/lib/.htaccess", "api/lib/bootstrap.php", "api/lib/config.php",
    "api/lib/routes_system.php",
]
FORBIDDEN_PATHS = [  # regexes over the POSIX relative path
    (r"^api/config\.php$", "real configuration file"),
    (r"(^|/)(config\.local|\.env[^/]*|secret\.key|rb-config\.php)$", "secret or local configuration"),
    (r"(^|/)tests?/", "tests"),
    (r"\.(sqlite3?|db|sqlite-wal|sqlite-shm)$", "database file"),
    (r"(^|/)rb-data(/|$)", "data directory"),
    (r"\.(map|py|pyc|sh|log|bak|orig|rej|swp|zip|md)$", "source map, script, log, backup or document"),
    (r"(^|/)(node_modules|\.git|\.github|__pycache__)(/|$)", "tooling directory"),
    (r"(^|/)\.(?!htaccess$|well-known(/|$))[^/]+", "dotfile other than .htaccess"),
    (r"(^|/)(dev_router\.php|Dockerfile|package(-lock)?\.json)$", "development file"),
]

EXPECTED_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; "
                "frame-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'")

SKIP_REPO_FILES: set[str] = set()
SKIP_REPO_NAMES = {"package-lock.json"}
BINARY_EXT = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".woff", ".woff2", ".ttf", ".zip", ".pdf"}


class Report:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.passed: list[str] = []

    def ok(self, msg: str) -> None:
        self.passed.append(msg)
        print("ok    " + msg)

    def fail(self, msg: str) -> None:
        self.failures.append(msg)
        print("FAIL  " + msg)

    def check(self, cond: bool, ok_msg: str, fail_msg: str | None = None) -> None:
        (self.ok if cond else self.fail)(ok_msg if cond or fail_msg is None else fail_msg)


def files_under(root: Path) -> list[str]:
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames):
            out.append(Path(dirpath, name).relative_to(root).as_posix())
    return out


def scan(root: Path, rels: list[str], patterns: list[tuple[str, re.Pattern]], report: Report, what: str) -> int:
    hits = 0
    for rel in rels:
        p = root / rel
        try:
            data = p.read_bytes()
        except OSError as e:
            report.fail("cannot read %s: %s" % (rel, e))
            continue
        for label, pat in patterns:
            for m in pat.finditer(data):
                line = data.count(b"\n", 0, m.start()) + 1
                ctx = data[max(0, m.start() - 24): m.end() + 24].decode("utf-8", "replace").replace("\n", " ")
                report.fail("%s: %s in %s line %d near %r" % (what, label, rel, line, ctx))
                hits += 1
                if hits > 40:
                    return hits
    return hits


# --------------------------------------------------------------------------------------------------------------------------
# .htaccess parsing and a small mod_rewrite simulation
# --------------------------------------------------------------------------------------------------------------------------
class Rule:
    def __init__(self, conds: list[tuple[str, str, bool]], pattern: str, subst: str, flags: list[str]) -> None:
        self.conds, self.pattern, self.subst, self.flags = conds, pattern, subst, flags


def _split_args(line: str) -> list[str]:
    return re.findall(r'"[^"]*"|\[[^\]]*\]|\S+', line)


def parse_htaccess(text: str) -> tuple[list[Rule], list[re.Pattern]]:
    rules: list[Rule] = []
    denied: list[re.Pattern] = []
    pending: list[tuple[str, str, bool]] = []
    fm_regex: str | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r'<FilesMatch\s+"(.+)"\s*>$', line)
        if m:
            fm_regex = m.group(1)
            continue
        if line.startswith("</FilesMatch"):
            fm_regex = None
            continue
        if fm_regex is not None and line in ("Require all denied", "Deny from all"):
            denied.append(re.compile(fm_regex))
            continue
        if line.startswith("RewriteCond "):
            args = _split_args(line[len("RewriteCond "):])
            test, cpat = args[0], args[1]
            flags = args[2].strip("[]").split(",") if len(args) > 2 else []
            pending.append((test, cpat, "NC" in [f.upper() for f in flags]))
        elif line.startswith("RewriteRule "):
            args = _split_args(line[len("RewriteRule "):])
            flags = args[2].strip("[]").split(",") if len(args) > 2 else []
            rules.append(Rule(pending, args[0], args[1], flags))
            pending = []
    return rules, denied


class Site:
    def __init__(self, docroot: Path, htaccess: str, virtual_files: set[str] | None = None) -> None:
        self.docroot = docroot
        self.rules, self.denied = parse_htaccess(htaccess)
        self.virtual = {v.lstrip("/") for v in (virtual_files or set())}

    def is_file(self, uri: str) -> bool:
        rel = uri.lstrip("/")
        return rel in self.virtual or (self.docroot / rel).is_file()

    def is_dir(self, uri: str) -> bool:
        rel = uri.lstrip("/")
        return rel == "" or (self.docroot / rel).is_dir()

    def _cond(self, test: str, cpat: str, nc: bool, ctx: dict) -> bool:
        def sub(m: re.Match) -> str:
            name = m.group(1)
            if name == "HTTPS":
                return "on" if ctx["https"] else "off"
            if name == "HTTP_HOST":
                return ctx["host"]
            if name == "REQUEST_URI":
                return ctx["uri"]
            if name == "THE_REQUEST":
                return "GET " + ctx["original"] + " HTTP/1.1"
            if name == "REQUEST_FILENAME":
                return str(self.docroot / ctx["uri"].lstrip("/"))
            if name.startswith("HTTP:"):
                return ctx["headers"].get(name[5:].lower(), "")
            if name.startswith("ENV:"):
                return ctx["env"].get(name[4:], "")
            return ""
        value = re.sub(r"%\{([^}]+)\}", sub, test)
        neg = cpat.startswith("!")
        pat = cpat[1:] if neg else cpat
        if pat in ("-f", "-d"):
            uri = ctx["uri"]
            res = self.is_file(uri) if pat == "-f" else self.is_dir(uri)
        elif pat.startswith("="):
            res = (value.lower() == pat[1:].lower()) if nc else (value == pat[1:])
        else:
            res = re.search(pat, value, re.I if nc else 0) is not None
        return (not res) if neg else res

    def resolve(self, url: str, *, https: bool = True, host: str = "rideshareb.youseesolutions.com", headers: dict | None = None,
                env: dict | None = None) -> tuple[str, str]:
        """Return (outcome, detail). Outcomes: 301, 403, 404, file, php, dir-denied."""
        ctx = {"https": https, "host": host, "headers": {k.lower(): v for k, v in (headers or {}).items()}, "env": dict(env or {}), "uri": url.split("?", 1)[0], "original": url}
        for _ in range(10):
            start = ctx["uri"]
            changed = False
            for rule in self.rules:
                rel = ctx["uri"].lstrip("/")
                if not re.search(rule.pattern, rel):
                    continue
                if not all(self._cond(t, c, nc, ctx) for t, c, nc in rule.conds):
                    continue
                flags = {f.split("=")[0].upper(): f for f in rule.flags}
                if "F" in flags:
                    return "403", rule.pattern
                if "R" in flags:
                    target = re.sub(r"%\{([^}]+)\}", lambda m: {"HTTP_HOST": ctx["host"], "REQUEST_URI": ctx["uri"]}.get(m.group(1), ""), rule.subst)
                    return "301", target
                if rule.subst == "-":
                    for f in rule.flags:
                        if f.upper().startswith("E="):
                            k, _, v = f[2:].partition(":")
                            ctx["env"][k] = v
                    if "L" in flags:
                        break
                    continue
                ctx["uri"] = "/" + rule.subst.lstrip("/")
                changed = True
                if "L" in flags:
                    break
            if not changed or ctx["uri"] == start:
                break
        uri = ctx["uri"]
        base = uri.rsplit("/", 1)[-1]
        if any(p.search(base) for p in self.denied):
            return "403", "FilesMatch " + base
        if self.is_file(uri):
            return ("php" if uri.endswith(".php") else "file"), uri
        if self.is_dir(uri):
            return ("file", uri.rstrip("/") + "/index.html") if self.is_file(uri.rstrip("/") + "/index.html") else ("dir-denied", uri)
        return "404", uri


def check_htaccess(root: Path, report: Report) -> None:
    ht_path = root / ".htaccess"
    if not ht_path.is_file():
        report.fail(".htaccess missing")
        return
    text = ht_path.read_text()
    required = [
        ("Options -Indexes", "directory listing off"),
        ('Header always set Content-Security-Policy "%s"' % EXPECTED_CSP, "CSP exactly as specified"),
        ('Header always set X-Content-Type-Options "nosniff"', "nosniff"),
        ('Header always set X-Frame-Options "SAMEORIGIN"', "X-Frame-Options"),
        ('Header always set Referrer-Policy "no-referrer"', "Referrer-Policy"),
        ('Header always set Permissions-Policy "geolocation=(self), camera=(self), microphone=()"', "Permissions-Policy"),
        ("Strict-Transport-Security", "HSTS on HTTPS"),
        ("RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]", "HTTPS redirect"),
        ("RewriteRule ^api/lib/ - [F,L]", "lib/ denied"),
        ("RewriteRule ^api/tests/ - [F,L]", "tests/ denied"),
        ("RewriteRule ^api/(?!index\\.php$).+\\.php$ - [F,L]", "every API php file except index.php denied"),
        ("RewriteRule ^api(/|$) api/index.php [L,QSA]", "/api goes to the front controller"),
        ("RewriteRule ^ index.html [L]", "SPA fallback"),
        ('Header set Cache-Control "no-cache"', "html shell not cached"),
    ]
    for needle, label in required:
        report.check(needle in text, ".htaccess: " + label)
    csp_count = text.count("Content-Security-Policy")
    report.check(csp_count == 1, ".htaccess: exactly one CSP header")
    if re.search(r"unsafe-eval|script-src[^;]*unsafe-inline|\*\s*;", text):
        report.fail(".htaccess: CSP allows unsafe-eval, inline scripts or a wildcard")
    assets = root / "assets" / ".htaccess"
    if assets.is_file() and "immutable" in assets.read_text():
        report.ok("assets/.htaccess: hashed assets are immutable")
    else:
        report.fail("assets/.htaccess missing or not immutable")
    lib = root / "api" / "lib" / ".htaccess"
    if lib.is_file() and "Require all denied" in lib.read_text():
        report.ok("api/lib/.htaccess: Require all denied")
    else:
        report.fail("api/lib/.htaccess missing or not deny-all")

    some_asset = next((r for r in files_under(root / "assets") if r.endswith(".js")), "x.js")
    virtual = {"/rideshareb.sqlite", "/api/rideshareb.sqlite", "/api/lib/data.sqlite", "/.env", "/api/.env", "/api/config.php", "/rb-data/secret.key",
               "/api/app.log", "/.well-known/assetlinks.json"}
    site = Site(root, text, virtual)
    cases = [
        # (label, url, kwargs, accepted outcomes)
        ("http://host/ redirects to https", "/", {"https": False}, {"301"}),
        ("https /", "/", {}, {"file"}),
        ("https /index.html", "/index.html", {}, {"file"}),
        ("proxy-terminated https is not redirected", "/", {"https": False, "headers": {"X-Forwarded-Proto": "https"}}, {"file"}),
        ("localhost over http is not redirected", "/", {"https": False, "host": "localhost:3000"}, {"file"}),
        ("http health probe is not redirected", "/api/health", {"https": False}, {"php"}),
        ("http health probe with a query string is not redirected", "/api/health?x=1", {"https": False}, {"php"}),
        ("http /api/rides is redirected", "/api/rides", {"https": False}, {"301"}),
        ("RB_ALLOW_HTTP skips the redirect", "/", {"https": False, "env": {"RB_ALLOW_HTTP": "1"}}, {"file"}),
        ("/api/health reaches the front controller", "/api/health", {}, {"php"}),
        ("/api/rides/12 reaches the front controller", "/api/rides/12", {}, {"php"}),
        ("/api/index.php reaches the front controller", "/api/index.php", {}, {"php"}),
        ("/api/lib/auth.php is denied", "/api/lib/auth.php", {}, {"403"}),
        ("/api/lib/.htaccess is denied", "/api/lib/.htaccess", {}, {"403"}),
        ("/api/lib/ listing is denied", "/api/lib/", {}, {"403"}),
        ("/api/config.php is denied", "/api/config.php", {}, {"403"}),
        ("/api/config.sample.php is denied", "/api/config.sample.php", {}, {"403"}),
        ("/api/tests/x.php is denied", "/api/tests/x.php", {}, {"403"}),
        ("/api/rideshareb.sqlite (if present) is denied", "/api/rideshareb.sqlite", {}, {"403"}),
        ("/api/lib/data.sqlite is denied", "/api/lib/data.sqlite", {}, {"403"}),
        ("/rideshareb.sqlite (if present) is denied", "/rideshareb.sqlite", {}, {"403"}),
        ("/rb-data/secret.key is not served", "/rb-data/secret.key", {}, {"403", "404"}),
        ("/.env is denied", "/.env", {}, {"403"}),
        ("/api/.env is denied", "/api/.env", {}, {"403"}),
        ("/.htaccess is denied", "/.htaccess", {}, {"403"}),
        ("/MANIFEST.json is denied", "/MANIFEST.json", {}, {"403"}),
        ("/api/app.log is denied", "/api/app.log", {}, {"403"}),
        ("/.well-known/assetlinks.json stays reachable", "/.well-known/assetlinks.json", {}, {"file"}),
        ("a path without extension gets the SPA shell", "/some/page", {}, {"file"}),
        ("a tracking path gets the SPA shell", "/track/0123456789abcdef", {}, {"file"}),
        ("an existing asset is served", "/assets/" + some_asset, {}, {"file"}),
        ("a missing asset is a real 404", "/assets/missing-file.js", {}, {"404"}),
        ("/assets/ listing is denied", "/assets/", {}, {"file"} if (root / "assets" / "index.html").is_file() else {"dir-denied"}),
        ("/icons/ listing is denied", "/icons/", {}, {"dir-denied"}),
    ]
    for label, url, kw, want in cases:
        out, detail = site.resolve(url, **kw)
        report.check(out in want, "htaccess simulation: %s -> %s (%s)" % (label, out, detail))


def check_structure(root: Path, rels: list[str], report: Report) -> None:
    missing = [r for r in REQUIRED_FILES if r not in rels]
    report.check(not missing, "structure: required files present", "structure: missing " + ", ".join(missing))
    bad = []
    for rel in rels:
        for pat, why in FORBIDDEN_PATHS:
            if re.search(pat, rel):
                bad.append("%s (%s)" % (rel, why))
                break
    if bad:
        report.fail("structure: must not ship: " + "; ".join(bad[:12]))
    else:
        report.ok("structure: no config.php, tests, databases, keys, source maps, scripts or dotfiles in the bundle")
    # the API tree must be complete: every tracked file under server/api except the real config and tests is in the bundle
    tracked = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z", "server/api"], capture_output=True).stdout.decode().split("\0")
    expect = {"api/" + t[len("server/api/"):] for t in tracked if t.startswith("server/api/")}
    expect = {e for e in expect if e != "api/config.php" and not e.startswith("api/tests/")}
    if expect:
        gone = sorted(expect - set(rels))
        report.check(not gone, "structure: every tracked server/api file is in the bundle", "structure: tracked API files missing from the bundle: %s" % gone[:8])
    php = shutil.which("php")
    if php:
        bad = []
        for r in rels:
            if r.endswith(".php"):
                p = subprocess.run([php, "-l", str(root / r)], capture_output=True, text=True)
                if p.returncode != 0:
                    bad.append(r)
        report.check(not bad, "structure: php -l clean on %d PHP files" % sum(1 for r in rels if r.endswith(".php")), "structure: PHP syntax errors in %s" % bad)
    php_ok = all(r.startswith("api/") for r in rels if r.endswith(".php"))
    report.check(php_ok, "structure: PHP files only under api/")
    lib_htaccess = (root / "api/lib/.htaccess").exists()
    report.check(lib_htaccess, "structure: api/lib/.htaccess present")


def check_manifest(root: Path, rels: list[str], report: Report) -> None:
    mp = root / "MANIFEST.json"
    if not mp.is_file():
        report.fail("MANIFEST.json missing")
        return
    m = json.loads(mp.read_text())
    listed = m.get("files", {})
    actual = {r for r in rels if r != "MANIFEST.json"}
    if set(listed) != actual:
        report.fail("MANIFEST.json file list differs from the tree: missing %s extra %s" % (sorted(actual - set(listed))[:5], sorted(set(listed) - actual)[:5]))
        return
    bad = [r for r in actual if hashlib.sha256((root / r).read_bytes()).hexdigest() != listed[r]["sha256"]]
    report.check(not bad, "MANIFEST.json sha256 matches every file (%d files)" % len(actual), "MANIFEST.json hash mismatch: %s" % bad[:5])


def check_zip(root: Path, zip_path: Path, report: Report) -> None:
    if not zip_path.is_file():
        report.fail("zip missing: %s" % zip_path)
        return
    with zipfile.ZipFile(zip_path) as z:
        if z.testzip() is not None:
            report.fail("zip is corrupt")
            return
        names = [n for n in z.namelist() if not n.endswith("/")]
        tree = files_under(root)
        if sorted(names) != sorted(tree):
            report.fail("zip entries differ from the bundle tree: only in zip %s, only in tree %s" % (sorted(set(names) - set(tree))[:5], sorted(set(tree) - set(names))[:5]))
            return
        bad = [n for n in names if z.read(n) != (root / n).read_bytes()]
        report.check(not bad, "zip: every entry equals the bundle file (%d entries)" % len(names), "zip content differs: %s" % bad[:5])
        if any(n.startswith("/") or ".." in n.split("/") for n in names):
            report.fail("zip: unsafe entry names")


def check_bundle(root: Path, zip_path: Path | None, report: Report) -> None:
    if not root.is_dir():
        report.fail("bundle directory missing: %s (run tools/build_hostinger.py)" % root)
        return
    rels = files_under(root)
    check_structure(root, rels, report)
    check_manifest(root, rels, report)
    text_rels = [r for r in rels if r != "MANIFEST.json"]
    terms_notice(report)
    n = scan(root, text_rels, WORD_PATTERNS, report, "words")
    if n == 0:
        report.ok("words: no listed word and no old brand name in %d bundle files" % len(text_rels))
    n = scan(root, text_rels, SECRET_PATTERNS, report, "secrets")
    if n == 0:
        report.ok("secrets: no key block, payment key, token or fixed password in %d bundle files" % len(text_rels))
    check_htaccess(root, report)
    if zip_path is not None:
        check_zip(root, zip_path, report)


def terms_notice(report: Report) -> None:
    """Say which word list ran. A missing private list is loud, and an error on a release machine (RB_REQUIRE_WORDLIST=1)."""
    if TERMS_SOURCE is not None:
        report.ok("words: " + wordlist.describe_source(TERMS_SOURCE))
    elif REQUIRE_TERMS:
        report.fail("words: " + wordlist.describe_source(None))
    else:
        print("WARN  words: " + wordlist.describe_source(None))


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True)


def scan_diff_text(lines: list[bytes], where: str, report: Report, seen: set, budget: list[int]) -> None:
    """Scan unified-diff output. Only added lines and commit messages are checked; hits name the commit and file, never the text."""
    commit = ""
    path = ""
    for raw in lines:
        if raw.startswith(b"commit:"):
            commit = raw[7:].strip().decode()[:10]
            path = "(commit message)"
            continue
        if raw.startswith(b"+++ "):
            path = raw[4:].strip().decode("utf-8", "replace")
            path = path[2:] if path.startswith("b/") else path
            continue
        if raw.startswith(b"--- ") or raw.startswith(b"@@") or raw.startswith(b"diff "):
            continue
        body = raw[1:] if raw.startswith(b"+") else (raw if path == "(commit message)" else None)
        if body is None:
            continue
        for label, pat in WORD_PATTERNS:
            if pat.search(body):
                key = (commit, path, label)
                if key in seen:
                    continue
                seen.add(key)
                if budget[0] > 0:
                    budget[0] -= 1
                    report.fail("%s: %s in %s %s" % (where, label, commit or "staged change", path))


def check_history(revs: list[str], report: Report) -> None:
    """Scan every added line and commit message reachable from REVS (default: all refs). Used before any push and before making the repository public."""
    args = ["log", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--format=commit:%H%n%B"]
    args += revs if revs else ["--all"]
    proc = _git(*args)
    if proc.returncode != 0:
        report.fail("history: git log failed: %s" % proc.stderr.decode("utf-8", "replace")[:200])
        return
    seen: set = set()
    budget = [200]
    scan_diff_text(proc.stdout.split(b"\n"), "history", report, seen, budget)
    n = len(seen)
    if n == 0:
        report.ok("history: no listed word or old brand name in any added line or commit message")
    else:
        print("      %d (commit, file, term) combinations hit; rewrite the history before it is pushed or published" % n)


def check_staged(report: Report) -> None:
    proc = _git("diff", "--cached", "-U0", "--no-color", "--no-ext-diff", "--no-textconv")
    if proc.returncode != 0:
        report.fail("staged: git diff failed")
        return
    seen: set = set()
    scan_diff_text(proc.stdout.split(b"\n"), "staged", report, seen, [50])
    if not seen:
        report.ok("staged: no listed word or old brand name in the staged changes")


def check_repo(report: Report) -> None:
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], capture_output=True, check=True).stdout.decode()
    rels = [r for r in out.split("\0") if r and r not in SKIP_REPO_FILES and Path(r).name not in SKIP_REPO_NAMES
            and Path(r).suffix.lower() not in BINARY_EXT and (ROOT / r).is_file()]
    terms_notice(report)
    n = scan(ROOT, rels, WORD_PATTERNS, report, "repo words")
    if n == 0:
        report.ok("repo words: %d tracked files are free of the listed words and the old brand names" % len(rels))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dir", nargs="?", default=str(ROOT / "dist-hostinger"))
    ap.add_argument("--zip", help="also verify this zip against the bundle directory")
    ap.add_argument("--repo", action="store_true", help="scan git-tracked files instead of a bundle")
    ap.add_argument("--history", nargs="*", metavar="REV", help="scan the added lines and commit messages of the git history (default: --all)")
    ap.add_argument("--staged", action="store_true", help="scan the staged changes (pre-commit)")
    ap.add_argument("--require-terms", action="store_true", help="fail when no private word list file is found")
    args = ap.parse_args()
    global REQUIRE_TERMS
    REQUIRE_TERMS = REQUIRE_TERMS or args.require_terms
    report = Report()
    if args.history is not None:
        terms_notice(report)
        check_history(args.history, report)
    elif args.staged:
        terms_notice(report)
        check_staged(report)
    elif args.repo:
        check_repo(report)
    else:
        check_bundle(Path(args.dir).resolve(), Path(args.zip).resolve() if args.zip else None, report)
    print("\n%d checks passed, %d failed" % (len(report.passed), len(report.failures)))
    return 1 if report.failures else 0


if __name__ == "__main__":
    sys.exit(main())
