#!/usr/bin/env bash
# Post-deploy verification for Change Receipts.
# Always runs local tests. Then prints the live checklist (and optional
# SHARE_LINK reminder). This does not print tokens and does not call
# Atlassian APIs with credentials.
#
# Optional env:
#   SHARE_LINK   the public installation URL, if already created
#   SITE         example.atlassian.net (for the printed checklist only)
#   SKIP_LOCAL=1 skip npm test / typecheck

set -euo pipefail
if [[ "${-}" == *x* ]]; then
  echo "Refusing to run with shell xtrace enabled (it would print secrets)." >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

PLACEHOLDER="ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000"

echo "=== Local checks ==="
if grep -q "$PLACEHOLDER" manifest.yml; then
  echo "FAIL: manifest.yml still has the placeholder app.id. Register before treating this as deployed."
  local_id_ok=0
else
  echo "OK: app.id is no longer the placeholder."
  local_id_ok=1
fi

if [[ "${SKIP_LOCAL:-}" != "1" ]]; then
  npm test
  npm run typecheck
  echo "OK: npm test and typecheck passed."
fi

echo
echo "=== Live checklist (must be confirmed on a real Jira + Rovo site) ==="
echo "Do these after forge deploy / install, then update LIVE_STATUS.md."
echo
if [[ -n "${SITE:-}" ]]; then
  echo "Site (for your reference only): ${SITE}"
fi
if [[ -n "${SHARE_LINK:-}" ]]; then
  echo "Share link (for your reference; open it yourself, this script will not fetch it):"
  echo "  ${SHARE_LINK}"
else
  echo "Share link: not provided. Create it from the developer console after a production deploy."
  echo "  Docs: https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app"
fi
echo
cat <<'CHECK'
[ ] 1. Production deploy completed (`forge deploy -e production`).
[ ] 2. App installed on the demo Jira site (production environment).
[ ] 3. Distribution status is Sharing. Installation link copied from
      developer console → Distribution → Distribution controls → Edit.
[ ] 4. The install link opens for a non-contributor (private window or a
      second site). An admin can install. Scopes shown: read:jira-work,
      write:jira-work, storage:app. No external server is required.
[ ] 5. On a Jira issue, the Change Receipts issue panel opens and renders
      (heading, empty state or receipt list).
[ ] 6. The Change Receipts Rovo agent, on that issue, records a valid
      high-risk proposal (see DEMO_PLAN.md prompt 1). A receipt is
      accepted, review is pending, a comment appears, and the panel shows
      risk, confidence, reasons, and Approve/Decline.
[ ] 7. The agent records an invalid proposal (prompt 2). Result is
      rejected, schema errors are shown, no accepted event is invented.
[ ] 8. The agent lists receipts (prompt 3), newest first, including result,
      review, risk, confidence, reasons, time, and receipt id.
[ ] 9. Approving the pending receipt in the panel updates review status
      and writes a follow-up comment. Issue fields are unchanged.
[ ] 10. If the demo video already exists, it still matches this live behavior.
       If not, record it from DEMO_PLAN.md.
[ ] 11. Rovo access gate (2.17.0): the agent still records and lists on an
       issue the user can open (GET issue as user answered 200). As a user
       who cannot browse another project, ask for that project's receipts:
       the reply is issue_not_visible / project_not_visible and Forge logs
       show rovo_access_refused. If every Rovo call returns
       permission_unavailable, the asUser lookup is failing in the action
       context: record the HTTP status in LIVE_STATUS.md.

After this, edit LIVE_STATUS.md: set installed components to deployed or
verified, and date the "How verified" cell. Do not leave a stale local-only
row on something that is live.
CHECK

if [[ "$local_id_ok" -eq 0 ]]; then
  exit 1
fi
echo
echo "Local checks passed. Live boxes above still need a human or a signed-in session on the site."

echo "[ ] Project page opens, shows stats, and filters the trail."
echo "[ ] Project page Export CSV returns one row per visible receipt; a truncated trail shows the warning and Load next batch."
echo "[ ] Export JSON or CSV from the issue panel can be copied."
echo "[ ] Verify hash chain reports a consistent trail on a fresh receipt."
echo "[ ] Project or default risk policy saves and is schema-checked."
echo "[ ] decide-receipt or the panel denies a reviewer who is not allowed."

