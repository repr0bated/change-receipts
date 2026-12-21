/* eslint-disable */
/**
 * Generated from /locales/en-US.json. Do not edit by hand.
 * Run: npm run generate
 */

export const enUS = {
  "app": {
    "panel": {
      "title": "Change Receipts"
    },
    "project": {
      "title": "Change Receipts"
    },
    "admin": {
      "title": "Change Receipts policy"
    }
  },
  "ui": {
    "common": {
      "exportJson": "Export JSON",
      "exportCsv": "Export CSV",
      "closeExport": "Close export",
      "actionFailed": "Action failed",
      "exportFailed": "Export failed.",
      "filterNotApplied": "Filter not applied",
      "filtersNotSaved": "Filters applied (not saved).",
      "filtersCleared": "Filters cleared and your saved filters removed.",
      "filtersClearedNotRemoved": "Filters cleared for this view; saved filters could not be removed.",
      "riskLozenge": "risk {level}",
      "reviewLozenge": "review {status}",
      "receiptId": "Receipt {id}",
      "anySignedInUser": "Any signed-in user",
      "projectAdminsOnly": "Project admins only",
      "optionalAccountIds": "Optional Atlassian account ids",
      "couldNotSavePolicy": "Could not save the policy.",
      "policyReadOnlyTitle": "You can view this policy but not change it",
      "currentSource": "Current source: {source}.",
      "result": {
        "accepted": "accepted",
        "rejected": "rejected"
      },
      "risk": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "critical": "critical"
      },
      "review": {
        "pending": "pending",
        "approved": "approved",
        "declined": "declined",
        "not_required": "not required"
      },
      "exportCopy": {
        "one": "Copy the {format} export below. {count} receipt included.",
        "other": "Copy the {format} export below. {count} receipts included."
      },
      "exportVerifyHint": "Save this file as {filename}, then verify its hash chain offline outside Jira with: {command}",
      "policyLoadFailedTitle": "Could not load the saved policy",
      "policyLoadFailedSaveOff": "Save is turned off until the saved policy loads, so the built-in defaults shown here cannot overwrite it.",
      "retryLoadPolicy": "Retry loading policy",
      "savingPolicy": "Saving…",
      "refreshFailedTitle": "Could not refresh receipts",
      "refreshFailedKeep": "Showing the receipts loaded before. Try again.",
      "retryLoad": "Try again"
    },
    "panel": {
      "loading": "Loading receipts…",
      "loadError": "Could not load receipts",
      "loadErrorFallback": "Could not load receipts.",
      "noIssueKey": "This panel has no issue key yet.",
      "heading": "Change receipts",
      "headingFor": "Change receipts for {issueKey}",
      "noMatches": "No receipts match the current filters.",
      "count": {
        "one": "{count} receipt",
        "other": "{count} receipts"
      },
      "pendingSuffix": " · {pending} pending review",
      "filtersSaved": "Filters saved as your last-used filters for this project.",
      "filtersRestored": "Using your last-used filters for this project.",
      "reviewNotSaved": "The review could not be saved.",
      "verifyFailed": "Verification failed.",
      "pendingTitle": "Receipts need a decision",
      "pendingBody": "Receipts at or above the project approval threshold stay pending until an allowed reviewer approves or declines them here. This does not change issue fields.",
      "accessTitle": "You cannot decide these receipts",
      "allowedReviewers": "Allowed reviewers: {reviewer}.",
      "checkAccessAgain": "Check reviewer access again",
      "pausedTitle": "Recording paused for this issue",
      "pausedFallback": "The record limit for this issue was reached. Try again later.",
      "refreshLimit": "Refresh record limit",
      "limitLine": "Record limit: {remaining} of {max} left in the current {minutes}-minute window.",
      "storageTitle": "Receipt storage for this issue",
      "storageBody": "{stored} of {max} receipts stored, using {percent}% of the per-issue storage budget. Past either limit the oldest receipts rotate out of this app; their Jira comments stay on the issue and chain verification reports the trail as truncated, not broken.",
      "rotatedTitle": "Older receipts rotated out",
      "alreadyDecidedTitle": "Already decided",
      "hashChainTitle": "Hash chain",
      "searchPlaceholder": "Summary, reasons, reviewer, or receipt id",
      "verifyChain": "Verify hash chain",
      "emptyHeader": "No receipts to show",
      "emptyDescription": "Ask the Change Receipts Rovo agent to record a proposed change on this issue, or clear the filters.",
      "confidence": "Confidence {value}",
      "reasons": "Reasons: {list}",
      "errors": "Errors: {list}",
      "howToFix": "How to fix: {list}",
      "decisionNoteLabel": "Decision note (optional)",
      "decisionNotePlaceholder": "Why you approved or declined (optional, up to 500 characters)",
      "noteTooLong": "The note is {count} characters; the limit is {max}.",
      "approve": "Approve pending receipt {id}",
      "decline": "Decline pending receipt {id}",
      "exportTitle": "Receipt export"
    },
    "project": {
      "loading": "Loading project receipts…",
      "loadError": "Could not load project receipts",
      "loadErrorFallback": "Could not load project receipts.",
      "noProjectKey": "This page has no project key yet.",
      "heading": "Change receipts",
      "headingFor": "Change receipts for {projectKey}",
      "intro": "Project trail and policy. This page does not change issue fields.",
      "filtersSaved": "Filters saved as your last-used filters for this project page.",
      "filtersRestored": "Using your last-used filters for this project page.",
      "policySaved": "Project policy saved. New receipts will use this threshold.",
      "chainCheckFailed": "Chain check failed.",
      "statsHeading": "Stats",
      "statsTotal": {
        "one": "{count} receipt",
        "other": "{count} receipts"
      },
      "statsLine": "{total} · {accepted} accepted · {rejected} rejected · {pending} pending · {approved} approved · {declined} declined",
      "riskCounts": "Risk counts: low {low}, medium {medium}, high {high}, critical {critical}",
      "trendHeading": "Receipts per day (UTC)",
      "trendChartTitle": "Receipts per day, {from} to {to} (UTC)",
      "trendEmpty": "No receipts in this window. Widen the date range to see older activity.",
      "batchPartial": "Partial project trail (batch {batch})",
      "batch": "Project trail (batch {batch})",
      "nextBatch": "Load next batch of issues",
      "firstBatch": "Back to first batch",
      "chainHeading": "Hash chain integrity",
      "chainIntro": "Re-checks the SHA-256 chain of every stored receipt on every issue in this project, one capped batch at a time. Read-only: nothing is rewritten.",
      "verifyAgain": "Verify again from the start",
      "verifyProject": "Verify project chains",
      "verifyNext": "Verify next batch of issues",
      "verifying": "Verifying hash chains",
      "chainCouldNotRun": "Chain check could not run",
      "chainBroken": "Broken chain found (batch {batch})",
      "chainPartial": "Chains consistent so far (batch {batch}, partial)",
      "chainOk": "Chains consistent (batch {batch})",
      "brokenItem": {
        "one": "{issueKey}: {count} problem ({kinds})",
        "other": "{issueKey}: {count} problems ({kinds})"
      },
      "brokenFirstAt": ", first at receipt {id}",
      "policyHeading": "Project risk policy",
      "policyIntro": "Current source: {source}. Receipts at or above the threshold need a human decision. Leave the allow-list empty to let any signed-in user decide.",
      "threshold": "Threshold {level}",
      "allowedLabel": "Allowed reviewers (account ids, comma separated)",
      "savePolicy": "Save project policy",
      "savedThreshold": "Saved threshold: {level}",
      "searchPlaceholder": "Summary, reasons, reviewer, or issue key",
      "emptyHeader": "No receipts in this project",
      "emptyDescription": "Ask the Change Receipts Rovo agent to record a change on an issue in this project, then return here for the project trail.",
      "unknownIssue": "unknown issue",
      "exportTitle": "Project receipt export",
      "exportCopy": {
        "one": "Copy the {format} export below. {count} receipt from {issues} included.",
        "other": "Copy the {format} export below. {count} receipts from {issues} included."
      },
      "exportIssues": {
        "one": "{count} issue",
        "other": "{count} issues"
      },
      "exportPartial": "Export is partial",
      "policyLoadErrorFallback": "Could not load this project’s policy."
    },
    "admin": {
      "loading": "Loading default policy…",
      "loadErrorFallback": "Could not load the default policy.",
      "saved": "Default policy saved. Projects without their own policy will use these settings.",
      "heading": "Change Receipts default policy",
      "intro": "This is the fallback risk policy for every project that has not set its own policy on the Change Receipts project page. The app still does not change Jira issue fields.",
      "errorTitle": "Policy error",
      "savedTitle": "Policy saved",
      "thresholdHeading": "Approval threshold",
      "thresholdIntro": "Accepted receipts at this risk or higher stay pending until a reviewer decides.",
      "whoHeading": "Who may decide",
      "allowedHint": "Allowed account ids, comma separated",
      "allowedLabel": "Allowed reviewers",
      "save": "Save default policy"
    },
    "filters": {
      "heading": "Filter",
      "active": "Active: {description}",
      "search": "Search",
      "reviewer": "Reviewer (Atlassian account id)",
      "reviewerPlaceholder": "Account id, part of it, or me",
      "fromDate": "From date (UTC, inclusive)",
      "toDate": "To date (UTC, inclusive)",
      "apply": "Apply filters",
      "clear": "Clear filters",
      "result": "Result",
      "allResults": "All results",
      "accepted": "Accepted",
      "rejected": "Rejected",
      "risk": "Risk",
      "allRisks": "All risks",
      "reviewStatus": "Review status",
      "allReviews": "All reviews",
      "none": "No filters",
      "any": "any",
      "partRisk": "risk {level}",
      "partReview": "review {status}",
      "partReviewer": "reviewer \"{reviewer}\"",
      "partDates": "dates {from} to {to} (UTC)",
      "partSearch": "search \"{query}\"",
      "fromInvalid": "From date must be a date like 2026-12-01.",
      "toInvalid": "To date must be a date like 2026-12-31.",
      "rangeInverted": "From date ({from}) is after To date ({to}). Swap them or widen the range."
    },
    "preview": {
      "heading": "Policy preview (dry run)",
      "intro": "What this policy would do, including unsaved changes above. Nothing is stored, commented, or changed on any issue.",
      "previewFailed": "Could not preview this policy.",
      "errorTitle": "Preview error",
      "needsDecision": "{level}: needs decision",
      "noReview": "{level}: no review",
      "whoMayDecide": "Who may decide: {reviewers}.",
      "checkHeading": "Check a proposal without recording it",
      "summary": "Summary",
      "summaryPlaceholder": "What would change",
      "risk": "Risk {level}",
      "confidence": "Confidence (0 to 1, or a percent)",
      "reasons": "Reasons (separate with semicolons)",
      "reasonsPlaceholder": "Why this change is needed",
      "check": "Check without recording",
      "dryRunFailed": "Dry run failed.",
      "wouldAccept": "Would be accepted",
      "wouldReject": "Would be rejected",
      "failedTitle": "Dry run failed"
    },
    "people": {
      "approvedBy": "Approved by",
      "declinedBy": "Declined by",
      "unknownReviewer": "an unknown reviewer",
      "decidedAt": "on {time}",
      "note": "Review note: {note}",
      "more": {
        "one": "and {count} more allow-listed reviewer",
        "other": "and {count} more allow-listed reviewers"
      },
      "askReviewers": "Ask one of these reviewers to decide:",
      "allowListed": "Allow-listed reviewers:"
    },
    "agent": {
      "intro": "Ask the Change Receipts agent in Rovo chat:",
      "record": "Record a proposal with the Rovo agent",
      "trail": "Ask about this trail",
      "pending": "Ask about pending receipts",
      "verify": "Ask the agent to verify",
      "explainRejected": "Ask the agent why this was rejected",
      "explainPending": "Ask the agent about this pending receipt",
      "projectSummary": "Ask for a project summary",
      "projectPending": "Ask about pending receipts",
      "projectVerify": "Ask the agent to verify the project",
      "errorTitle": "Rovo chat did not open",
      "disabled": "Rovo is not turned on for this site, so the agent cannot be opened from here. Everything in this panel still works.",
      "openFailed": "Rovo chat could not be opened from here: {message}"
    }
  }
};
