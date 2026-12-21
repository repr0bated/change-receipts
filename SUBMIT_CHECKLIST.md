# Submit checklist

Human-only or signed-in steps that still need Jeremy. Register and deploys to development and production (v2.0.0) are done as of 5 December 2026, 3:17 AM ET (America/New_York). App id: `ari:cloud:ecosystem::app/b25e23df-a648-49ca-bea3-8b21c2d1a4fc`. Install (21 Dec 2026, 1:24 AM ET) and the Sharing link (21 Dec 2026) are done. YouTube and Devpost are not done. Current version: 2.51.0.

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
- [x] **Developer console share link.** Done 21 Dec 2026: Distribution Sharing enabled for Jira (privacy policy https://github.com/repr0bated/change-receipts/blob/main/PRIVACY.md). Judges' Jira install link: https://developer.atlassian.com/console/install/b25e23df-a648-49ca-bea3-8b21c2d1a4fc?signature=AYABeHzvEY%2Bt3IgvUTfbO2EWBZ0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIfiFPibVluJOtin4pPJpnD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKqKeyXw4LdoRRtiNFAANxJZUoS6h3QEnI2Oj0SPd7H1j1yu7zVbp27QyNhwEFBTRe3GU5s2oqYgeoOvasUDavDcVM%3D&product=jira . Still to do: confirm it opens for a non-contributor. Earlier note: **Developer console share link.** Production v2.0.0 is already deployed. There is no CLI command for this. Open https://developer.atlassian.com/console/myapps/b25e23df-a648-49ca-bea3-8b21c2d1a4fc/manage/distribution (Jeremy signed in) → **Distribution controls** → **Edit** → **Sharing** (not “Sharing within organization”) → save → select Jira → copy the installation link. Docs: https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app. Confirm the link in a private window or on a second site.
- [ ] **YouTube.** After the video is recorded, confirm the upload is Public and copy the watch URL (or sign in so it can be uploaded to your channel).
- [ ] **Devpost.** While signed in at https://codegeist2026.devpost.com/, confirm the project fields from `SUBMISSION.md`, the video URL, the install link, and the setup notes, then click the final Submit. A draft is not a submission.

## Authorized command steps

- [x] Non-interactive `forge login` as `jeremy@3tched.com`.
- [x] `forge register` (“Change Receipts”) into Developer Space 3tched (this space rejects `--personal`).
- [x] `forge lint` (clean after tsconfig / import fixes).
- [x] `forge deploy -e development` and `forge deploy -e production` (v2.0.0). Install was not run.
- [x] Install done 21 Dec 2026, 1:24 AM ET on one-atlas-g0d0a.atlassian.net (development and production, Up-to-date). `bash scripts/verify-live.sh` local checks pass; Live check in a signed-in browser on 21 Dec 2026: Live check on one-atlas-g0d0a.atlassian.net, issue MOBL-57, 21 Dec 2026 (2.50.0): verified the Rovo agent recording a valid proposal and rejecting an invalid one with fix hints, the Jira audit comments, the issue panel rendering, panel approval with the reviewer avatar/name and decision note, and Verify hash chain ("Hash chain verified. No tampering detected."). The same check found a bug on the production project page: most labels showed raw i18n keys (for example ui.project.headingFor). Fixed in 2.51.0 (src/frontend/i18n-core.js); the project page labels still need a re-check on the site after the 2.51.0 deploy. `LIVE_STATUS.md` updated. Original step: `npx forge install -e development --site "$SITE" --product Jira --confirm-scopes --non-interactive` and the same for production, then `bash scripts/verify-live.sh`. Update `LIVE_STATUS.md`.
- [x] `app.rovo` uncommented in `manifest.yml`, lint clean, deployed to development and production in 2.9.0 (7 Dec 2026, 12:10 AM ET), ahead of the 5 January 2027 requirement.

A public GitHub repo is not required. Marketplace and Teamwork Graph bonuses are not in this build.
