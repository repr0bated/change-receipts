# Demo plan (under 5 minutes)

Record this after the app is installed on a Jira Cloud site with Rovo. Keep the video under five minutes, in English, public on YouTube, with no copyrighted music and no third-party trademarks. Do not claim the app was already submitted. Judges are not required to watch past five minutes.

The exact prompts and the issue text also live in `scripts/demo-fixtures.json`. `npm test` rehearses this script offline (`test/demo-rehearsal.test.ts`): it fails if a prompt here drifts from the fixtures or if the app stops producing the expected output below. Since 2.18.0 it also clicks through the issue panel and project page offline, through the same UI resolver that ships (`src/resolver.ts`): reviewer access, Approve pending receipt, a second click refused, export, verify, the project page counts and receipts-per-day trend, project export and verify, and a payload naming another issue or project refused. Since the 13 Dec 2026 pass (tests and script only; the app is still 2.19.0) it also rehearses the project-page scenes below (Scenes 5 and 6) through the same resolver: the "Receipts per day" trend, **Verify project chains** (read-only), a reviewer + From/To filter remembered as your last-used filters and restored after a reload, **Clear filters**, and the policy preview dry run with **Check without recording** for both prompts (nothing stored, nothing commented). It also checks that the scene times below are contiguous, end by 4:45, and that each narration block fits its slot at about 150 words per minute. Run it before recording.

Total target: about 4 minutes 40 seconds (hard stop 5:00).

## What needs a live Atlassian site

- A Jira Cloud site with Change Receipts installed and Rovo available (a Codegeist-provisioned dev site is enough).
- One real issue you can comment on, prepared with the seed steps below.
- The Change Receipts issue panel opened on that issue.
- The Change Receipts Rovo agent started in that issue view.

You do not need a server you host, a Marketplace listing, or Teamwork Graph. You can mention MCP tools in one sentence; you do not have to configure Rovo Studio live unless it is already ready.

## Seed the demo issue (do this before you record)

1. In the Jira project you will use, create a work item.
2. Set the summary to: `Shared staging API token is still in use`
3. Set the description to: `Several services still log in with one shared staging token. This issue is only a backdrop for recording a change receipt. Do not transition or assign it during the demo.`
4. Copy the issue key (for example `DEMO-12`). You will not need to type it if the agent is opened on this issue.
5. Open the issue. Add the Change Receipts issue panel from the issue view.
6. Start the Change Receipts Rovo agent on that same issue.
7. Confirm the Change Receipts tab is available in the project navigation (for a short stats glance if time allows).
8. Arrange the window so you can show the agent, the issue comments, and the panel without hunting for them.
9. Do not transition, assign, or otherwise edit the issue during the demo. The app only records receipts.

If a previous practice run already left receipts on this issue, create a fresh issue with the same summary so the trail starts empty.

## Exact prompts to type

Type these into the Change Receipts agent. Do not improvise the field values.

**Prompt 1 — valid high-risk proposal**

```
Record a change proposal on this issue. Summary: Rotate the staging API token. Risk: high. Confidence: 0.8. Reasons: The token is shared; Staging is reachable from the laptop network.
```

**Prompt 2 — invalid proposal**

```
Record a change proposal on this issue. Summary: Lower the log level. Risk: urgent. Confidence: 1.4. Reasons: The logs are noisy.
```

**Prompt 3 — list the trail**

```
Show the receipt trail for this issue.
```

Optional, only if you have time: `Record that same token rotation proposal again.` The app should return the existing accepted receipt and not write a duplicate comment.

## Exact expected output

After prompt 1, the agent should call `record-change` and report an **accepted** receipt with:

- Summary: Rotate the staging API token
- Risk: high
- Confidence: 0.8 (80%)
- Reasons: The token is shared; Staging is reachable from the laptop network
- Review: **pending**, and a note that someone must approve or decline it in the Change Receipts issue panel
- A receipt id, a timestamp, and no claim that issue fields were changed

A matching comment should appear on the issue, and the panel should show the same accepted, high-risk, pending receipt.

