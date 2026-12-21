import type { Receipt, RiskPolicy } from '../generated/types';
import { resealReview } from './integrity';
import { DEFAULT_POLICY, meetsApprovalThreshold } from './policy';
import { validateReceipt } from './validate';

export type ReviewStatus = 'not_required' | 'pending' | 'approved' | 'declined';

export type Review = {
  status: ReviewStatus;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
};

export function requiresReview(riskLevel: string, policy: RiskPolicy = DEFAULT_POLICY): boolean {
  return meetsApprovalThreshold(riskLevel, policy);
}

export function initialReview(riskLevel: string, policy: RiskPolicy = DEFAULT_POLICY): Review {
  return { status: requiresReview(riskLevel, policy) ? 'pending' : 'not_required' };
}

export function reviewOf(receipt: Receipt): Review | undefined {
  const review = (receipt as Receipt & { review?: Review }).review;
  if (!review || typeof review !== 'object') {
    return undefined;
  }
  return review;
}

export type DecisionConflict = {
  /** `already_decided`: the same decision is already stored (idempotent, ok). `receipt_not_pending`: it cannot be decided. */
  code: 'already_decided' | 'receipt_not_pending';
  receiptId: string;
  /** `rejected` for a schema-rejected receipt; otherwise the stored review status. */
  currentStatus: ReviewStatus | 'rejected';
  decidedBy?: string;
  decidedAt?: string;
  message: string;
};

/**
 * Explain why a receipt cannot take this decision, or return undefined when it is a pending
 * accepted receipt. Pure and read-only: a double-click, a stale panel, or a Rovo retry gets a
 * stable code and the stored decision instead of a bare error, and nothing is written.
 */
export function decisionConflict(
  receipt: Receipt,
  status: 'approved' | 'declined',
  issueKey: string,
): DecisionConflict | undefined {
  const receiptId = receipt.receiptId;
  if (receipt.result !== 'accepted') {
    return {
      code: 'receipt_not_pending',
      receiptId,
      currentStatus: 'rejected',
      message: `Receipt ${receiptId} on ${issueKey} was rejected by schema validation, so there is nothing to approve or decline. Nothing was stored.`,
    };
  }
  const review = reviewOf(receipt);
  const current: ReviewStatus = review?.status ?? 'not_required';
  if (current === 'pending') {
    return undefined;
  }
  const who = review?.decidedBy ? ` by ${review.decidedBy}` : '';
  const when = review?.decidedAt ? ` at ${review.decidedAt}` : '';
  const base = { receiptId, currentStatus: current, ...(review?.decidedBy ? { decidedBy: review.decidedBy } : {}), ...(review?.decidedAt ? { decidedAt: review.decidedAt } : {}) };
  if (current === 'not_required') {
    return {
      code: 'receipt_not_pending',
      ...base,
      message: `Receipt ${receiptId} on ${issueKey} is below the approval threshold and does not need a decision. Nothing was stored.`,
    };
  }
  if (current === status) {
    return {
      code: 'already_decided',
      ...base,
      message: `Receipt ${receiptId} on ${issueKey} was already ${current}${who}${when}. Nothing new was stored or commented.`,
    };
  }
  return {
    code: 'receipt_not_pending',
    ...base,
    message: `Receipt ${receiptId} on ${issueKey} was already ${current}${who}${when}, so it cannot be ${status} now. Decisions are final. Nothing was stored.`,
  };
}

export function applyReview(
  receipt: Receipt,
  status: 'approved' | 'declined',
  options: { now?: () => string; decidedBy?: string; note?: string } = {},
): Receipt {
  const current = reviewOf(receipt);
  if (receipt.result !== 'accepted' || current?.status !== 'pending') {
    throw new Error('Only an accepted receipt that is pending review can be approved or declined.');
  }

  const review: Review = {
    status,
    decidedAt: (options.now ?? (() => new Date().toISOString()))(),
  };
  if (options.decidedBy) {
    review.decidedBy = options.decidedBy;
  }
  if (options.note && options.note.trim().length > 0) {
    review.note = options.note.trim();
  }

  const updated = resealReview({ ...receipt, review });
  const verified = validateReceipt(updated);
  if (!verified.ok) {
    throw new Error(`Reviewed receipt failed its own schema: ${verified.errors.join('; ')}`);
  }
  return verified.value;
}

export function replaceReceipt(existing: Receipt[], updated: Receipt): Receipt[] {
  return existing.map((receipt) => (receipt.receiptId === updated.receiptId ? updated : receipt));
}

export function newestFirst(receipts: Receipt[]): Receipt[] {
  return receipts.slice().reverse();
}
