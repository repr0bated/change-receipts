import type { Receipt, ReceiptFilter } from '../generated/types';
import { reviewOf } from './review';
import { validateReceiptFilterDoc } from './validate';

export type { ReceiptFilter };

/** Raw filter inputs as they arrive from Rovo actions, MCP tools, or the UI Kit panels. */
export type FilterInput = {
  riskLevel?: unknown;
  result?: unknown;
  reviewStatus?: unknown;
  decidedBy?: unknown;
  query?: unknown;
  fromDate?: unknown;
  toDate?: unknown;
};

export type FilterParse =
  | { ok: true; filter: ReceiptFilter; errors: [] }
  | { ok: false; filter: ReceiptFilter; errors: string[] };

export const FILTER_FIELDS = ['riskLevel', 'result', 'reviewStatus', 'decidedBy', 'query', 'fromDate', 'toDate'] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2})))?$/;
const DATE_HINT =
  'Use YYYY-MM-DD (a UTC day) or an ISO 8601 date-time with Z or an offset, for example 2026-12-01 or 2026-12-01T09:30:00Z.';

/**
 * Strictly parse a filter date to epoch milliseconds. Date-only values cover a whole UTC day:
 * `start` gives 00:00:00.000, `end` gives 23:59:59.999. Rejects impossible calendar dates
 * (2026-02-30), out-of-range times, and date-times without a time zone.
 */
export function parseDateBound(value: string, edge: 'start' | 'end'): number | undefined {
  const match = DATE_RE.exec(value);
  if (!match) {
    return undefined;
  }
  const [, y, mo, d, hh, mi, ss, ms, zone, sign, oh, om] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return undefined;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) {
    return undefined;
  }
  const dayStart = Date.UTC(year, month - 1, day);
  if (hh === undefined) {
    return edge === 'start' ? dayStart : dayStart + DAY_MS - 1;
  }
  const hour = Number(hh);
  const minute = Number(mi);
  const second = ss === undefined ? 0 : Number(ss);
  const millis = ms === undefined ? 0 : Number(ms.padEnd(3, '0'));
  if (hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const offH = Number(oh);
    const offM = Number(om);
    if (offH > 14 || offM > 59) {
      return undefined;
    }
    offsetMinutes = (sign === '-' ? -1 : 1) * (offH * 60 + offM);
  }
  return dayStart + ((hour * 60 + minute) * 60 + second) * 1000 + millis - offsetMinutes * 60 * 1000;
}

type Bounds = { from?: number; to?: number };

