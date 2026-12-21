# Change Receipts — agent spec

This file is the product and process spec for work in this repository. Follow it. If a change would violate it, stop and write the conflict down instead of drifting. After code or docs change, update `LIVE_STATUS.md` so it still matches what actually runs.

Change Receipts is a personal Atlassian Forge app by Jeremy Hobson (repr0bated) for Codegeist 2026.

## What the app is

A Forge app for Jira that records a proposed change only after it passes a JSON Schema check, then leaves an auditable receipt on the issue. It does not change issue fields, transition issues, assign people, add or remove labels, or call a server we host. Pending approvals are visible in this app's panels, comments, and receipt trail — not by mutating the Jira issue.

A Rovo agent collects a summary, risk level, confidence, and reasons (and an issue key, or the issue in view). Those fields become a proposal, are checked against the schema, and become a receipt. Receipts at or above the project's approval threshold stay pending until a person who is allowed to decide approves or declines them (issue panel or the `decide-receipt` action). Invalid proposals are stored as rejected receipts with schema errors.

## Modules (manifest.yml)

The app must declare, and only these product surfaces:

- `app.runtime.name`: `nodejs24.x` (Forge CLI 16 schema and current official docs accept this; it is the recommended runtime).
- `jira:issuePanel` (`change-receipts-panel`): UI Kit (`render: native`) panel titled Change Receipts. Shows result, risk, confidence, reasons, timestamps, review status, integrity, filters, export, and Approve/Decline for pending receipts.
- `jira:projectPage` (`change-receipts-project`): UI Kit project tab titled Change Receipts. Shows project-level stats, a filterable trail, export, and chain verification. Does not change issue fields.
- `jira:adminPage` (`change-receipts-config`, `useAsConfig: true`): UI Kit Configure page for the default risk policy (schema-validated, stored in KVS). A project can override the default from the project page.
- `rovo:agent` (`change-receipts-agent`): prompt must forbid inventing receipts, require quoting validation errors, and tell the user that pending receipts need a decision from an allowed reviewer. It may call every action listed below. It must not claim a receipt was applied to the issue.
- `action` modules (descriptions at or under 255 characters; inputs only `string`, `integer`, `number`, or `boolean`):
  - `record-change` (`actionVerb: CREATE`)
  - `list-receipts` (`actionVerb: GET`) — supports optional filters: risk, result, review status, reviewer (`decidedBy`), text query, and a `fromDate`/`toDate` range (strictly validated; from after to is rejected)
  - `decide-receipt` (`actionVerb: UPDATE`) — approve or decline a pending receipt after permission checks
  - `verify-receipts` (`actionVerb: GET`) — verify the hash chain for an issue, or for every issue in a project when only `projectKey` is sent (capped, cursor-paged batch with `truncated`/`nextCursor`; read-only)
  - `export-receipts` (`actionVerb: GET`) — JSON or CSV export of an issue or filtered subset (blank `format` means JSON; any other value is refused with `code: invalid_format`, never silently exported as JSON)
  - `list-project-receipts` (`actionVerb: GET`) — project-level list, stats, and the same filters
- `rovo:mcp` (`change-receipts-mcp`): exposes every action above as tools.
- `function` handlers: `index.recordChange`, `index.listReceipts`, `index.decideReceipt`, `index.verifyReceipts`, `index.exportReceipts`, `index.listProjectReceipts`, `index.handler`.
- Permissions: `read:jira-work`, `write:jira-work`, `storage:app`. No egress, no Forge Remote, no Forge LLMs required. Do not add scopes unless a feature cannot work without them.
- `app.id` is `ari:cloud:ecosystem::app/b25e23df-a648-49ca-bea3-8b21c2d1a4fc` (registered 5 Dec 2026). Do not replace it with a placeholder or a different app.
- `app.rovo` (`tag: receipts`, description, keywords) is required by official docs for `rovo:mcp` starting 5 January 2027. It is enabled in `manifest.yml` since 2.9.0 (7 Dec 2026): Forge CLI 16.0.0 lint now accepts it (and warns without it), and the 2.9.0 development and production deploys validated it. Keep it.

## Schemas are the source of truth

- Source schemas live in `schemas/` (`change-proposal`, `guardian-event`, `receipt`, `risk-policy`, `receipt-filter`). `receipt-filter` defines the list/export filter (including `fromDate`/`toDate`) and the shape of a user's persisted last-used filters (`filters:<issue|project>:PROJECTKEY:<accountId>` in KVS).
- TypeScript types in `src/generated/` are generated (`npm run generate`). Do not edit generated files by hand.
- Runtime validation uses those schemas (Ajv). Light input coercion (trim, risk aliases, percent confidence, semicolon/JSON reasons, decision aliases) is allowed only to shape Rovo inputs. Coercion must never mark an invalid proposal or policy valid.
- After any schema change, regenerate types and keep `npm test` and `npm run typecheck` green.

## Receipt rules

An accepted receipt includes the input, schema version, result `accepted`, timestamp, and a typed event with `riskLevel`, `confidence`, and `reasons`. A rejected receipt includes the input, schema version, result `rejected`, timestamp, and schema errors, and has no event.

Receipts are stored in Forge KVS, namespaced by issue key (`receipts:ISSUE-KEY`), and posted as a Jira comment when the issue key is valid. Comments are built as ADF documents with sanitized Unicode text nodes (no markdown, no control characters). `list-receipts` and the panels read that trail, newest first, and may filter it.

Identical proposals return the existing receipt and do not write a new comment, unless the earlier accepted receipt was declined, in which case a new receipt may be recorded.

Each newly stored receipt is sealed with a SHA-256 hash chain (`integrity.prevHash`, `integrity.hash`) over the immutable body (everything except `integrity` and `review`). A later review updates `integrity.reviewHash` only. `verify-receipts` reports a broken, truncated, or unsealed (legacy) chain. Verification never rewrites storage.

