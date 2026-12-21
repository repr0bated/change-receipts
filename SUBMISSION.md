Title
Change Receipts

Tagline
Schema-check a proposed Jira change, leave an auditable receipt, and hold high-risk ones for approval.

Current version: 2.52.0 (Forge app id ari:cloud:ecosystem::app/b25e23df-a648-49ca-bea3-8b21c2d1a4fc). Personal work by Jeremy Hobson (GitHub: repr0bated). License: Apache-2.0.

One-paragraph description
Change Receipts is a Forge app for Jira that records a proposed change only after it passes a JSON Schema check. You give it an issue key, a summary, a risk level, a confidence score, and the reasons. If the proposal is valid, the app writes a receipt with the input, the schema version, an accepted result, and a timestamp, both as a Jira comment and in Forge storage, and it keeps a typed event with the risk, confidence, and reasons. Receipts at or above the project approval threshold stay pending until an allowed reviewer approves or declines them in the issue panel or through a Rovo action. If the proposal is invalid, the app rejects it and writes a rejected receipt that lists the schema errors. Every stored receipt is sealed into a SHA-256 hash chain, so later edits to stored receipts show up when the chain is verified. A Rovo agent can record, list, filter, export, verify, and decide receipts through six actions (record-change, list-receipts, decide-receipt, verify-receipts, export-receipts, list-project-receipts). The issue panel and a project page show the trail with stats, a receipts-per-day chart, filters, JSON or CSV export, and chain verification, and the same six actions are exposed as tools through a rovo:mcp module (Change Receipts MCP) for other agents. I built this as a personal project for Codegeist 2026.

What it does (features in 2.52.0)
- Rovo agent (rovo:agent, Change Receipts) with six Rovo actions:
  - record-change: builds a proposal from the agent's fields, validates it against the change-proposal JSON Schema, and writes an accepted or rejected receipt to Forge storage and as a Jira comment. Identical proposals return the existing receipt instead of a duplicate. Lower-case keys and pasted issue links are accepted; percent confidence and semicolon-separated reasons are normalized, but coercion never makes an invalid proposal valid.
  - list-receipts: the issue's trail, newest first, filterable by risk, result, review status, reviewer, text, and a From/To date range.
  - decide-receipt: approve or decline a pending receipt after the permission check. If no receipt id is given, it lists the pending ones and asks.
  - verify-receipts: checks the hash chain for one issue, or for every issue in a project in capped, resumable batches. It is read-only.
  - export-receipts: a JSON or CSV export of an issue's trail or a filtered subset. Any other format is refused rather than relabelled.
  - list-project-receipts: project-wide trail, stats, and a receipts-per-day trend, paged with a cursor and honest about partial results.
- Change Receipts MCP (rovo:mcp): the same six actions as tools for custom agents in Rovo Studio and, when a site admin enables it, for third-party MCP clients at https://mcp.atlassian.com/forge/b25e23df-a648-49ca-bea3-8b21c2d1a4fc.
- How to fix a rejected proposal: a rejected receipt now comes with plain-language hints built from its own schema errors (for example "Use a risk level of low, medium, high, or critical (you sent "urgent")"). The agent offers them and records a corrected proposal only after the user confirms; the issue panel shows a "How to fix" line under the errors. Hints are derived on read, never stored, so the sealed receipt is unchanged.
- Ask the agent from the panels: the issue panel and project page have "Ask the Change Receipts agent" buttons that open my Rovo agent in the Rovo chat sidebar with a pre-filled prompt for that issue or project (record a proposal, show the trail, explain pending receipts, verify the chain), and rejected or pending receipts get their own "Ask the agent" button. The prompts never tell the agent to approve, decline, or record on its own, and the buttons hide when Rovo is off.
- Issue panel: result, risk, confidence, reasons, timestamps, review status, who approved or declined each receipt (shown as a person with avatar and name, plus when and their note), Approve and Decline for pending receipts (disabled with the reason, and the allow-listed reviewers to ask, when you are not an allowed reviewer), filters that remember your last-used choice, JSON or CSV export, hash chain verify, the per-issue record limit, and storage use.
- Project page: counts by result, review, and risk, a "Receipts per day" chart, the filterable project trail (with who decided each receipt), export, Verify project chains, and the project risk policy with a dry-run preview ("Check without recording").
- Check an export without trusting the app: JSON exports (from `export-receipts`, the issue panel, and the project page) include the exact offline command (`npm run verify:export -- change-receipts-ENG-42.json`), which re-checks every receipt seal, review seal, and link on your own machine, in any order and across issues. A filtered or rotated export is reported as a partial trail, not as tampering; an edited summary, a forged approval, or a removed receipt in the middle fails.
- Configure page: the default risk policy for projects without their own, with the same dry-run preview.
- Guard rails: per-issue write lock, rate limit (10 records per issue per 10 minutes), a cap of 50 receipts and 120,000 bytes per issue with honest rotation reporting, server-side permission checks for decisions and policy saves, honest storage failures (a failed Forge storage read or write returns storage_unavailable, posts no comment, and uses no rate slot), and a check that the Rovo caller can see the issue or project in Jira before anything is read or written.
- The app never changes issue fields, transitions issues, assigns people, or edits labels. It does not call a server I host.

Category
Apps for Software Teams

Category reason
This is a tool for people who already plan and ship work in Jira. The problem is a thin one on purpose: keep a schema-checked record of a proposed change on the issue, with a receipt you can read later and a short approval step for the risky ones. That fits software teams shipping with confidence better than a specialized-industry product. I am not claiming compliance certifications or industry workflows I did not build.

Bonus categories
Best Agents - Rovo/Assignable agents
Best app with Atlassian MCP