function boundsOf(filter: ReceiptFilter): Bounds {
  return {
    from: filter.fromDate ? parseDateBound(filter.fromDate, 'start') : undefined,
    to: filter.toDate ? parseDateBound(filter.toDate, 'end') : undefined,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function haystack(receipt: Receipt): string {
  const input = asRecord(receipt.input);
  const event = asRecord(receipt.event);
  const review = reviewOf(receipt);
  const parts = [
    receipt.receiptId,
    receipt.result,
    receipt.timestamp,
    typeof input.issueKey === 'string' ? input.issueKey : '',
    typeof input.summary === 'string' ? input.summary : '',
    typeof input.description === 'string' ? input.description : '',
    typeof input.riskLevel === 'string' ? input.riskLevel : '',
    Array.isArray(event.reasons) ? event.reasons.join(' ') : '',
    Array.isArray(input.reasons) ? input.reasons.join(' ') : '',
    Array.isArray(receipt.errors) ? receipt.errors.join(' ') : '',
    review?.status ?? '',
    review?.decidedBy ?? '',
    review?.note ?? '',
  ];
  return parts.join(' ').toLowerCase();
}

function riskOf(receipt: Receipt): string | undefined {
  const event = asRecord(receipt.event);
  const input = asRecord(receipt.input);
  if (typeof event.riskLevel === 'string') {
    return event.riskLevel;
  }
  if (typeof input.riskLevel === 'string') {
    return input.riskLevel;
  }
  return undefined;
}

function matchesWithBounds(receipt: Receipt, filter: ReceiptFilter, bounds: Bounds): boolean {
  if (filter.result && receipt.result !== filter.result) {
    return false;
  }
  if (filter.riskLevel && riskOf(receipt) !== filter.riskLevel) {
    return false;
  }
  if (filter.reviewStatus) {
    const status = reviewOf(receipt)?.status;
    if (status !== filter.reviewStatus) {
      return false;
    }
  }
  if (filter.decidedBy) {
    const decidedBy = reviewOf(receipt)?.decidedBy ?? '';
    if (!decidedBy.toLowerCase().includes(filter.decidedBy.trim().toLowerCase())) {
      return false;
    }
  }
  if (bounds.from !== undefined || bounds.to !== undefined) {
    const at = typeof receipt.timestamp === 'string' ? Date.parse(receipt.timestamp) : Number.NaN;
    if (!Number.isFinite(at)) {
      return false;
    }
    if (bounds.from !== undefined && at < bounds.from) {
      return false;
    }
    if (bounds.to !== undefined && at > bounds.to) {
      return false;
    }
  }
  if (filter.query && filter.query.trim()) {
    if (!haystack(receipt).includes(filter.query.trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function matchesFilter(receipt: Receipt, filter: ReceiptFilter = {}): boolean {
  return matchesWithBounds(receipt, filter, boundsOf(filter));
}

export function filterReceipts(receipts: Receipt[], filter: ReceiptFilter = {}): Receipt[] {
  const bounds = boundsOf(filter);
  return receipts.filter((receipt) => matchesWithBounds(receipt, filter, bounds));
}

const BLANK = new Set(['', 'any', 'all']);

function cleanString(value: unknown, lower: boolean): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (BLANK.has(trimmed.toLowerCase())) {
    return undefined;
  }
  return lower ? trimmed.toLowerCase() : trimmed;
}

/** Drop undefined keys so the filter object is stable for storage and comparison. */
export function compactFilter(filter: ReceiptFilter): ReceiptFilter {
  const out: Record<string, string> = {};
  for (const field of FILTER_FIELDS) {
    const value = filter[field];
    if (typeof value === 'string' && value.length > 0) {
      out[field] = value;
    }
  }
  return out as ReceiptFilter;
}

/**
 * Shape raw filter inputs and check them against `schemas/receipt-filter.schema.json`.
 * Light coercion only: trim, treat blank/any/all as unset, lowercase enum fields, and accept
 * "not required" for not_required. Dates are validated strictly and fromDate must not be after toDate.
 */
export function parseFilterInput(input: FilterInput = {}): FilterParse {
  const reviewStatus = cleanString(input.reviewStatus, true)?.replace(/[\s-]+/g, '_');
  const draft: ReceiptFilter = compactFilter({
    riskLevel: cleanString(input.riskLevel, true) as ReceiptFilter['riskLevel'],
    result: cleanString(input.result, true) as ReceiptFilter['result'],
    reviewStatus: reviewStatus as ReceiptFilter['reviewStatus'],
    decidedBy: cleanString(input.decidedBy, false),
    query: cleanString(input.query, false),
    fromDate: cleanString(input.fromDate, false),
    toDate: cleanString(input.toDate, false),
  });

  const errors: string[] = [];
  const badDates = new Set<string>();
  const from = draft.fromDate !== undefined ? parseDateBound(draft.fromDate, 'start') : undefined;
  const to = draft.toDate !== undefined ? parseDateBound(draft.toDate, 'end') : undefined;
  if (draft.fromDate !== undefined && from === undefined) {
    badDates.add('/fromDate');
    errors.push(`fromDate "${draft.fromDate.slice(0, 40)}" is not a valid date. ${DATE_HINT}`);
  }
  if (draft.toDate !== undefined && to === undefined) {
    badDates.add('/toDate');
    errors.push(`toDate "${draft.toDate.slice(0, 40)}" is not a valid date. ${DATE_HINT}`);
  }
  if (from !== undefined && to !== undefined && from > to) {
    errors.push(`fromDate (${draft.fromDate}) is after toDate (${draft.toDate}). Swap them or widen the range.`);
  }

  const checked = validateReceiptFilterDoc(draft);
  if (!checked.ok) {
    for (const message of checked.errors) {
      const path = message.split(' ')[0] ?? '';
      if (!badDates.has(path)) {
        errors.push(`Filter ${message}`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, filter: draft, errors };
  }
  return { ok: true, filter: draft, errors: [] };
}

/** Lenient form kept for callers that only need the shaped filter (invalid fields are dropped). */
/** Words that mean "the caller" in a reviewer filter (case-insensitive, after trimming). */
export const SELF_REVIEWER_TOKENS = ['me', '@me', 'myself', 'mine', 'current user', 'currentuser', 'currentuser()'] as const;

export function isSelfReviewerToken(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return (SELF_REVIEWER_TOKENS as readonly string[]).includes(normalized);
}

export type SelfReviewerResolution =
  | { ok: true; input: FilterInput; resolvedSelf: boolean }
  | { ok: false; error: string };

/**
 * Replace a decidedBy of "me" (or @me, myself, currentUser()) with the caller's account id.
 * The account id must come from the Forge invocation or resolver context, never from the payload,
 * so a caller can only ever ask for their own decisions this way. Without a signed-in caller the
 * filter is refused rather than silently dropped, so "my approvals" is never shown as everyone's.
 */
export function resolveSelfReviewer(input: FilterInput, callerAccountId: string | undefined): SelfReviewerResolution {
  if (!isSelfReviewerToken(input.decidedBy)) {
    return { ok: true, input, resolvedSelf: false };
  }
  if (!callerAccountId) {
    return {
      ok: false,
      error: `decidedBy "me" needs a signed-in caller, and none was found. Give the reviewer's Atlassian account id instead.`,
    };
  }
  return { ok: true, input: { ...input, decidedBy: callerAccountId }, resolvedSelf: true };
}

export function parseFilter(input: FilterInput = {}): ReceiptFilter {
  const parsed = parseFilterInput(input);
  if (parsed.ok) {
    return parsed.filter;
  }
  const kept: Record<string, string> = {};
  for (const field of FILTER_FIELDS) {
    const value = parsed.filter[field];
    if (value === undefined) {
      continue;
    }
    if (parseFilterInput({ [field]: value }).ok) {
      kept[field] = value;
    }
  }
  const lenient = kept as ReceiptFilter;
  const parsedKept = parseFilterInput(lenient);
  if (!parsedKept.ok) {
    delete lenient.fromDate;
    delete lenient.toDate;
  }
  return lenient;
}

/** True when two filters select the same receipts (field-by-field after compaction). */
export function sameFilter(a: ReceiptFilter, b: ReceiptFilter): boolean {
  const left = compactFilter(a);
  const right = compactFilter(b);
  return FILTER_FIELDS.every((field) => left[field] === right[field]);
}
