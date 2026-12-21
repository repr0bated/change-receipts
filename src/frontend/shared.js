export const riskAppearance = (riskLevel) => {
  if (riskLevel === 'critical') {
    return 'removed';
  }
  if (riskLevel === 'high') {
    return 'moved';
  }
  if (riskLevel === 'medium') {
    return 'inprogress';
  }
  return 'default';
};

export const formatConfidence = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * 100)}%` : 'n/a';

export const formatTimestamp = (value) => {
  if (typeof value !== 'string' || value.length < 16) {
    return value || '';
  }
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
};

export const reviewAppearance = (status) => {
  if (status === 'approved') {
    return 'success';
  }
  if (status === 'declined' || status === 'pending') {
    return status === 'pending' ? 'moved' : 'removed';
  }
  return 'default';
};

export const reasonsOf = (receipt) => {
  const eventReasons = Array.isArray(receipt.event?.reasons) ? receipt.event.reasons : [];
  const inputReasons = Array.isArray(receipt.input?.reasons) ? receipt.input.reasons : [];
  const reasons = eventReasons.length > 0 ? eventReasons : inputReasons;
  return reasons.filter((reason) => typeof reason === 'string' && reason.length > 0);
};

export const optionValue = (option) => {
  if (option && typeof option === 'object' && 'value' in option) {
    return option.value;
  }
  return option ?? '';
};

export const fieldValue = (event) => {
  if (event && typeof event === 'object' && event.target && typeof event.target.value === 'string') {
    return event.target.value;
  }
  return typeof event === 'string' ? event : '';
};

// Latest-request-wins guard for list loads. A slower, older response (for example
// filter A arriving after Clear, or batch 2 after Back to first batch) must not
// overwrite what the newest request shows. Pure, so it is unit-tested.
export const createLatestGate = () => {
  let latest = 0;
  return {
    begin: () => {
      latest += 1;
      return latest;
    },
    isCurrent: (token) => token === latest,
  };
};

// Policy form load guard (2.25.0). The Configure page and the project page fill the
// policy form from getPolicy. If that read fails (or has not answered yet), the form
// still shows the built-in defaults; saving it would silently overwrite the stored
// policy (for example wiping an allow-list or dropping "project admins only").
// So Save stays off until the stored policy has actually loaded. Pure, unit-tested.
export const POLICY_RISKS = ['medium', 'high', 'critical'];
export const POLICY_PERMISSIONS = ['none', 'ADMINISTER_PROJECTS'];

export const policyFormFromResponse = (response) => {
  if (!response || typeof response !== 'object' || response.ok !== true) {
    return { ok: false, error: responseError(response, null) };
  }
  const policy = response.policy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    return { ok: false, error: null };
  }
  if (!POLICY_RISKS.includes(policy.approvalFromRisk)) {
    return { ok: false, error: null };
  }
  const permission = policy.requirePermission ?? 'none';
  if (!POLICY_PERMISSIONS.includes(permission)) {
    return { ok: false, error: null };
  }
  const ids = Array.isArray(policy.allowedAccountIds)
    ? policy.allowedAccountIds.filter((id) => typeof id === 'string' && id)
    : [];
  return {
    ok: true,
    policy,
    source: typeof response.source === 'string' ? response.source : null,
    form: {
      approvalFromRisk: policy.approvalFromRisk,
      allowedAccountIds: ids.join(', '),
      requirePermission: permission,
    },
  };
};

/** Why Save policy is off: null (Save allowed), 'loading', 'load_failed', 'read_only', or 'saving'. */
export const policySaveBlock = ({ loadState, access, saving } = {}) => {
  if (loadState === 'failed') {
    return 'load_failed';
  }
  if (loadState !== 'loaded') {
    return 'loading';
  }
  if (access && access.canEdit === false) {
    return 'read_only';
  }
  if (saving) {
    return 'saving';
  }
  return null;
};

/**
 * Text to show for a failed resolver response (2.30.0). Uses the returned errors, then the message,
 * then the fallback, so a structured failure such as `storage_unavailable` on a read shows its own
 * explanation. Never throws on a missing, non-array, or empty `errors`.
 */
export const responseError = (response, fallback) => {
  const errors = Array.isArray(response?.errors)
    ? response.errors.filter((item) => typeof item === 'string' && item.trim())
    : [];
  if (errors.length > 0) {
    return errors.join(' ');
  }
  return typeof response?.message === 'string' && response.message.trim() ? response.message : fallback;
};

/**
 * Which note to show after Clear (2.34.0): "Filters cleared" only when the server confirmed the saved
 * filter was removed (`ok: true`). A refused or failed clear (for example `storage_unavailable`)
 * keeps the saved filter, so the view is cleared but the note says it could not be removed.
 */
export const clearedNoteKey = (response) =>
  response && typeof response === 'object' && response.ok === true
    ? 'ui.common.filtersCleared'
    : 'ui.common.filtersClearedNotRemoved';

/** Codes from a decision that describe the receipt, not the reviewer; access does not need re-checking. */
const RECEIPT_STATE_CODES = ['issue_busy', 'already_decided', 'receipt_not_pending', 'receipt_not_found', 'storage_unavailable'];

/**
 * Map an approve/decline response to what the issue panel shows. `already_decided` is ok:
 * the same decision was stored earlier (double-click, stale panel), shown as an info note,
 * not an error. Only reviewer-related failures re-check reviewer access.
 */
export const decisionOutcome = (response, fallbackError) => {
  if (response?.ok) {
    return {
      note: response.alreadyDecided ? response.message || null : null,
      rotation: response.rotationMessage || null,
      error: null,
      recheckAccess: false,
    };
  }
  const errors = Array.isArray(response?.errors) ? response.errors.filter(Boolean) : [];
  const code = response?.code;
  return {
    note: null,
    rotation: null,
    error: errors.length > 0 ? errors.join(' ') : response?.message || fallbackError,
    recheckAccess: Boolean(code) && !RECEIPT_STATE_CODES.includes(code),
  };
};

/** Max reviewers rendered as people; matches REVIEWER_DISPLAY_CAP in src/core/reviewers.ts. */
export const PEOPLE_DISPLAY_CAP = 20;

/** True for an account id UI Kit `User` can render: a 1–128 char string with no whitespace. */
export const isDisplayableAccountId = (value) =>
  typeof value === 'string' && value.length >= 1 && value.length <= 128 && !/\s/.test(value);

/**
 * Reviewer account ids from a `decisionAccess` or `previewPolicy` response, for display only.
 * Returns `{ ids, more }`: deduplicated displayable ids (capped) and how many more exist.
 */
export const peopleFromResponse = (response) => {
  const raw = response && Array.isArray(response.reviewerAccountIds) ? response.reviewerAccountIds : [];
  const ids = [];
  for (const value of raw) {
    const id = typeof value === 'string' ? value.trim() : value;
    if (isDisplayableAccountId(id) && !ids.includes(id)) ids.push(id);
  }
  const reported = response && Number.isInteger(response.reviewerAccountIdsMore) && response.reviewerAccountIdsMore > 0
    ? response.reviewerAccountIdsMore
    : 0;
  const shown = ids.slice(0, PEOPLE_DISPLAY_CAP);
  return { ids: shown, more: reported + (ids.length - shown.length) };
};

/** The reviewer of a decided receipt, or null when there is none to show. */
export const reviewOf = (receipt) => {
  const review = receipt && typeof receipt.review === 'object' && receipt.review ? receipt.review : null;
  if (!review || (review.status !== 'approved' && review.status !== 'declined')) return null;
  const decidedBy = typeof review.decidedBy === 'string' ? review.decidedBy.trim() : '';
  const note = typeof review.note === 'string' ? review.note.trim() : '';
  return {
    status: review.status,
    accountId: isDisplayableAccountId(decidedBy) ? decidedBy : null,
    rawReviewer: decidedBy || null,
    decidedAt: typeof review.decidedAt === 'string' && review.decidedAt ? review.decidedAt : null,
    note: note || null,
  };
};

/**
 * "How to fix" hints per receipt id from a listReceipts response (2.33.0). The server builds the hints from each
 * rejected receipt's stored schema errors (`summaries[].fixHints`); this only indexes them. Ignores malformed
 * entries, keeps at most 8 non-empty strings per receipt, and never throws.
 */
export const fixHintsById = (response) => {
  const out = Object.create(null);
  const summaries = Array.isArray(response?.summaries) ? response.summaries : [];
  for (const summary of summaries) {
    if (!summary || typeof summary.receiptId !== 'string' || !summary.receiptId) {
      continue;
    }
    const hints = Array.isArray(summary.fixHints)
      ? summary.fixHints.filter((hint) => typeof hint === 'string' && hint.trim()).slice(0, 8)
      : [];
    if (hints.length > 0) {
      out[summary.receiptId] = hints;
    }
  }
  return out;
};

/** Same cap as `review.note` in schemas/receipt.schema.json and src/core/decide-input.ts. */
export const MAX_DECISION_NOTE = 500;

/** Trim a decision note from the issue panel; returns undefined when blank. */
export const trimmedDecisionNote = (value) => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * Client-side length check for an optional decision note; the server re-checks strictly.
 * @param {unknown} value
 * @param {((key: string, vars?: Record<string, unknown>) => string) | null} [t]
 */
export const decisionNoteError = (value, t = null) => {
  const trimmed = trimmedDecisionNote(value);
  if (!trimmed || trimmed.length <= MAX_DECISION_NOTE) {
    return null;
  }
  if (typeof t === 'function') {
    return t('ui.panel.noteTooLong', { count: trimmed.length, max: MAX_DECISION_NOTE });
  }
  return `The note is ${trimmed.length} characters; the limit is ${MAX_DECISION_NOTE}.`;
};

/**
 * A list request (listReceipts / listProjectReceipts) failed. Once the panel or project page has
 * shown a list, a later reload (Apply/Clear filters, Refresh, a reload after Approve/Decline, or
 * a project batch change) that fails must not replace the whole page with the full-page error:
 * that would also throw away a typed decision note, the result of a decision, or unsaved policy
 * edits. In that case the failure is shown as a banner above the last loaded receipts. Only a
 * failure before anything was ever shown uses the full-page error. Pure, unit-tested.
 */
export const listFailureTarget = (loadedOnce) => (loadedOnce === true ? 'banner' : 'page');
