"""Word lists for the content hygiene scans (Python 3.11, standard library only).

Two lists feed every scan in this repository (tools/check_bundle.py, tests/integration/config_matrix.py, tests/e2e):

  1. BRAND_PATTERNS   the old brand names. They are not secret. The patterns are written with character classes so that
                      this file does not match its own scan.
  2. the private list one phrase per line, read at run time from a file that is NOT part of this repository. Look-up order:
                        $RB_WORDLIST_FILE
                        <repo>/.wordlist.local          (git-ignored)
                        $XDG_CONFIG_HOME/rideshareb/wordlist.txt   (default ~/.config/rideshareb/wordlist.txt)
                      Format: one term per line, `#` starts a comment. Words are matched case-insensitively with optional
                      space, hyphen or underscore between them; a line starting with `re:` is a raw regular expression.

Nothing in the repository spells the private list, so a search of the repository (or of its history) finds nothing.
When no private list is found the scans still run the brand checks, say so loudly, and exit non-zero only when
RB_REQUIRE_WORDLIST=1 (or --require-terms) is set, which is the setting for a release machine.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Old brand names (the character classes keep these lines from matching themselves).
BRAND_PATTERNS: list[tuple[str, str]] = [
    ("old brand 1", r"\bU[C]S[\s_-]*R[i]des"),
    ("old brand 2", r"\bU[C][\s_-]+S[o]lutions"),
]
# The placeholder payment handle of the old brand (a `$` followed by the old brand name) is covered by "old brand 1".


def candidate_files() -> list[Path]:
    out: list[Path] = []
    env = os.environ.get("RB_WORDLIST_FILE", "").strip()
    if env:
        out.append(Path(env).expanduser())
    out.append(ROOT / ".wordlist.local")
    cfg = os.environ.get("XDG_CONFIG_HOME", "").strip() or str(Path.home() / ".config")
    out.append(Path(cfg) / "rideshareb" / "wordlist.txt")
    return out


def _line_to_regex(line: str) -> str:
    if line.startswith("re:"):
        return line[3:].strip()
    words = line.split()
    return r"[\s_-]*".join(re.escape(w) for w in words)


def load_private() -> tuple[list[tuple[str, str]], Path | None]:
    """Return ([(label, regex source)], the file used or None). Labels never contain the term."""
    for p in candidate_files():
        try:
            if not p.is_file():
                continue
            text = p.read_text(encoding="utf-8")
        except OSError:
            continue
        pats: list[tuple[str, str]] = []
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            pats.append(("listed word %d" % (len(pats) + 1), _line_to_regex(line)))
        if pats:
            return pats, p
    return [], None


def require_terms() -> bool:
    return os.environ.get("RB_REQUIRE_WORDLIST", "") == "1"


def load_patterns(as_bytes: bool = True) -> tuple[list[tuple[str, re.Pattern]], Path | None]:
    """Compiled (label, pattern) pairs: private terms first, then the old brand names."""
    private, src = load_private()
    pats = []
    for label, source in private + BRAND_PATTERNS:
        pats.append((label, re.compile(source.encode() if as_bytes else source, re.I)))
    return pats, src


def describe_source(src: Path | None) -> str:
    if src is None:
        return ("no private word list found (set RB_WORDLIST_FILE); only the old brand names were checked."
                " A release machine must have the file: set RB_REQUIRE_WORDLIST=1 to make its absence an error")
    return "private word list read from outside the repository (%d lines)" % len(load_private()[0])

