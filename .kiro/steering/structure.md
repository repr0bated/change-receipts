# Structure steering

Follow `AGENTS.md`. Short map of this repository:

- `manifest.yml` — Forge modules and scopes. `app.runtime.name` is `nodejs24.x`.
- `schemas/` — source of truth, including `risk-policy`. `src/generated/` is generated; do not edit by hand.
- `src/core/` — pure validation, receipts, review, policy, filter, export, integrity, limits (unit tested, no Forge APIs).
- `src/app.ts` — injectable application service. `src/actions.ts` and `src/resolver.ts` wire Forge.
- `src/frontend/` — UI Kit issue panel, project page, and configure page.
- `LIVE_STATUS.md` — live vs local vs deprecated, verified against what actually runs.
- `ROADMAP.md` — next improvements in priority order.
- `scripts/deploy.sh` and `scripts/verify-live.sh` — deploy and post-deploy checks.
- `DEMO_PLAN.md` and `scripts/demo-fixtures.json` — exact demo prompts and narration.
