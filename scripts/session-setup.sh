#!/usr/bin/env bash
# Claude Code SessionStart hook (.claude/settings.json): make sure node_modules matches
# package-lock.json, so `npm run test:e2e` works in any session, local worktree or cloud.
# Quiet when there is nothing to do. It never downloads a browser: cloud sessions use their
# preinstalled Chrome (CHROME_PATH); on your own machine run once:
#   npx playwright install chromium-headless-shell
set -euo pipefail
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/..}"
[ -f package-lock.json ] || exit 0

want=$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync("package-lock.json")).digest("hex"))')
stamp=node_modules/.session-setup-lock-sha
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then exit 0; fi

if npm ci --no-audit --no-fund --loglevel=error >/dev/null 2>npm-ci.err; then
  printf '%s' "$want" > "$stamp"
  rm -f npm-ci.err
  echo "session-setup: installed dev dependencies (npm ci)."
else
  echo "session-setup: npm ci failed; e2e tests won't run until it succeeds:" >&2
  cat npm-ci.err >&2
  rm -f npm-ci.err
fi
exit 0