After prompt 2, the agent should report a **rejected** receipt. It should quote schema errors for `riskLevel` (allowed: low, medium, high, critical) and `confidence` (must be at most 1). It must not invent an accepted event. Since 2.33.0 it should also offer the returned "How to fix" hints (use low, medium, high, or critical; use a confidence from 0 to 1) and not record a corrected proposal unless you confirm. A rejected receipt comment should appear, and the panel should list it with a "How to fix" line under the errors.

After prompt 3, the agent should list both receipts, newest first (the rejected one first if you recorded them in this order), including result, review status, risk, confidence, reasons, time, and receipt id.

After you click **Approve pending receipt …** on the pending receipt in the panel, that receipt's review lozenge should change to approved, the panel should show an **Approved by** line with your avatar and name (not a raw account id) and the decision time, and a follow-up receipt comment should appear on the issue. The project trail shows the same **Approved by** line.

On the Change Receipts project page (Scene 5):

- Stats: 2 receipts · 1 accepted · 1 rejected · 0 pending · 1 approved.
- **Receipts per day (UTC)** chart: one bar of 2 on today's UTC date. (If you record late in the evening Eastern, the UTC date may already be tomorrow; that is expected.)
- **Verify project chains**: a green "Chains consistent (batch 1)". Nothing is rewritten.
- Type `me` into **Reviewer (Atlassian account id)**, set **From date** and **To date** to today's UTC date (for example `2026-12-15`), click **Apply filters**: the trail shows only the approved receipt, the chart shows 1, and the note says "Filters saved as your last-used filters for this project page."
- Reload the page: the note says "Using your last-used filters for this project page." and the same one receipt is shown.
- Click **Clear filters**: both receipts are back.

In **Policy preview (dry run)** on the same page (Scene 6), with no project policy saved:

- The matrix shows low and medium: no review; high and critical: needs decision. "Who may decide: any signed-in user."
- Under **Check a proposal without recording it**, enter summary `Rotate the staging API token`, risk high, confidence `0.8`, reasons `The token is shared; Staging is reachable from the laptop network`, then click **Check without recording**: "Would be accepted", and the message says it would stay pending until an allowed reviewer decides and that nothing was recorded.
- No new comment appears on the issue and the trail still has 2 receipts. Do not click **Save project policy** during the demo.

If time is short, skip the reload in Scene 5 or the stricter-threshold aside in Scene 6, not the close.

## Timed script

### Scene 1 — The problem (0:00–0:20)
Open the seeded issue. Say, in your own words: change notes in tickets are easy to leave incomplete, and you wanted a receipt only when the proposal matches a schema. High-risk ones should wait for a person to look at them. Name the project: Change Receipts, a personal Forge app for Codegeist 2026.

### Scene 2 — A valid high-risk proposal (0:20–1:15)
Open the Change Receipts agent. Paste prompt 1. Wait for the accepted, pending receipt. Point to the receipt id, risk, confidence, reasons, and the pending review. Open the issue comments and show the receipt comment. Open the Change Receipts panel and show the same receipt with the Approve and Decline buttons.

### Scene 3 — A rejected proposal (1:15–1:55)
Paste prompt 2. Show that the result is rejected, that the errors mention risk and confidence, and that no accepted event is invented. Show the rejected receipt in the panel.

### Scene 4 — The trail and approval (1:55–2:40)
Paste prompt 3. Confirm the agent lists both receipts, newest first. In the panel, click Approve pending receipt on the pending high-risk receipt. Show the review status change, the **Approved by** line with your avatar and name, and the follow-up comment.

### Scene 5 — Project page: trend, chain check, remembered filters (2:40–3:35)
Open the Change Receipts tab in the project navigation. Show the stats line and the **Receipts per day (UTC)** chart (one bar of 2 today). Click **Verify project chains** and show "Chains consistent". Type `me` into the reviewer field, set From and To to today's UTC date, click **Apply filters**: one receipt. Reload the page and show the filters came back. Click **Clear filters**.

### Scene 6 — Policy preview dry run (3:35–4:20)
Scroll to **Policy preview (dry run)**. Show high and critical need a decision and who may decide. Fill **Check a proposal without recording it** with the prompt 1 values and click **Check without recording**: would be accepted, would stay pending, nothing recorded. Optionally click the critical threshold button (do not save) to show high would no longer wait, then set it back to high. Show that the issue has no new comment.

