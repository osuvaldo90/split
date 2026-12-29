#!/usr/bin/env bash
# Started by e2e/start-servers.sh once the local Convex backend is ready.
# The local backend keeps its data between runs, so raise its daily scan limit
# (SCAN_DAILY_LIMIT) to let the suite run many times a day, turn the photo check
# off, then start Vite.
set -euo pipefail

cd "$(dirname "$0")/.."

# Only ever change a local backend: the env file passed to the Convex CLI holds
# just the local deployment's name, and replaces .env.local and the shell's
# CONVEX_* variables. With no local deployment in .env.local, this stops here.
local_deployment=$(mktemp)
trap 'rm -f "$local_deployment"' EXIT
if ! grep -E '^CONVEX_DEPLOYMENT=(anonymous|local):' .env.local >"$local_deployment"; then
  echo "E2E tests need a local Convex backend, but .env.local doesn't name one." >&2
  exit 1
fi
npx convex env set --env-file "$local_deployment" SCAN_DAILY_LIMIT 100000
# Left over if photo-check.spec.ts was stopped halfway
for key in TURNSTILE_SITE_KEY TURNSTILE_SECRET_KEY; do
  npx convex env remove --env-file "$local_deployment" "$key"
done
rm -f "$local_deployment"

exec npm run dev -- --strictPort