Bonus reason
Best Agents: the app includes a rovo:agent module named Change Receipts and six official Rovo action modules (record-change, list-receipts, decide-receipt, verify-receipts, export-receipts, list-project-receipts), which the agent is prompted to call. The issue panel and project page open the same agent in Rovo chat with a pre-filled prompt for the issue or project in view (Forge bridge rovo.open), so the agent is one click away from the receipts it explains. The prompt forbids inventing receipts, requires quoting validation errors, and says pending receipts need a decision from an allowed reviewer.
Best app with Atlassian MCP: the same six actions are listed as tools on a rovo:mcp module, Change Receipts MCP, so custom agents in Rovo Studio can invoke them, and third-party MCP clients can reach them through the Atlassian MCP server at https://mcp.atlassian.com/forge/b25e23df-a648-49ca-bea3-8b21c2d1a4fc once a site admin turns the tools on. Every tool checks, as the calling user, that they can see the issue or project first.
I am not entering the Teamwork Graph or Marketplace bonuses because this submission does not use the Teamwork Graph API and is not listed on the Marketplace.

Project story
I got tired of change notes that were just a paragraph in a Jira comment, with no agreed shape and no way to tell a complete record from a messy one. I wanted a small rule: if a proposed change does not match a schema, it is not recorded as accepted.

Change Receipts is my personal Forge app for that rule. A Rovo agent collects the issue key, a summary, a risk level, a confidence score, and the reasons. Those fields become a proposal and are checked against a JSON Schema. The schema is the source of truth, and the TypeScript types are generated from it. When the proposal is valid, the app writes a receipt with the input, the schema version, an accepted result, and a timestamp, plus a typed event with the risk, confidence, and reasons. That receipt is saved in Forge storage and posted as a comment on the issue. If the risk is at or above the project threshold, the receipt stays pending until I approve or decline it in the issue panel, and only an allowed reviewer can make that decision. When the proposal is invalid, the app rejects it and writes a receipt that lists the schema errors. The same trail shows up in the panel and on a project page, where I can filter, export JSON or CSV, and check a hash chain so later edits to a stored receipt are visible.

I kept the scope to validation, receipts, a short approval step, and a way to read them back. The app does not transition issues, change fields, or call an external backend. The actions are also available as MCP tools. The typed-action and receipt idea is prior art from 3tched, rebuilt here as a new Forge app for Jira. This is my own work for Codegeist 2026.

Built with
Atlassian Forge, Rovo (agent, actions, and MCP), Jira Cloud, Forge storage (KVS), Forge UI Kit, JSON Schema (Ajv), TypeScript, Node.js 24 runtime.

Technology requirement
This is a Forge app. Its manifest declares a rovo:agent, six official Rovo action modules, a rovo:mcp module, a jira:issuePanel, a jira:projectPage, a jira:adminPage (the Configure page), and Forge functions on the nodejs24.x runtime. It integrates with Jira (comments, permission and visibility checks through the Jira REST API as the user) and Rovo, and it uses Forge storage for the receipt trail and the risk policy. Scopes are read:jira-work, write:jira-work, and storage:app. It installs on a Jira Cloud site through a Forge share link and does not depend on a server I host.

Installation link
https://developer.atlassian.com/console/install/b25e23df-a648-49ca-bea3-8b21c2d1a4fc?signature=AYABeHzvEY%2Bt3IgvUTfbO2EWBZ0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIfiFPibVluJOtin4pPJpnD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKqKeyXw4LdoRRtiNFAANxJZUoS6h3QEnI2Oj0SPd7H1j1yu7zVbp27QyNhwEFBTRe3GU5s2oqYgeoOvasUDavDcVM%3D&product=jira

Source code
https://github.com/repr0bated/change-receipts

Privacy policy
https://github.com/repr0bated/change-receipts/blob/main/PRIVACY.md

Demo video
[Pending: public YouTube URL, under five minutes, recorded from DEMO_PLAN.md.]

Testing instructions for judges
1. Open the installation link above, choose your Jira Cloud site, and approve the scopes (read:jira-work, write:jira-work, storage:app). Rovo must be available on the site for steps 3 to 5. There is no server, API key, or external integration to configure.
2. Open any Jira issue you can comment on. Open the Change Receipts issue panel from the issue view (the Apps button or the panel list).
3. Start the Change Receipts Rovo agent on that issue and send: "Record a change proposal on this issue. Summary: Rotate the staging API token. Risk: high. Confidence: 0.8. Reasons: The token is shared; Staging is reachable from the laptop network." Expect an accepted receipt with review pending, a new comment on the issue, and the same receipt in the panel.
4. Send: "Record a change proposal on this issue. Summary: Lower the log level. Risk: urgent. Confidence: 1.4. Reasons: The logs are noisy." Expect a rejected receipt that lists the schema errors for the risk level and the confidence.
5. Ask "Show the receipt trail for this issue." The agent calls list-receipts.
6. In the panel, click Approve on the pending receipt. With the default policy any signed-in user may decide; review becomes approved and a follow-up comment is added. Try the filters, Export JSON or Export CSV, and Verify hash chain.
7. Open the Change Receipts tab in the project navigation: counts, the "Receipts per day" chart, the project trail, Verify project chains, and the project risk policy with "Check without recording".
8. Optional: as a Jira admin, open the app's Configure page to set the default policy (approval threshold and who may decide).
9. Optional MCP: in Rovo Studio, create a custom agent and add the Change Receipts MCP tools, or have a site admin turn the tools on in Atlassian Administration (Apps, Sites, your site, Connected apps, Change Receipts) and connect a third-party MCP client to https://mcp.atlassian.com/forge/b25e23df-a648-49ca-bea3-8b21c2d1a4fc.
