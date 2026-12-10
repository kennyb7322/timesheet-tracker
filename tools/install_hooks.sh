#!/usr/bin/env bash
# Turn on the repository's git hooks (content hygiene scan before each commit and each push) for this clone.
set -e
cd "$(git rev-parse --show-toplevel)"
chmod +x tools/hooks/pre-commit tools/hooks/pre-push
git config core.hooksPath tools/hooks
echo "git hooks enabled: tools/hooks (pre-commit scans the staged changes, pre-push scans the history to be pushed)."
python3 tools/check_bundle.py --repo | grep -E "^(ok|WARN|FAIL)  words" || true