Every read-modify-write of an issue's receipt trail (`record-change`, `decide-receipt`) runs under a per-issue write lock (`lock:receipts:ISSUE`, KVS `keyPolicy: FAIL_IF_EXISTS`, a logical lease in the value, explicit release, best-effort takeover of an expired lease). If another live writer keeps the lock past the short backoff, the call returns `code: issue_busy`, `retryable: true`, and stores nothing, comments nothing, and consumes no rate slot. Comments are posted after the lock is released.

Each issue's stored trail is capped at 50 receipts and a byte budget (`MAX_TRAIL_BYTES`, 120,000 UTF-8 bytes of JSON, under the Forge KVS value limit). Past either cap the oldest receipts rotate out from the front only (so verify reports `truncated`, never broken); the newest receipt and a receipt being decided are never dropped. `record-change` and `decide-receipt` report `rotatedOut`, `rotatedPending`, and a `rotationMessage`; Jira comments for rotated receipts stay on the issue. `list-receipts` reports `storage` usage.

Record attempts are rate-limited per issue (default: 10 writes per 10 minutes) and subject to payload size limits already in the proposal schema plus a hard cap in the action layer. Failures are logged with `console` in a structured way: event name, issue key, receipt id, and error message. Do not log tokens, request bodies, or account secrets.

## Approval flow and policy

- Default policy (when none is stored): `approvalFromRisk = high` (high and critical are pending; low and medium are `not_required`), no account allow-list, no extra Jira permission required.
- A project policy, if present, overrides the default. Both are validated against `schemas/risk-policy.schema.json` before they are stored (`policy:default`, `policy:project:PROJECTKEY`).
- Only a pending accepted receipt can be approved or declined. The decision is stored on the same receipt and a follow-up comment is written.
- `decide-receipt` and the panel must check the caller is allowed: an Atlassian account id must be present; if `allowedAccountIds` is non-empty the caller must be on that list; if `requirePermission` is `ADMINISTER_PROJECTS` the caller must have that Jira permission on the project (`/rest/api/3/mypermissions`, using existing scopes). Denied decisions are not stored. If Jira cannot answer the permission lookup (non-200, network error, or no answer for the permission), the decision is denied with code `permission_unavailable` and a message that says the check could not run, not that the caller lacks the permission.
- Saving a policy is authorized server-side (all UI modules share one resolver, so the UI alone is not a boundary): the caller's account id comes only from the Forge resolver context; the default policy needs Jira administrator (`ADMINISTER` via `/rest/api/3/mypermissions`); a project policy needs Jira administrator or `ADMINISTER_PROJECTS` on that project. Failed lookups deny with `permission_unavailable`. An invalid project key is refused, never treated as the default.
- Rovo actions and MCP tools read app storage, which Jira issue security does not cover, so before running each one checks as the caller (`api.asUser()`, existing `read:jira-work`) that they can see the named issue (`GET /rest/api/3/issue/{key}`) or project (`GET /rest/api/3/project/{key}`). 403/404 refuse with `issue_not_visible` / `project_not_visible` without saying whether the issue exists; any other failure refuses with `permission_unavailable`. Nothing is read, stored, or commented on refusal. UI resolvers are instead pinned to the issue or project in the Forge context.
- Rovo actions and MCP tools take the caller's account id only from the Forge invocation context (the handler's second argument, `context.principal.accountId`), never from action inputs or an `accountId` inside the payload. The UI resolvers take it from the resolver context the same way.
- The agent and the comments must not claim a pending receipt was applied to the issue. This app never applies field changes.

## License, voice, and prior art

- License: Apache-2.0. Copyright 2026 Jeremy Hobson. LICENSE must stay that way.
- No company, startup, or YC framing. This is personal work under Jeremy Hobson / repr0bated.
- Mention `3tched` at most once, only as prior art, and only in `SUBMISSION.md`. Do not mention it in the demo, the agent prompt, or other public copy.
- Submission text in `SUBMISSION.md` is first-person, in Jeremy's voice.

## Process rules (Codegeist 2026)

Deadline: Tuesday, 22 December 2026, 3:00 PM Eastern (12:00 PM Pacific). Target: share link verified by 12 December, demo video by 15 December, Devpost submitted by 18 December.

- Do not register, deploy, push, open PRs, or submit unless Jeremy has explicitly authorized that exact step. Development (and production, when checks are green) deploys are authorized for this improvement work; install links, GitHub, and Devpost are not.
- Never print secrets or tokens. Never work on VPS antix1.
- After every deploy, re-test with `scripts/verify-live.sh` and the live checklist, then update `LIVE_STATUS.md`. Do not mark a component `verified` on a live site until that check was actually run.
- `LIVE_STATUS.md` is the live-versus-deprecated record. If official docs and the installed Forge CLI disagree, record both and ship what the installed CLI will accept, with a follow-up date (as with `app.rovo`).
- Lock the public install link and the demo video days early. Re-record or re-verify if a later deploy changes behavior shown in the video.
- Local checks that must stay green: `npm test`, `npm run typecheck`, `npx forge lint`. Manifest must validate against the installed Forge CLI schema.
- `ROADMAP.md` lists the next improvements in priority order for later scheduled passes. Do not implement a roadmap item that would violate this spec (including changing issue fields or labels).

## Human-only steps

Jeremy (or a signed-in browser session he authorizes) must still: create or paste an Atlassian API token, pass any 2FA or bot check, set Distribution to Sharing and copy the install link in the developer console, confirm the public YouTube upload, and complete the final Devpost submit while signed in. Everything else in this repo is prepared to be run from here once those are available.
