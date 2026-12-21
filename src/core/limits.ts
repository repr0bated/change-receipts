import { RATE_LIMIT_MAX_RECORDS, RATE_LIMIT_WINDOW_MS } from './constants';

export type RateWindow = {
  timestamps: number[];
};

export type RateDecision = {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  window: RateWindow;
};

export function storageKeyForRate(issueKey: string): string {
  return `rate:record:${issueKey}`;
}

export function assessRateLimit(
  window: RateWindow | undefined,
  now: number,
  options: { max?: number; windowMs?: number } = {},
): RateDecision {
  const max = options.max ?? RATE_LIMIT_MAX_RECORDS;
  const windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS;
  const timestamps = liveTimestamps(window, now, windowMs);
  if (timestamps.length >= max) {
    const oldest = Math.min(...timestamps);
    return {
      allowed: false,
      remaining: 0,
      retryAfterMs: Math.max(0, windowMs - (now - oldest)),
      window: { timestamps },
    };
  }
  return {
    allowed: true,
    remaining: max - timestamps.length - 1,
    retryAfterMs: 0,
    window: { timestamps: [...timestamps, now] },
  };
}

// Small clock skew between invocations is tolerated; stamps far in the future are treated as corrupt.
function liveTimestamps(window: RateWindow | undefined, now: number, windowMs: number): number[] {
  const raw = Array.isArray(window?.timestamps) ? window.timestamps : [];
  return raw.filter(
    (stamp): stamp is number =>
      typeof stamp === 'number' && Number.isFinite(stamp) && now - stamp < windowMs && stamp - now < windowMs,
  );
}

/** Read-only view of an issue's record-change budget. Never consumes a slot. */
export type RateLimitStatus = {
  limited: boolean;
  max: number;
  windowMinutes: number;
  used: number;
  remaining: number;
  retryAfterSeconds: number;
  /** ISO timestamp when the next slot frees up; null when a slot is free now. */
  retryAt: string | null;
};

export function rateLimitStatus(
  window: RateWindow | undefined,
  now: number,
  options: { max?: number; windowMs?: number } = {},
): RateLimitStatus {
  const max = options.max ?? RATE_LIMIT_MAX_RECORDS;
  const windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS;
  const timestamps = liveTimestamps(window, now, windowMs);
  const used = Math.min(timestamps.length, max);
  const limited = timestamps.length >= max;
  let retryAfterMs = 0;
  if (limited) {
    // The slot frees when enough of the oldest stamps leave the window to get back under max.
    const sorted = [...timestamps].sort((a, b) => a - b);
    const freeing = sorted[timestamps.length - max] ?? sorted[0] ?? now;
    retryAfterMs = Math.max(0, windowMs - (now - freeing));
  }
  const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
  return {
    limited,
    max,
    windowMinutes: Math.round(windowMs / 60_000),
    used,
    remaining: Math.max(0, max - timestamps.length),
    retryAfterSeconds,
    retryAt: limited ? new Date(now + retryAfterSeconds * 1000).toISOString() : null,
  };
}

/** "45 seconds", "1 minute", "2 minutes 5 seconds". */
export function formatRetryAfter(seconds: number): string {
  const total = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  const unit = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;
  if (minutes === 0) {
    return unit(rest, 'second');
  }
  return rest === 0 ? unit(minutes, 'minute') : `${unit(minutes, 'minute')} ${unit(rest, 'second')}`;
}

export function rateLimitMessage(issueKey: string, status: RateLimitStatus): string {
  if (status.limited) {
    const at = status.retryAt ? ` (at ${status.retryAt.slice(11, 19)} UTC)` : '';
    return (
      `Rate limit reached for ${issueKey}: ${status.used} of ${status.max} receipts were recorded in the last ` +
      `${status.windowMinutes} minutes. Nothing was stored and no comment was posted. ` +
      `Try again in ${formatRetryAfter(status.retryAfterSeconds)}${at}.`
    );
  }
  return `${status.remaining} of ${status.max} record attempts left for ${issueKey} in the current ${status.windowMinutes}-minute window.`;
}

const MAX_STRING = 4000;

export function payloadTooLarge(input: Record<string, unknown>): string | undefined {
  const keys = ['summary', 'description', 'reasons', 'note', 'query', 'issueKey'] as const;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.length > MAX_STRING) {
      return `${key} exceeds the ${MAX_STRING} character limit.`;
    }
  }
  const raw = JSON.stringify(input);
  if (raw.length > 20_000) {
    return 'The proposal payload is too large.';
  }
  return undefined;
}
