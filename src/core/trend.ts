import type { Receipt } from '../generated/types';
import { parseDateBound } from './filter';
import { reviewOf } from './review';

/** Default trend window when no date range is set: the last 14 UTC days, including today. */
export const TREND_DEFAULT_DAYS = 14;
/** Hard cap on the number of day buckets returned, whatever range is requested. */
export const TREND_MAX_DAYS = 31;

const DAY_MS = 24 * 60 * 60 * 1000;

export type TrendDay = {
  date: string;
  total: number;
  accepted: number;
  rejected: number;
  pending: number;
};

export type ReceiptTrend = {
  timezone: 'UTC';
  from: string;
  to: string;
  dayCount: number;
  days: TrendDay[];
  /** Receipts counted inside the window. */
  total: number;
  /** Busiest day in the window (earliest wins on ties), or null when the window is empty. */
  peak: { date: string; total: number } | null;
  /** Receipts in the input that fall outside the window (before or after). */
  outsideWindow: number;
  /** Receipts whose timestamp could not be parsed. */
  undated: number;
  /** True when the requested range was longer than TREND_MAX_DAYS and was cut to the most recent days. */
  clamped: boolean;
  message: string;
};

export type TrendOptions = {
  now: number;
  fromDate?: string;
  toDate?: string;
  defaultDays?: number;
  maxDays?: number;
};

function dayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Receipts-per-day counts (UTC) for an already-filtered list of receipts. Pure: reads only the
 * receipts passed in, never storage. The window follows fromDate/toDate when given (already
 * validated by the filter layer), otherwise the last `defaultDays` days ending today, and is
 * never longer than `maxDays` buckets.
 */
export function receiptTrend(receipts: Receipt[], options: TrendOptions): ReceiptTrend {
  const maxDays = Math.max(1, Math.floor(options.maxDays ?? TREND_MAX_DAYS));
  const defaultDays = Math.min(maxDays, Math.max(1, Math.floor(options.defaultDays ?? TREND_DEFAULT_DAYS)));
  const fromBound = options.fromDate ? parseDateBound(options.fromDate, 'start') : undefined;
  const toBound = options.toDate ? parseDateBound(options.toDate, 'end') : undefined;

  let end = dayStart(toBound ?? options.now);
  let start = fromBound !== undefined ? dayStart(fromBound) : end - (defaultDays - 1) * DAY_MS;
  if (toBound === undefined && fromBound !== undefined && start > end) {
    // A from date in the future with no end: show the default span starting there.
    end = start + (defaultDays - 1) * DAY_MS;
  }
  if (start > end) {
    start = end;
  }
  let clamped = false;
  if ((end - start) / DAY_MS + 1 > maxDays) {
    start = end - (maxDays - 1) * DAY_MS;
    clamped = true;
  }

  const dayCount = Math.round((end - start) / DAY_MS) + 1;
  const days: TrendDay[] = [];
  for (let index = 0; index < dayCount; index += 1) {
    days.push({ date: isoDay(start + index * DAY_MS), total: 0, accepted: 0, rejected: 0, pending: 0 });
  }

  let outsideWindow = 0;
  let undated = 0;
  let total = 0;
  for (const receipt of receipts) {
    const at = typeof receipt.timestamp === 'string' ? Date.parse(receipt.timestamp) : Number.NaN;
    if (!Number.isFinite(at)) {
      undated += 1;
      continue;
    }
    const index = Math.floor((dayStart(at) - start) / DAY_MS);
    if (index < 0 || index >= dayCount) {
      outsideWindow += 1;
      continue;
    }
    const bucket = days[index];
    bucket.total += 1;
    total += 1;
    if (receipt.result === 'accepted') {
      bucket.accepted += 1;
    } else {
      bucket.rejected += 1;
    }
    if (reviewOf(receipt)?.status === 'pending') {
      bucket.pending += 1;
    }
  }

  let peak: { date: string; total: number } | null = null;
  for (const day of days) {
    if (day.total > 0 && (!peak || day.total > peak.total)) {
      peak = { date: day.date, total: day.total };
    }
  }

  const from = days[0].date;
  const to = days[days.length - 1].date;
  const parts = [
    `${total} receipt${total === 1 ? '' : 's'} from ${from} to ${to} (UTC, ${dayCount} day${dayCount === 1 ? '' : 's'}).`,
  ];
  if (peak) {
    parts.push(`Busiest day: ${peak.date} with ${peak.total}.`);
  }
  if (clamped) {
    parts.push(`Range cut to the most recent ${maxDays} days.`);
  }
  if (outsideWindow > 0) {
    parts.push(`${outsideWindow} receipt${outsideWindow === 1 ? ' is' : 's are'} outside this window.`);
  }
  if (undated > 0) {
    parts.push(`${undated} receipt${undated === 1 ? ' has' : 's have'} no readable timestamp.`);
  }

  return {
    timezone: 'UTC',
    from,
    to,
    dayCount,
    days,
    total,
    peak,
    outsideWindow,
    undated,
    clamped,
    message: parts.join(' '),
  };
}
