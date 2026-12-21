import type { Receipt } from '../generated/types';
import { reviewOf } from './review';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/** Longest single caller-supplied value shown in a comment (summary, one reason, one error, risk). */
export const COMMENT_FIELD_MAX = 500;
/** Most reasons / errors listed in a comment; the rest are counted and stay in the receipt. */
export const COMMENT_MAX_ITEMS = 10;
/** Hard cap on the whole comment body; Jira rejects comment bodies over 32,767 characters. */
export const COMMENT_MAX_CHARS = 30_000;

/**
 * Collapse a caller-supplied value onto one line and cap its length.
 * Line breaks (including Unicode line/paragraph separators) would otherwise let a summary or
 * reason forge extra comment lines such as "Review: approved". The stored receipt keeps the
 * exact text; the comment is only a view of it.
 */
export function commentField(value: string, max = COMMENT_FIELD_MAX): string {
  const flat = value.replace(/[\s\u0085\u2028\u2029]+/gu, ' ').trim();
  if (flat.length <= max) {
    return flat;
  }
  return `${Array.from(flat).slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}

function commentList(items: string[]): string {
  const shown = items.slice(0, COMMENT_MAX_ITEMS).map((item) => commentField(item)).filter((item) => item.length > 0);
  const more = items.length - Math.min(items.length, COMMENT_MAX_ITEMS);
  return more > 0 ? `${shown.join('; ')} (+${more} more in the receipt)` : shown.join('; ');
}

/**
 * Plain-text body for the Jira receipt comment. Kept pure so tests can lock the shape.
 * Every caller-supplied value is flattened to one line and capped (see `commentField`), so a
 * comment always has exactly one line per label and stays under Jira's comment size limit.
 */
export function commentText(receipt: Receipt): string {
  const lines = [
    `Change receipt ${receipt.receiptId}`,
    `Result: ${receipt.result}`,
    `Schema: ${receipt.schemaVersion}`,
    `Time: ${receipt.timestamp}`,
  ];

  const input = asRecord(receipt.input);
  if (typeof input.summary === 'string') {
    lines.push(`Summary: ${commentField(input.summary)}`);
  }
  if (typeof input.riskLevel === 'string') {
    lines.push(`Risk: ${commentField(input.riskLevel, 40)}`);
  }
  if (typeof input.confidence === 'number') {
    lines.push(`Confidence: ${input.confidence}`);
  }
  if (receipt.result === 'rejected' && Array.isArray(receipt.errors)) {
    lines.push(`Errors: ${commentList(stringList(receipt.errors))}`);
  }

  const event = asRecord(receipt.event);
  const reasons = stringList(event.reasons).length > 0 ? stringList(event.reasons) : stringList(input.reasons);
  if (reasons.length > 0) {
    lines.push(`Reasons: ${commentList(reasons)}`);
  }

  const review = reviewOf(receipt);
  if (review?.status === 'pending') {
    lines.push('Review: pending — approve or decline this in the Change Receipts issue panel.');
  } else if (review?.status === 'approved') {
    lines.push(`Review: approved${review.decidedAt ? ` at ${review.decidedAt}` : ''}.`);
    if (typeof review.note === 'string' && review.note.trim().length > 0) {
      lines.push(`Review note: ${commentField(review.note)}`);
    }
  } else if (review?.status === 'declined') {
    lines.push(`Review: declined${review.decidedAt ? ` at ${review.decidedAt}` : ''}.`);
    if (typeof review.note === 'string' && review.note.trim().length > 0) {
      lines.push(`Review note: ${commentField(review.note)}`);
    }
  } else if (review?.status === 'not_required') {
    lines.push('Review: not required.');
  }

  const text = lines.join('\n');
  return text.length <= COMMENT_MAX_CHARS ? text : `${text.slice(0, COMMENT_MAX_CHARS - 1)}…`;
}

/**
 * Strip ASCII control characters that are illegal in ADF text nodes.
 * Caller-supplied Unicode (including non-English text) is preserved.
 */
export function sanitizeAdfText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').normalize('NFC');
}

export function commentAdfFromText(text: string): { type: 'doc'; version: 1; content: object[] } {
  const lines = text.split('\n').map(sanitizeAdfText).filter((line) => line.length > 0);
  const content = lines.map((line) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: line }],
  }));
  return {
    type: 'doc',
    version: 1,
    content: content.length > 0 ? content : [{ type: 'paragraph', content: [{ type: 'text', text: sanitizeAdfText(text) || ' ' }] }],
  };
}
