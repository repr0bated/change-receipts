# Submit checklist

Human-only or signed-in steps that still need Jeremy. Register and deploys to development and production (v2.0.0) are done as of 5 December 2026, 3:17 AM ET (America/New_York). App id: `ari:cloud:ecosystem::app/b25e23df-a648-49ca-bea3-8b21c2d1a4fc`. Install, the Sharing link, YouTube, and Devpost are not done.

Official deadline: Tuesday, 22 December 2026, 3:00 PM Eastern (12:00 PM Pacific).  
https://codegeist2026.devpost.com/ · https://codegeist2026.devpost.com/rules

Work from the spec in `AGENTS.md` and keep `LIVE_STATUS.md` in sync after every deploy.

## Timeline

| By (America/New_York) | What must be true |
| --- | --- |
| **Fri 12 Dec 2026** | Production deploy done. Sharing install link created and verified (opens for a non-contributor; panel, agent, and approval flow pass `scripts/verify-live.sh`). `LIVE_STATUS.md` updated. |
| **Mon 15 Dec 2026** | Public YouTube demo (under 5 minutes) recorded from `DEMO_PLAN.md` and locked. Re-record later only if a deploy changes what the video shows. |
| **Fri 18 Dec 2026** | Devpost submission completed (not left as a draft). Buffer before the 22 Dec deadline. |

## Human-only steps (Jeremy)

- [x] **API token.** Login as `jeremy@3tched.com` succeeded; token stayed in the environment and was not written to the repo.
- [x] **Site.** Done 21 Dec 2026, 1:24 AM ET: `forge site provision` created the free developer site **one-atlas-g0d0a.atlassian.net** (active, expires 2027-03-21), and Change Receipts 2.50.0 is installed on its Jira in development and production (`forge install list`: both Up-to-date). Earlier text: Optional: `npx forge site provision` for a 90-day Jira + Confluence + Rovo site. Complete any 2FA or bot check yourself. Install was skipped until this URL exists.
- [ ] **Developer console share link.** Production v2.0.0 is already deployed. There is no CLI command for this. Open https://developer.atlassian.com/console/myapps/b25e23df-a648-49ca-bea3-8b21c2d1a4fc/manage/distribution (Jeremy signed in) → **Distribution controls** → **Edit** → **Sharing** (not “Sharing within organization”) → save → select Jira → copy the installation link. Docs: https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app. Confirm the link in a private window or on a second site.
- [ ] **YouTube.** After the video is recorded, confirm the upload is Public and copy the watch URL (or sign in so it can be uploaded to your channel).
- [ ] **Devpost.** While signed in at https://codegeist2026.devpost.com/, confirm the project fields from `SUBMISSION.md`, the video URL, the install link, and the setup notes, then click the final Submit. A draft is not a submission.

## Authorized command steps

- [x] Non-interactive `forge login` as `jeremy@3tched.com`.
- [x] `forge register` (“Change Receipts”) into Developer Space 3tched (this space rejects `--personal`).
- [x] `forge lint` (clean after tsconfig / import fixes).
- [x] `forge deploy -e development` and `forge deploy -e production` (v2.0.0). Install was not run.
- [x] Install done 21 Dec 2026, 1:24 AM ET on one-atlas-g0d0a.atlassian.net (development and production, Up-to-date). `bash scripts/verify-live.sh` local checks pass; its live checklist (panel, Rovo agent, approval flow) still needs a signed-in browser session on the site. `LIVE_STATUS.md` updated. Original step: `npx forge install -e development --site "$SITE" --product Jira --confirm-scopes --non-interactive` and the same for production, then `bash scripts/verify-live.sh`. Update `LIVE_STATUS.md`.
- [x] `app.rovo` uncommented in `manifest.yml`, lint clean, deployed to development and production in 2.9.0 (7 Dec 2026, 12:10 AM ET), ahead of the 5 January 2027 requirement.

A public GitHub repo is not required. Marketplace and Teamwork Graph bonuses are not in this build.
