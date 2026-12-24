#!/usr/bin/env bash
# Starts the servers the Playwright suite runs against: a local Convex backend
# (anonymous local deployment, no Convex account or deploy key needed) and the
# Vite dev server. Playwright runs this as its webServer (playwright.config.ts).
#
# `convex dev` pushes the functions to the local backend first and only then
# starts Vite (--start), so Vite reads the VITE_CONVEX_URL that `convex dev`
# just wrote to .env.local, and the app is up only once the backend is ready.
# e2e/start-app.sh raises the local backend's daily scan limit before Vite.
set -euo pipefail

cd "$(dirname "$0")/.."

# Never run the suite against a cloud deployment: it would write test data
# there, and the receipt scan is only mocked on local backends.
deployment=""
if [ -f .env.local ]; then
  deployment=$(sed -n 's/^CONVEX_DEPLOYMENT=//p' .env.local | head -n 1)
fi
case "$deployment" in
  "" | anonymous:* | local:*) ;;
  *)
    echo "E2E tests run against a local Convex backend, but .env.local points at '$deployment'." >&2
    echo "Move .env.local aside (or remove its CONVEX_DEPLOYMENT line) and run the tests again." >&2
    exit 1
    ;;
esac

export CONVEX_AGENT_MODE=anonymous
exec npx convex dev --tail-logs disable --start "bash e2e/start-app.sh"
