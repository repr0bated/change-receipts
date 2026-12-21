import type { Receipt } from '../generated/types';
import { quoteInput } from './issue-key';
import { reviewOf } from './review';

/** Same cap as `review.note` in schemas/receipt.schema.json. */
export const MAX_DECISION_NOTE = 500;
/** Shortest receipt id prefix accepted when it matches exactly one receipt on the issue. */
export const MIN_RECEIPT_ID_PREFIX = 8;
/** Most pending receipts listed back when a decision names no (or an unknown) receipt. */
export const MAX_PENDING_LISTED = 5;

export type PendingRef = { receiptId: string; summary: string; riskLevel: string | null; timestamp: string };

/** Trim, drop quotes/brackets/a leading `#`, and lower-case (receipt ids are UUIDs). */
export function normalizeReceiptId(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .trim()
    .replace(/^[\s"'`([{<#]+/, '')
    .replace(/[\s"'`)\]}>.,;:!?]+$/, '')
    .toLowerCase();
}

export type ReceiptMatch =
  | { kind: 'found'; receipt: Receipt; matchedBy: 'exact' | 'normalized' | 'prefix' }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' };

/**
 * Find the receipt a decision names. Exact id first, then case/quote-insensitive, then a unique prefix
 * of at least MIN_RECEIPT_ID_PREFIX characters. Never guesses between two receipts.
 */
export function matchReceipt(receipts: Receipt[], rawId: string): ReceiptMatch {
  const exact = receipts.find((receipt) => receipt.receiptId === rawId);
  if (exact) {
    return { kind: 'found', receipt: exact, matchedBy: 'exact' };
  }
  const wanted = normalizeReceiptId(rawId);
  if (!wanted) {
    return { kind: 'missing' };
  }
  const normalized = receipts.find((receipt) => receipt.receiptId.toLowerCase() === wanted);
  if (normalized) {
    return { kind: 'found', receipt: normalized, matchedBy: 'normalized' };
  }
  if (wanted.length < MIN_RECEIPT_ID_PREFIX) {
    return { kind: 'missing' };
  }
  const prefixed = receipts.filter((receipt) => receipt.receiptId.toLowerCase().startsWith(wanted));
  if (prefixed.length === 1) {
    return { kind: 'found', receipt: prefixed[0], matchedBy: 'prefix' };
  }
  if (prefixed.length > 1) {
    return { kind: 'ambiguous', candidates: prefixed.map((receipt) => receipt.receiptId) };
  }
  return { kind: 'missing' };
}

/** Newest pending receipts first, capped, with just enough detail for the user to pick one. */
export function pendingRefs(receipts: Receipt[], max = MAX_PENDING_LISTED): { pending: PendingRef[]; pendingCount: number } {
  const pending = receipts.filter((receipt) => receipt.result === 'accepted' && reviewOf(receipt)?.status === 'pending').reverse();
  return {
    pendingCount: pending.length,
    pending: pending.slice(0, max).map((receipt) => {
      const input = (receipt.input ?? {}) as { summary?: unknown };
      const event = (receipt as Receipt & { event?: { riskLevel?: unknown } }).event;
      return {
        receiptId: receipt.receiptId,
        summary: quoteInput(typeof input.summary === 'string' ? input.summary : ''),
        riskLevel: typeof event?.riskLevel === 'string' ? event.riskLevel : null,
        timestamp: receipt.timestamp,
      };
    }),
  };
}

export function pendingSentence(issueKey: string, refs: { pending: PendingRef[]; pendingCount: number }): string {
  if (refs.pendingCount === 0) {
    return `${issueKey} has no receipts pending a decision.`;
  }
  const listed = refs.pending.map((ref) => `${ref.receiptId} (${ref.riskLevel ?? 'unknown'} risk: ${ref.summary || 'no summary'})`).join('; ');
  const more = refs.pendingCount > refs.pending.length ? ` and ${refs.pendingCount - refs.pending.length} more` : '';
  return `Pending on ${issueKey}: ${listed}${more}. Ask the user which one to decide.`;
}

export type DecideInputProblem = { code: string; message: string; received?: string };

/** Why a decision word could not be read (call only when parseDecision returned undefined). */
export function decisionProblem(decision: unknown): DecideInputProblem {
  const sent = typeof decision === 'string' ? decision.trim() !== '' : decision != null;
  if (!sent) {
    return { code: 'missing_decision', message: 'No decision was sent. Send decision as approve or decline.' };
  }
  const received = quoteInput(decision);
  return { code: 'invalid_decision', received, message: `"${received}" is not a decision. Send decision as approve or decline.` };
}

export function noteProblem(note: unknown): DecideInputProblem | undefined {
  if (note == null) {
    return undefined;
  }
  if (typeof note !== 'string') {
    return { code: 'invalid_note', message: 'note must be text.' };
  }
  const length = note.trim().length;
  if (length > MAX_DECISION_NOTE) {
    return {
      code: 'note_too_long',
      message: `The note is ${length} characters; the limit is ${MAX_DECISION_NOTE}. Shorten it and try again. Nothing was stored.`,
    };
  }
  return undefined;
}
