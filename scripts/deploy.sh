#!/usr/bin/env bash
# Deploy Change Receipts to Forge development, then production, then install on SITE.
# Does not print tokens. Do not run with the placeholder app.id still in place
# unless you intend this script to call `forge register`.
#
# Required env:
#   FORGE_EMAIL
#   FORGE_API_TOKEN    (never pass this on the command line or in argv)
#   SITE               (example.atlassian.net, no https://)
#
# Optional:
#   SKIP_INSTALL=1     deploy only
#   APP_NAME           default: Change Receipts
#
# This script is local tooling. It is not executed from the workspace unless
# Jeremy has authorized register/deploy/install.

set -euo pipefail
# Never enable xtrace; it would leak FORGE_API_TOKEN.
if [[ "${-}" == *x* ]]; then
  echo "Refusing to run with shell xtrace enabled (it would print secrets)." >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

APP_NAME="${APP_NAME:-Change Receipts}"
PLACEHOLDER="ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000"

if [[ -z "${FORGE_EMAIL:-}" || -z "${FORGE_API_TOKEN:-}" ]]; then
  echo "Set FORGE_EMAIL and FORGE_API_TOKEN in the environment. Do not pass the token as a flag or in the process list." >&2
  exit 1
fi

if [[ -z "${SITE:-}" && "${SKIP_INSTALL:-}" != "1" ]]; then
  echo "Set SITE to the Jira Cloud hostname (example.atlassian.net), or set SKIP_INSTALL=1 to deploy only." >&2
  exit 1
fi

if [[ -n "${SITE:-}" && "$SITE" == *antix1* ]]; then
  echo "Refusing to use SITE=$SITE." >&2
  exit 1
fi

echo "Installing npm dependencies (if needed) and running local checks..."
npm ci
npm test
npm run typecheck

echo "Logging in to Forge (token is read from stdin; it is not echoed)..."
# --read-token reads the API token from stdin. The token is not written to the command line.
printf '%s\n' "$FORGE_API_TOKEN" | npx forge login --email "$FORGE_EMAIL" --read-token --non-interactive

if grep -q "$PLACEHOLDER" manifest.yml; then
  echo "app.id is still the placeholder. Registering the app named: $APP_NAME"
  # This Developer Space rejects --personal ("Personal apps are not allowed").
  # Pass FORGE_DEVELOPER_SPACE_ID if you already know the space; otherwise the
  # CLI may prompt and fail in non-interactive mode.
  register_args=(--non-interactive --accept-terms "$APP_NAME")
  if [[ -n "${FORGE_DEVELOPER_SPACE_ID:-}" ]]; then
    register_args=(--non-interactive --accept-terms --developer-space-id "$FORGE_DEVELOPER_SPACE_ID" "$APP_NAME")
  fi
  npx forge register "${register_args[@]}"
  if grep -q "$PLACEHOLDER" manifest.yml; then
    echo "Register did not replace the placeholder app.id. Stop and inspect manifest.yml." >&2
    exit 1
  fi
  echo "Registered. New app.id is in manifest.yml (not printed here)."
fi

echo "Deploying to development..."
npx forge deploy -e development --non-interactive

echo "Deploying to production (required before a Sharing install link can be created)..."
npx forge deploy -e production --non-interactive

if [[ "${SKIP_INSTALL:-}" != "1" ]]; then
  echo "Installing on Jira site (development environment)..."
  npx forge install -e development --site "$SITE" --product Jira --confirm-scopes --non-interactive
  echo "Installing on Jira site (production environment)..."
  npx forge install -e production --site "$SITE" --product Jira --confirm-scopes --non-interactive
fi

cat <<'NEXT'
Deploy finished. Next steps (human or signed-in console):

1. Re-test on the site: bash scripts/verify-live.sh
2. Update LIVE_STATUS.md (mark development/production as deployed, then verified).
3. Create the public install link (production deploy is required):
   - Open https://developer.atlassian.com/console and select this app.
   - Distribution → Distribution controls → Edit.
   - Set status to Sharing (not "Sharing within organization"; judges are outside the org).
   - Save, select Jira, copy the installation link.
   - Docs: https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app
4. Open the link in a private window or on a second site and confirm an admin can install.
5. Keep that same link for the Devpost submission.

Do not enable Marketplace licensing if you need this share link to keep working.
NEXT
