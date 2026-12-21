# Privacy Policy: Change Receipts

Change Receipts is a personal Atlassian Forge app by Jeremy Hobson. It schema-validates proposed changes on Jira issues, records typed audit receipts, and runs a risk-gated approval step.

_Last updated: December 21, 2026_

## Where the app runs

Change Receipts runs entirely on Atlassian Forge and is eligible for Runs on Atlassian. It makes no calls to outside servers: the manifest declares no external egress permissions and the app does not use Forge Remote. There is no backend of my own and no third-party service involved. The app shows no ads, uses no analytics or tracking, and sells no data.

## What data the app stores

All app data is stored only in Atlassian's Forge Key-Value Store (the `storage:app` scope), scoped to the Jira site where the app is installed:

- **Change receipts** (keys starting with `receipts:`), one trail per Jira issue. Each receipt holds the proposed change (summary and details sent to the app), the schema version, the validation result and any schema validation errors, the risk level, confidence and reasons, the review status, the reviewer's Atlassian account ID (`decidedBy`), the decision time, an optional decision note of up to 500 characters, timestamps, and the SHA-256 hash-chain values used to detect tampering.
- **Risk policies** (`policy:default` and `policy:project:<project>`): the approval threshold and reviewer rules set by an admin or project admin.
- **Saved filter preferences** (`filters:...`): per-user saved list filters, keyed by the user's Atlassian account ID, the surface, and the project.
- **Short-lived operational keys**: per-issue write locks (`lock:receipts:<issue>`) and rate-limit counters (`rate:record:<issue>`). They hold no personal content.

The app also writes each receipt as a **comment on the Jira issue** (`write:jira-work`), so the audit trail is visible in Jira. Those comments are Jira content and follow your site's Jira retention settings.

The app reads Jira issue and project data, and checks the caller's Jira permissions, only to do what a user asks. It never changes issue fields, transitions, assignees, or labels.

## Permissions (scopes)

| Scope | Why it is used |
| --- | --- |
| `read:jira-work` | Read the issue or project a receipt belongs to, and check as the calling user that they can see it. |
| `write:jira-work` | Post the receipt and decision audit comments on the Jira issue. |
| `storage:app` | Store receipts, policies, saved filters, locks, and rate-limit counters in Forge app storage. |

The app also writes structured operational logs to Forge's own function logs (event names, issue or project keys, receipt IDs). Tokens and raw payloads are never logged, and these logs stay within Atlassian.

## Retention and deletion

- Data stays in the Jira site's Forge app storage and in Jira issue comments for as long as the app is installed, unless a site admin removes it.
- Uninstalling the app removes its access to the site. Atlassian handles Forge app storage through the app lifecycle, and site admins can ask for stored app data to be deleted or cleared through Atlassian.
- Receipt comments on Jira issues can be deleted by people with permission to delete comments in Jira, or they go away when the issue is deleted.

## Children

Change Receipts is a workplace tool for Jira and is not directed at children.

## Changes

If how the app handles data changes, this page will be updated and the date above changed.

## Contact

Jeremy Hobson, jeremy@3tched.com
