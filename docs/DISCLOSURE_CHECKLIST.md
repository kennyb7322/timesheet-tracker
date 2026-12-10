# Disclosure checklist (INTERNAL)

**Internal document. Not part of any bundle, image or public page.** `tools/build_hostinger.py` never copies `docs/`, `.dockerignore` excludes it from the Docker image, no public document links to this file, and `python3 tools/check_bundle.py --repo` skips it by name because it is the one file that may refer to the disclosure rule. **If this repository is ever made public, move this file out first.**

This file is a process aid for the owner. It is not legal advice; counsel decides what is and is not a disclosure.

## 1. What this app is made of

RideshareB uses only conventional, widely known logistics concepts, in code, UI strings, manifests, documentation and bundles:

- PIN handover (a short code the sender gives the driver at pickup and the recipient gives the driver at delivery),
- confirmation of custody transfer (a timeline of who held the item and when),
- a proof-of-delivery photo,
- milestones (a progress bar),
- a tracking link for the recipient,
- an optional relay hand-off between two drivers at a meet point.

Nothing in the shipped files, and nothing in this file, describes any proprietary mechanism or invention. Keep it that way: describe behaviour in the vocabulary above, and describe nothing that is not a plain description of what the screen does.

## 2. The rule, and the words that are searched

The product brief's disclosure rule forbids three families of terms in **any shipped code, UI string, manifest, public document or bundle**. The brand rule forbids the earlier brand names. The terms are not written out anywhere in the repository (a plain search of the repository would otherwise find them): `tools/check_bundle.py` holds them ROT13-encoded and decodes them when it runs.

| Family | ROT13 form held in `tools/check_bundle.py` | Matching |
|--------|--------------------------------------------|----------|
| reserved term 1 | `cngrag` | case-insensitive substring |
| reserved term 2 | `tenpr erynl` | case-insensitive, space, hyphen or underscore between the words |
| reserved term 3 | `pynvz` | case-insensitive substring (deliberately broad: every hit is looked at) |
| old brand 1 | `hpf evqrf` | case-insensitive, optional separator, also catches the `$`-prefixed placeholder payment handle |
| old brand 2 | `hp fbyhgvbaf` | case-insensitive, word boundary at the start |

Decode a form on any machine with: `python3 -c 'import codecs,sys; print(codecs.decode(sys.argv[1], "rot13"))' cngrag`.

Also forbidden in the bundle: any payment handle placeholder, private key blocks, live or test payment keys, fixed demo passwords, `config.php`, databases, tests and source maps (`tools/check_bundle.py` checks all of these).

## 3. How the bundle was grep-checked

Automatic, on every build (`python3 tools/build_hostinger.py` runs it as step 5) and on demand:

```bash
python3 tools/check_bundle.py                                   # the whole dist-hostinger/ tree, plus: --zip rideshareb-hostinger.zip
python3 tools/check_bundle.py --repo                            # every file tracked by git (lock files and this file excepted)
tests/run_bundle.sh                                             # the same checks, then the contract tests and a browser run against the bundle
```

The scan reads **every file** in the bundle as raw bytes (HTML, JavaScript, CSS, JSON, PHP, `.htaccess`, images, the web manifest, the service worker), case-insensitively, for the three families and the two old brand names; and for secrets: PEM key blocks, `BEGIN` anywhere except as an SQL transaction keyword, live and test payment keys, webhook secrets, `password123`, cloud and VCS tokens, and the old placeholder payment handle. It prints file, line and surrounding text for every hit and the build fails on any hit.

Equivalent manual check, no tooling needed beyond a shell and Python (prints nothing when clean):

```bash
grep -rIiE "$(python3 -c 'import codecs; print(codecs.decode("cngrag|tenpr[ _-]*erynl|pynvz", "rot13"))')" dist-hostinger | cut -c1-160
```

What is **not** covered by the scan, and must be checked by a person:

- text drawn inside images (`docs/screenshots/`, icons, store screenshots),
- git history (the repository began as an unrelated earlier project in April 2026 and its history holds earlier prototype code; commit messages and pull request text are not scanned either),
- store listings, social posts, videos and slide decks that are written outside the repository,
- anything typed by operators into a live deployment (privacy text edits, terms of service).

## 4. Result of the last check

| Item | Result |
|------|--------|
| Date | 2026-12-10 |
| Bundle | `dist-hostinger/`, 51 files (50 plus `MANIFEST.json`), built from the working tree of the release commit; the zip holds the same 51 |
| `check_bundle.py` on the bundle | 61 checks, 0 failed: 0 hits for all five term forms; 0 secret hits |
| `check_bundle.py --repo` | 0 hits across all tracked files (excluding this file and lock files) |
| First run of the checker found | 3 hits for term 3, all inside the generated service worker and its runtime library, where a standard browser Service Worker API call (a method that lets a worker take control of open pages) has that spelling. Not a legal usage, but a bundle that needs explaining is a bundle that gets flagged, so the generated worker was replaced by a minimal hand-written one (`frontend/src/sw.js`) that does not use that API. Re-scan: 0 hits. |
| Also fixed in the same pass | clear-text copies of the terms in two test files (`tests/integration/config_matrix.py`, `tests/e2e/fe3_explore.cjs`) were replaced by ROT13-decoded values or removed |

If a future dependency upgrade brings a hit back, decide each hit on its merits, record it in this table, and prefer removing the cause over allow-listing it.

## 5. Before each release

1. `python3 tools/build_hostinger.py` (clean build; it fails if the checker fails).
2. `python3 tools/check_bundle.py --repo`.
3. Open `dist-hostinger/index.html`, `demo.html`, `privacy.html` and `manifest.webmanifest` in a browser or editor: product name RideshareB, tagline "Ride. Hire by the hour. Hand off deliveries.", maker line "by You See Solutions", and nothing else about who or what is behind it.
4. Look at the screenshots and any store graphics you will publish.
5. Read the app store descriptions, the website copy, release notes and any announcement text against section 1.
6. Update the visible-dates log below.

## 6. Give counsel every public-showing date

A public showing or disclosure can start clocks (and end rights) in some jurisdictions. **Give your counsel the date of every occasion on which the product, its screenshots, its demo or its description was shown outside the company**, and ask them which of those matter. Do this before further public showings, not after. In particular:

- the first date the live demo site was reachable by anyone on the internet,
- every public post, video, screenshot, slide deck or press mention,
- every investor, customer, partner or event demo, with or without a non-disclosure agreement (say which),
- TestFlight, closed-test or store listings (invitations count as showings),
- any public repository or package published from this code.

Keep this log current. Add a row at the time, with evidence (a link or a saved screenshot), not from memory.

| Date | Where / who saw it | What was shown | Public or under NDA | Evidence |
|------|--------------------|----------------|---------------------|----------|
| 2026-12-06 | Hosting plan for `rideshareb.youseesolutions.com` prepared and measured with a temporary probe page (see `docs/HOSTING_NOTES.md`) | a probe page only, no product | to be confirmed by the owner | `docs/HOSTING_NOTES.md` |
| _first public availability of the demo_ | | | | |
| | | | | |
