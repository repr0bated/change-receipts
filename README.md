# Change Receipts

A personal Atlassian Forge app by Jeremy Hobson (repr0bated). Licensed Apache-2.0.

Current version: 2.53.0, deployed to the Forge development and production environments (app id `ari:cloud:ecosystem::app/b25e23df-a648-49ca-bea3-8b21c2d1a4fc`) and installed on the free developer site one-atlas-g0d0a.atlassian.net. It has not been submitted yet; `LIVE_STATUS.md` records what has and has not been verified live.

Source: [github.com/repr0bated/change-receipts](https://github.com/repr0bated/change-receipts). Privacy policy: [PRIVACY.md](https://github.com/repr0bated/change-receipts/blob/main/PRIVACY.md).

Install on Jira (Sharing link): [Forge install link](https://developer.atlassian.com/console/install/b25e23df-a648-49ca-bea3-8b21c2d1a4fc?signature=AYABeHzvEY%2Bt3IgvUTfbO2EWBZ0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIfiFPibVluJOtin4pPJpnD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKqKeyXw4LdoRRtiNFAANxJZUoS6h3QEnI2Oj0SPd7H1j1yu7zVbp27QyNhwEFBTRe3GU5s2oqYgeoOvasUDavDcVM%3D&product=jira)

Live check on one-atlas-g0d0a.atlassian.net, issue MOBL-57, 21 Dec 2026 (2.50.0): verified the Rovo agent recording a valid proposal and rejecting an invalid one with fix hints, the Jira audit comments, the issue panel rendering, panel approval with the reviewer avatar/name and decision note, and Verify hash chain ("Hash chain verified. No tampering detected."). The same check found a bug on the production project page: most labels showed raw i18n keys (for example ui.project.headingFor). Fixed in 2.51.0 (src/frontend/i18n-core.js); the project page labels still need a re-check on the site after the 2.51.0 deploy.

This app schema-validates a proposed change against a Jira issue, rejects invalid proposals, and writes an audit receipt (the input, the schema version, the result, and a timestamp) as a Jira issue comment and in Forge storage. Receipts at or above the approval threshold (high and critical by default) stay pending until an allowed reviewer approves or declines them. A Rovo agent (`rovo:agent`, Change Receipts) can record, list, filter, export, verify, and decide receipts, and the same six actions are exposed as tools through a `rovo:mcp` module (Change Receipts MCP). The app never changes issue fields, transitions, assignees, or labels, and it has no backend of its own.

## What it does

1. The Rovo action `record-change` builds a change proposal from its inputs, validates it against `schemas/change-proposal.schema.json`, and creates an accepted or rejected receipt. Light input shaping (lower-case keys, pasted issue links, percent confidence, semicolon-separated reasons) never makes an invalid proposal valid. Since 2.33.0 a rejected receipt also returns `fixHints`, plain-language "how to fix" hints built from its stored schema errors (`src/core/fix-hints.ts`), shown as "How to fix" in the action message and the issue panel; hints are derived on read and never stored.
2. Accepted proposals also produce a typed event record (`riskLevel`, `confidence`, `reasons`). Receipts at or above the project's approval threshold are marked pending review; the rest are `not_required`.
3. The receipt is stored in Forge KVS and posted as a Jira comment (ADF). An identical proposal returns the existing receipt instead of writing a duplicate, unless the earlier one was declined. Each stored receipt is sealed into a SHA-256 hash chain.
4. `list-receipts` reads an issue's trail, newest first, with filters for risk, result, review status, reviewer (`decidedBy`), text, and a `fromDate`/`toDate` range.
5. `decide-receipt` approves or declines a pending receipt after the permission check (account allow-list and, optionally, `ADMINISTER_PROJECTS`). The reviewer is the signed-in caller from the Forge invocation context, never an account id the agent passes in. The issue panel offers the same Approve and Decline buttons.
6. `verify-receipts` checks the hash chain for one issue, or for every issue in a project in capped, cursor-paged batches. It is read-only.
7. `export-receipts` returns JSON or CSV for an issue or a filtered subset; any other format is refused with `invalid_format`. CSV cells that a spreadsheet would run as a formula (leading `=`, `+`, `-`, `@`, tab, or carriage return) are prefixed with an apostrophe; JSON keeps the exact stored text.
8. `list-project-receipts` returns the project trail, stats, and a receipts-per-day trend, cursor-paged with `truncated`/`nextCursor`.
9. All six actions are tools on the `rovo:mcp` module, Change Receipts MCP. Before any action or tool runs, it checks as the calling user that they can see the issue or project in Jira.
10. UI Kit surfaces: the issue panel ("Ask the Change Receipts agent" buttons that open this app's Rovo agent in the Rovo chat sidebar with a pre-filled prompt for the issue, plus a per-receipt button on rejected and pending receipts, through the Forge bridge `rovo.open`; hidden when Rovo is off; trail, filters with last-used filters remembered, Approve/Decline, export, verify, record limit, storage use; reviewers are shown as people, with avatar and name through UI Kit `User`/`UserGroup`, rather than raw account ids, including who decided each receipt, when, and their note, and which allow-listed reviewers to ask when you cannot decide), the project page (stats, "Receipts per day" chart, project trail with who decided each receipt, export, Verify project chains, project risk policy with a dry-run preview), and the Configure page (default risk policy with the same preview).
11. Guard rails: per-issue write lock, a rate limit of 10 records per issue per 10 minutes, a cap of 50 receipts and 120,000 bytes per issue with honest rotation reporting, server-side authorization for decisions and policy saves, and honest storage failures: if Forge storage cannot be read or written, `record-change` and `decide-receipt` return `code: storage_unavailable` with nothing stored, no Jira comment posted, and no rate slot used; since 2.30.0 the read-only `list-receipts`, `list-project-receipts`, `export-receipts`, and `verify-receipts` (and the panels) return the same code on a failed read instead of throwing, and never write; since 2.34.0 the risk policy and saved-filter reads and saves (Configure page, project page, panel Clear) do the same, so a failed policy read keeps Save off with the reason and a failed Clear no longer says the saved filter was removed.

JSON Schemas in `schemas/` are the source of truth. TypeScript types in `src/generated/` are generated from those schemas. Do not edit the generated files by hand.

## Research notes (official docs)

Forge apps declare modules, permissions, and `app.runtime` in `manifest.yml`. This app uses `runtime.name: nodejs24.x`, which is the recommended runtime and is accepted by the Forge CLI 16 schema and current official docs. Node 22 remains supported but is not what I ship. See [Manifest](https://developer.atlassian.com/platform/forge/manifest-reference/) and [Node.js runtime](https://developer.atlassian.com/platform/forge/function-reference/nodejs-runtime/).

Rovo agents are `rovo:agent`. Rovo actions are declared under the official `action` module (documented as Rovo Action). Actions run a hosted function or a Forge Remote `endpoint`. Action inputs are only `string`, `integer`, `number`, or `boolean`. See [Rovo Agent](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/) and [Action](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/).

A `rovo:mcp` module can expose those actions as tools. Official docs require `app.rovo` metadata (`tag`, `description`, `keywords`) on apps that define `rovo:mcp` or `rovo:skill`, starting 5 January 2027. This manifest declares `app.rovo` (enabled in 2.9.0 after Forge CLI 16.0.0 lint started accepting it). See [Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/) and [Rovo metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo).

Forge Remote lets a function call a backend you host over HTTPS with `invokeRemote`. External HTTPS from a function also requires the domain in `permissions.external.fetch.backend`. This app does not use Forge Remote or egress: receipts stay in Forge KVS so a judge can install it without an external server. See [Forge Remote](https://developer.atlassian.com/platform/forge/remote/) and [Runtime egress permissions](https://developer.atlassian.com/platform/forge/runtime-egress-permissions/).

Forge Container services (Preview) can run a stateless HTTP container on Atlassian infrastructure. This app does not use them. See [Forge Container services](https://developer.atlassian.com/platform/forge/containers-reference/).

## Local commands

```bash
npm ci
npm run generate
npm test
npm run typecheck
```

### Verify an export offline

Copy or save **Export JSON** from the issue panel or project page (both the modal and the `export-receipts` JSON response show the exact command for that filename), then on any machine with this repo:

```bash
npm run verify:export -- change-receipts-ENG-42.json
npm run verify:export -- --json change-receipts-ENG.json   # machine-readable report
```

It recomputes every receipt's body hash and review seal from the file alone and rebuilds the trail from `prevHash` links, so order and project exports (several issues) do not matter. Exit code 0 means verified, 1 means a problem was found (edited body, forged or stripped review, fork, duplicate, not a receipt), 2 means the file could not be read or is CSV (CSV carries only the hash, not the hashed body). A filtered or rotated export is reported as a partial trail, not as tampering. The chain has no secret key: it detects edits to receipts that later receipts link to; it is not a signature. Code: `src/core/export-verify.ts`, `scripts/verify-export.ts`, tests in `test/export-verify.test.ts`.

`npm ci` installs exactly what `package-lock.json` records (`.npmrc` sets `legacy-peer-deps=true`, matching how the lock was written; `test/toolchain.test.ts` keeps them in sync). Local checks: `npm test`, `npm run typecheck`, and `npx forge lint`. `test/docs-drift.test.ts` fails if this README, `SUBMISSION.md`, or the status docs drift from `package.json`, `manifest.yml`, `schemas/`, or `LICENSE`. See `AGENTS.md`, `LIVE_STATUS.md`, `ROADMAP.md`, and `SUBMIT_CHECKLIST.md`.

## Setup for judges (after the share link exists)

There is no server, API key, or external integration to configure. Rovo must be available on the site for the agent steps.

1. Install the app from the Forge share/install link and approve the scopes (`read:jira-work`, `write:jira-work`, `storage:app`).
2. Open a Jira issue you can comment on and open the Change Receipts issue panel from the issue view.
3. Start the Change Receipts Rovo agent on that issue and record a proposed change (summary, risk, confidence, reasons). The exact demo prompts are in `DEMO_PLAN.md` and `SUBMISSION.md`.
4. Confirm the receipt comment on the issue and the same record in the panel, including risk, confidence, reasons, and review status.
5. For a pending receipt, use Approve or Decline in the panel (with the default policy any signed-in user may decide). You can also filter, export JSON or CSV, and verify the hash chain there.
6. Open the Change Receipts project page for stats, the "Receipts per day" chart, the project trail, and **Verify project chains** (the agent can do the same with `verify-receipts` and only a `projectKey`). Optionally set the project risk policy and try **Check without recording**. The default policy is on the app's Configure page (Jira admins).
7. Optionally, use the Change Receipts MCP tools: add them to a custom agent in Rovo Studio, or have a site admin turn the tools on in Atlassian Administration (Apps → Sites → your site → Connected apps → Change Receipts) and connect an MCP client to `https://mcp.atlassian.com/forge/b25e23df-a648-49ca-bea3-8b21c2d1a4fc`.

## Layout

- `AGENTS.md` — product and process spec; `.kiro/steering/` is a short pointer to it
- `LIVE_STATUS.md` — live vs local vs deprecated, verified against docs and the installed CLI
- `schemas/` — JSON Schemas
- `src/core/` — validation, receipts, review, policy, filter, export, integrity, and comment text (no Forge APIs; tested locally)
- `src/app.ts` / `src/actions.ts` / `src/resolver.ts` — Rovo actions and UI resolvers
- `src/frontend/` — UI Kit issue panel, project page, and configure page
- `scripts/deploy.sh`, `scripts/verify-live.sh` — deploy and post-deploy checks. See `LIVE_STATUS.md`.
- `ROADMAP.md` — prioritized next improvements
- `SUBMISSION.md`, `DEMO_PLAN.md`, `scripts/demo-fixtures.json`, `SUBMIT_CHECKLIST.md` — Codegeist text, demo prompts and narration, submit timeline