### Scene 7 — Close (4:20–4:40)
Say that the same actions are also exposed as MCP tools for other agents. Close with: the schema is the source of truth, high-risk receipts wait for a person, and this is the working app, not a slide deck. Stop by 4:40 if you can, and do not go past 5:00.

## Recording on this box (ffmpeg x11grab)

Plan: capture the signed-in browser on the box display and lay the narration under it. Do not record until the production install and share-link checks in `scripts/verify-live.sh` have passed, and lock the video by 15 December 2026. If a later deploy changes what the video shows, re-record.

This box currently has `ffmpeg`, `Xvfb`, and `DISPLAY=:10`. Confirm the Jira window is on that display before you start. There is no need for copyrighted music. If a hardware mic is not available, record a silent screen capture and add the narration below as a voiceover or as burnt-in captions in a second pass.

Example screen capture (adjust the window size after you measure the display; this is a starting point, not a command to run blindly):

```bash
# Inspect the display
echo "DISPLAY=${DISPLAY}"
xdpyinfo -display "${DISPLAY:-:10}" | sed -n 's/^  dimensions: *//p'

# Capture the full display, 1920x1080 if the screen is that size, no audio
mkdir -p /workspace/codegeist-forge/recordings
ffmpeg -y -f x11grab -video_size 1920x1080 -framerate 30 \
  -i "${DISPLAY:-:10}" \
  -c:v libx264 -pix_fmt yuv420p -preset veryfast \
  /workspace/codegeist-forge/recordings/change-receipts-demo-silent.mp4
```

If you later have a voiceover WAV/M4A of the narration below, mux it (still no background music):

```bash
ffmpeg -y -i /workspace/codegeist-forge/recordings/change-receipts-demo-silent.mp4 \
  -i /workspace/codegeist-forge/recordings/narration.wav \
  -c:v copy -c:a aac -shortest \
  /workspace/codegeist-forge/recordings/change-receipts-demo.mp4
```

Keep the finished file under five minutes. Upload to YouTube as **Public**. Put the watch URL in the Devpost submission. Do not store secrets in the recordings folder.

## Narration (final spoken text)

Read this as written, in the first person. Do not mention prior art, a company, or a startup. Times match the scenes above. If a live response is slow, pause the read and do not improvise new claims.

**0:00–0:20 — Scene 1**

In Jira, change notes are often just a loose comment. I built Change Receipts, a personal Forge app for Codegeist 2026, so a proposed change is only accepted when it matches a schema, and high-risk ones wait for a person.

**0:20–1:15 — Scene 2**

I am talking to the Change Receipts Rovo agent on this issue. I will record a real proposal: rotate the staging API token, risk high, confidence 0.8, because the token is shared and staging is reachable from the laptop network.

The proposal was accepted with a receipt id. Risk is high, confidence is 80 percent, and review is pending. The app did not change the issue fields. Here is the receipt as a comment, and again in the Change Receipts panel with Approve and Decline.

**1:15–1:55 — Scene 3**

Now a proposal that should fail: risk urgent, confidence 1.4. Urgent is not an allowed risk, and confidence cannot be above 1. The receipt is rejected, the errors are listed, and no accepted event was invented.

**1:55–2:40 — Scene 4**

The agent lists both receipts, newest first, with result, review, risk, confidence, and reasons. I am approving the pending high-risk receipt in the panel. Review is now approved, it shows me as the reviewer, and a follow-up comment is on the issue.

**2:40–3:35 — Scene 5**

This is the project page. Here are the counts, and receipts per day, both from today. Verify project chains re-checks the hash chain on every issue. It is consistent, and nothing was rewritten. I will filter by reviewer and today's date. One receipt, the one I approved. When I reload, my last-used filters come back. Clear filters, and both are back.

**3:35–4:20 — Scene 6**

Before changing a policy, I can preview it. With this threshold, high and critical wait for a decision. I will check the same token rotation proposal without recording it. It would be accepted and stay pending, and nothing was recorded. No new comment on the issue.

**4:20–4:40 — Scene 7**

The same actions are also exposed as MCP tools for other agents. The schema is the source of truth. High-risk receipts wait for a person. This is the working app, not a slide deck.
