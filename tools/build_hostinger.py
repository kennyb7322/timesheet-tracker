#!/usr/bin/env python3
"""Build the RideshareB deployment bundle for Hostinger shared hosting (Apache or LiteSpeed + PHP 8.x + SQLite).

    python3 tools/build_hostinger.py                 clean build: npm ci, vite build, assemble, check, zip
    python3 tools/build_hostinger.py --no-install    reuse frontend/node_modules (faster while iterating)
    python3 tools/build_hostinger.py --skip-frontend reuse frontend/dist as it is (no npm at all)
    python3 tools/build_hostinger.py --verify DIR    compare an uploaded tree with its MANIFEST.json (see docs/DEPLOY.md)

Outputs (git-ignored): dist-hostinger/ (the docroot content), rideshareb-hostinger.zip (the same files, flat, deterministic) and
dist-hostinger/MANIFEST.json (sha256 and size of every other file; the .htaccess denies web access to it).

dist-hostinger/ = the built SPA (frontend/dist)
                + server/api  (without config.php, tests, data or hidden files)
                + .htaccess            from server/htaccess.docroot  (HTTPS redirect, rewrites, deny rules, CSP and other headers)
                + assets/.htaccess     from server/htaccess.assets   (content-hashed assets are immutable)
                + .well-known/assetlinks.json  only when mobile/assetlinks.json exists (Android TWA, docs/MOBILE_PACKAGING.md)
Never included: api/config.php, rb-data/, databases, tests, source maps, docs, dev_router.php.

Python 3.11, standard library only. The only network access is `npm ci` / `npm install` talking to the npm registry.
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
import time
import zipfile
from pathlib import Path
from typing import NoReturn

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
SERVER_API = ROOT / "server" / "api"
DEFAULT_OUT = ROOT / "dist-hostinger"
DEFAULT_ZIP = ROOT / "rideshareb-hostinger.zip"
FALLBACK_EPOCH = 1767225600  # 2026-01-01T00:00:00Z, used for zip timestamps when git is unavailable

API_EXCLUDE_DIRS = {"tests", "test", "data", "rb-data", "__pycache__", ".git"}
API_EXCLUDE_NAMES = {".DS_Store", "Thumbs.db"}      # plus the real configuration file api/config.php (NOT lib/config.php, which is a module)
API_EXCLUDE_SUFFIXES = (".log", ".sqlite", ".sqlite3", ".db", ".sqlite-wal", ".sqlite-shm", ".bak", ".orig", ".rej", ".swp", ".key", ".pyc")
SPA_EXCLUDE_SUFFIXES = (".map", ".DS_Store")


def say(msg: str) -> None:
    print(msg, flush=True)


def die(msg: str, code: int = 1) -> NoReturn:
    print("error: " + msg, file=sys.stderr)
    sys.exit(code)


def run(cmd: list[str], cwd: Path, what: str) -> None:
    """Run a command quietly; print its output only when it fails."""
    say("  $ " + " ".join(cmd))
    p = subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if p.returncode != 0:
        tail = "\n".join(p.stdout.splitlines()[-25:])
        die("%s failed (exit %d)\n%s" % (what, p.returncode, tail))


def app_version() -> str:
    text = (SERVER_API / "lib" / "config.php").read_text()
    m = re.search(r"const\s+RB_VERSION\s*=\s*'([^']+)'", text)
    return m.group(1) if m else "0"


def git(*args: str) -> str:
    try:
        return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def source_epoch() -> int:
    env = os.environ.get("SOURCE_DATE_EPOCH", "")
    if env.isdigit():
        return int(env)
    ct = git("log", "-1", "--format=%ct")
    return int(ct) if ct.isdigit() else FALLBACK_EPOCH


# --------------------------------------------------------------------------------------------------------------------------
def build_frontend(install: bool) -> None:
    say("[1/5] frontend")
    if install:
        npm_flags = ["--no-audit", "--no-fund"]
        say("  $ npm ci (falls back to npm install --legacy-peer-deps)")
        p = subprocess.run(["npm", "ci", *npm_flags], cwd=FRONTEND, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if p.returncode != 0:
            say("  npm ci failed, retrying with npm install --legacy-peer-deps")
            run(["npm", "install", "--legacy-peer-deps", *npm_flags], FRONTEND, "npm install")
    elif not (FRONTEND / "node_modules").is_dir():
        die("frontend/node_modules is missing: run without --no-install")
    run(["npm", "run", "build"], FRONTEND, "vite build")
    if not (FRONTEND / "dist" / "index.html").is_file():
        die("frontend/dist/index.html was not produced")


def _ignore_api(directory: str, names: list[str]) -> set[str]:
    skip = set()
    for n in names:
        p = Path(directory, n)
        if p.is_dir() and n in API_EXCLUDE_DIRS:
            skip.add(n)
        elif p.is_file() and (n in API_EXCLUDE_NAMES or n.endswith(API_EXCLUDE_SUFFIXES)):
            skip.add(n)
        elif n == "config.php" and Path(directory).resolve() == SERVER_API.resolve():
            skip.add(n)
        elif n.startswith(".") and n != ".htaccess":
            skip.add(n)
    return skip


def _ignore_spa(directory: str, names: list[str]) -> set[str]:
    return {n for n in names if n.endswith(SPA_EXCLUDE_SUFFIXES) or (n.startswith(".") and n not in (".htaccess", ".well-known"))}


def assemble(out: Path) -> None:
    say("[2/5] assemble " + str(out.relative_to(ROOT) if out.is_relative_to(ROOT) else out))
    dist = FRONTEND / "dist"
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(dist, out, ignore=_ignore_spa)
    shutil.copytree(SERVER_API, out / "api", ignore=_ignore_api)
    for tmpl, dest in (("htaccess.docroot", ".htaccess"), ("htaccess.assets", "assets/.htaccess")):
        src = ROOT / "server" / tmpl
        if not src.is_file():
            die("missing template server/" + tmpl)
        (out / dest).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, out / dest)
    links = ROOT / "mobile" / "assetlinks.json"
    if links.is_file():
        json.loads(links.read_text())  # must at least be valid JSON
        (out / ".well-known").mkdir(exist_ok=True)
        shutil.copyfile(links, out / ".well-known" / "assetlinks.json")
        say("  included .well-known/assetlinks.json from mobile/assetlinks.json")
    for d, _dirs, _files in os.walk(out):  # predictable permissions whatever the umask was
        os.chmod(d, 0o755)
        for f in _files:
            os.chmod(os.path.join(d, f), 0o644)


def tree_files(root: Path) -> list[str]:
    rels = []
    for d, dirs, files in os.walk(root):
        dirs.sort()
        for f in sorted(files):
            rels.append(Path(d, f).relative_to(root).as_posix())
    return sorted(rels)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def write_manifest(out: Path) -> dict:
    say("[3/5] MANIFEST.json")
    files = {}
    for rel in tree_files(out):
        if rel == "MANIFEST.json":
            continue
        p = out / rel
        files[rel] = {"sha256": sha256(p), "bytes": p.stat().st_size}
    dirty = bool(git("status", "--porcelain", "--untracked-files=no"))
    manifest = {
        "name": "rideshareb-hostinger",
        "product": "RideshareB by You See Solutions",
        "version": app_version(),
        "source_commit": git("rev-parse", "--short", "HEAD") or "unknown",
        "source_dirty": dirty,
        "file_count": len(files),
        "total_bytes": sum(f["bytes"] for f in files.values()),
        "files": files,
    }
    (out / "MANIFEST.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    os.chmod(out / "MANIFEST.json", 0o644)
    say("  %d files, %.1f KB" % (len(files), manifest["total_bytes"] / 1024))
    return manifest


def make_zip(out: Path, zip_path: Path) -> None:
    say("[4/5] zip " + zip_path.name)
    epoch = max(source_epoch(), 315532800)  # the zip format cannot hold dates before 1980
    t = time.gmtime(epoch)[:6]
    rels = tree_files(out)
    rels.sort(key=lambda r: (r == ".htaccess", r.endswith(".htaccess"), r))  # root .htaccess last: its rules never point at files that are not there yet
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for rel in rels:
            info = zipfile.ZipInfo(rel, date_time=t)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (0o100644 & 0xFFFF) << 16
            z.writestr(info, (out / rel).read_bytes())
    say("  %.1f KB" % (zip_path.stat().st_size / 1024))


def run_checks(out: Path, zip_path: Path) -> None:
    say("[5/5] checks (tools/check_bundle.py)")
    p = subprocess.run([sys.executable, str(ROOT / "tools" / "check_bundle.py"), str(out), "--zip", str(zip_path)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = p.stdout.splitlines()
    for line in lines:
        if line.startswith("FAIL"):
            say("  " + line)
    say("  " + (lines[-1] if lines else "no output"))
    if p.returncode != 0:
        die("bundle checks failed (run: python3 tools/check_bundle.py %s)" % out)


def verify(directory: Path, manifest_path: Path | None) -> int:
    """Compare a directory (for example a download of the live docroot) with a MANIFEST.json."""
    mp = manifest_path or (directory / "MANIFEST.json")
    if not mp.is_file():
        die("no MANIFEST.json at %s (pass --manifest FILE)" % mp)
    manifest = json.loads(mp.read_text())
    listed = manifest["files"]
    missing, changed = [], []
    for rel, meta in listed.items():
        p = directory / rel
        if not p.is_file():
            missing.append(rel)
        elif sha256(p) != meta["sha256"]:
            changed.append(rel)
    present = {r for r in tree_files(directory)} if directory.is_dir() else set()
    extra = sorted(present - set(listed) - {"MANIFEST.json"})
    expected_extra = [e for e in extra if e == "api/config.php" or e.startswith("rb-data/")]
    unexpected = [e for e in extra if e not in expected_extra]
    say("manifest: %s v%s commit %s%s, %d files" % (manifest.get("name"), manifest.get("version"), manifest.get("source_commit"),
                                                  " (built from a dirty tree)" if manifest.get("source_dirty") else "", len(listed)))
    for label, items in (("missing", missing), ("changed", changed), ("unexpected extra", unexpected)):
        for rel in items[:50]:
            say("  %-16s %s" % (label, rel))
    if expected_extra:
        say("  expected extras: " + ", ".join(expected_extra))
    if missing or changed or unexpected:
        say("verify: FAILED (%d missing, %d changed, %d unexpected)" % (len(missing), len(changed), len(unexpected)))
        return 1
    say("verify: OK, every file matches the manifest")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="bundle directory (default dist-hostinger)")
    ap.add_argument("--zip", default=str(DEFAULT_ZIP), help="zip path (default rideshareb-hostinger.zip)")
    ap.add_argument("--no-install", action="store_true", help="skip npm ci; reuse frontend/node_modules")
    ap.add_argument("--skip-frontend", action="store_true", help="skip npm entirely; reuse frontend/dist")
    ap.add_argument("--skip-checks", action="store_true", help="do not run tools/check_bundle.py")
    ap.add_argument("--verify", metavar="DIR", help="verify DIR against its MANIFEST.json and exit")
    ap.add_argument("--manifest", metavar="FILE", help="with --verify: manifest to use instead of DIR/MANIFEST.json")
    args = ap.parse_args()

    if args.verify:
        return verify(Path(args.verify).resolve(), Path(args.manifest).resolve() if args.manifest else None)

    out, zip_path = Path(args.out).resolve(), Path(args.zip).resolve()
    if out in (ROOT, FRONTEND, SERVER_API, Path("/")) or ROOT.is_relative_to(out):
        die("refusing to use %s as the output directory" % out)
    for tool in ("node", "npm"):
        if not args.skip_frontend and shutil.which(tool) is None:
            die("%s is required to build the frontend" % tool)
    if args.skip_frontend:
        say("[1/5] frontend: reusing frontend/dist")
        if not (FRONTEND / "dist" / "index.html").is_file():
            die("frontend/dist/index.html is missing")
    else:
        build_frontend(install=not args.no_install)
    assemble(out)
    write_manifest(out)
    make_zip(out, zip_path)
    if args.skip_checks:
        say("[5/5] checks skipped")
    else:
        run_checks(out, zip_path)
    say("done: %s and %s" % (out, zip_path))
    return 0


if __name__ == "__main__":
    sys.exit(main())
