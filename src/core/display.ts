import type { Receipt } from '../generated/types';
import { fixHintsForErrors } from './fix-hints';
import { reviewOf } from './review';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
}

export function formatConfidence(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  return `${Math.round(value * 100)}%`;
}

export function formatTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length < 16) {
    return typeof value === 'string' ? value : '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

export function riskAppearance(riskLevel: unknown): 'default' | 'inprogress' | 'moved' | 'removed' {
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
}

export type ReceiptSummary = {
  receiptId: string;
  result: string;
  timestamp: string;
  issueKey?: string;
  summary?: string;
  riskLevel?: string;
  confidence?: number;
  reasons: string[];
  errors: string[];
  /** Plain-language "how to fix" hints for a rejected receipt's errors (2.33.0); [] when there are none. */
  fixHints: string[];
  reviewStatus?: string;
};

export function summarizeReceipt(receipt: Receipt): ReceiptSummary {
  const input = asRecord(receipt.input);
  const event = asRecord(receipt.event);
  const reasons = stringList(event.reasons).length > 0 ? stringList(event.reasons) : stringList(input.reasons);
  const review = reviewOf(receipt);
  return {
    receiptId: receipt.receiptId,
    result: receipt.result,
    timestamp: receipt.timestamp,
    issueKey: typeof input.issueKey === 'string' ? input.issueKey : undefined,
    summary: typeof input.summary === 'string' ? input.summary : undefined,
    riskLevel: typeof input.riskLevel === 'string' ? input.riskLevel : undefined,
    confidence: typeof input.confidence === 'number' ? input.confidence : undefined,
    reasons,
    errors: stringList(receipt.errors),
    fixHints: receipt.result === 'rejected' ? fixHintsForErrors(receipt.errors, receipt.input) : [],
    reviewStatus: review?.status,
  };
}

export function receiptMessage(
  receipt: Receipt,
  extras: {
    deduplicated?: boolean;
    commentWritten?: boolean;
    storageWritten?: boolean;
    persistError?: string | null;
  } = {},
): string {
  const summary = summarizeReceipt(receipt);
  const lines = [
    extras.deduplicated
      ? `This proposal already has receipt ${summary.receiptId}. The existing receipt was returned and no new comment was added.`
      : `Receipt ${summary.receiptId} was ${summary.result}.`,
    `Time: ${summary.timestamp}`,
  ];
  if (summary.issueKey) {
    lines.push(`Issue: ${summary.issueKey}`);
  }
  if (summary.summary) {
    lines.push(`Summary: ${summary.summary}`);
  }
  if (summary.riskLevel) {
    lines.push(`Risk: ${summary.riskLevel}`);
  }
  if (typeof summary.confidence === 'number') {
    lines.push(`Confidence: ${summary.confidence} (${formatConfidence(summary.confidence)})`);
  }
  if (summary.reasons.length > 0) {
    lines.push(`Reasons: ${summary.reasons.join('; ')}`);
  }
  if (summary.errors.length > 0) {
    lines.push(`Errors: ${summary.errors.join('; ')}`);
  }
  if (summary.fixHints.length > 0) {
    lines.push(`How to fix: ${summary.fixHints.join(' ')}`);
  }
  if (summary.reviewStatus === 'pending') {
    lines.push(
      'Review: pending. A teammate must approve or decline this in the Change Receipts issue panel. The issue was not changed.',
    );
  } else if (summary.reviewStatus === 'approved') {
    lines.push('Review: approved.');
  } else if (summary.reviewStatus === 'declined') {
    lines.push('Review: declined.');
  } else if (summary.reviewStatus === 'not_required') {
    lines.push('Review: not required for this risk level.');
  }
  if (extras.persistError) {
    lines.push(`Persist: ${extras.persistError}`);
  } else if (!extras.deduplicated && (extras.commentWritten === false || extras.storageWritten === false)) {
    lines.push('Persist: the receipt may not have been fully written to storage or as a comment.');
  }
  return lines.join('\n');
}
