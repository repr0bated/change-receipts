import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assessRateLimit,
  formatRetryAfter,
  payloadTooLarge,
  rateLimitMessage,
  rateLimitStatus,
  storageKeyForRate,
} from '../src/core/limits.js';

describe('assessRateLimit', () => {
  it('allows up to the max and then rejects until the window passes', () => {
    const now = 1_000_000;
    let decision = assessRateLimit({ timestamps: [] }, now, { max: 2, windowMs: 1000 });
    assert.equal(decision.allowed, true);
    decision = assessRateLimit(decision.window, now + 10, { max: 2, windowMs: 1000 });
    assert.equal(decision.allowed, true);
    decision = assessRateLimit(decision.window, now + 20, { max: 2, windowMs: 1000 });
    assert.equal(decision.allowed, false);
    assert.ok(decision.retryAfterMs > 0);
    decision = assessRateLimit(decision.window, now + 1010, { max: 2, windowMs: 1000 });
    assert.equal(decision.allowed, true);
  });
});

describe('payloadTooLarge', () => {
  it('rejects a field over the hard cap', () => {
    assert.equal(payloadTooLarge({ summary: 'ok' }), undefined);
    assert.match(payloadTooLarge({ summary: 'x'.repeat(4001) }) ?? '', /summary exceeds/);
  });
});

describe('storageKeyForRate', () => {
  it('namespaces the rate window by issue key', () => {
    assert.equal(storageKeyForRate('ENG-42'), 'rate:record:ENG-42');
  });
});

describe('rateLimitStatus (P1.6 rate-limit UX)', () => {
  const windowMs = 10 * 60 * 1000;
  const now = 50_000_000;

  it('reports a fresh issue as unlimited without consuming a slot', () => {
    const status = rateLimitStatus(undefined, now);
    assert.deepEqual(status, {
      limited: false,
      max: 10,
      windowMinutes: 10,
      used: 0,
      remaining: 10,
      retryAfterSeconds: 0,
      retryAt: null,
    });
  });

  it('counts only stamps inside the window and ignores corrupt entries', () => {
    const timestamps = [now - windowMs - 1, now - 1000, now - 2000, Number.NaN, 'x' as unknown as number, now + windowMs * 5];
    const status = rateLimitStatus({ timestamps }, now);
    assert.equal(status.used, 2);
    assert.equal(status.remaining, 8);
    assert.equal(status.limited, false);
  });

  it('gives the exact wait until the oldest counted stamp leaves the window', () => {
    const timestamps = Array.from({ length: 10 }, (_, index) => now - 60_000 + index);
    const status = rateLimitStatus({ timestamps }, now);
    assert.equal(status.limited, true);
    assert.equal(status.remaining, 0);
    assert.equal(status.retryAfterSeconds, 540);
    assert.equal(status.retryAt, new Date(now + 540_000).toISOString());
    const decision = assessRateLimit({ timestamps }, now);
    assert.equal(decision.allowed, false);
    assert.equal(Math.ceil(decision.retryAfterMs / 1000), status.retryAfterSeconds);
  });

  it('waits for enough stamps to expire when the stored window is over the max', () => {
    const timestamps = [now - 500_000, now - 400_000, now - 300_000];
    const status = rateLimitStatus({ timestamps }, now, { max: 2, windowMs });
    assert.equal(status.limited, true);
    assert.equal(status.retryAfterSeconds, 200);
  });
});

describe('formatRetryAfter and rateLimitMessage', () => {
  it('formats seconds and minutes for people', () => {
    assert.equal(formatRetryAfter(1), '1 second');
    assert.equal(formatRetryAfter(45), '45 seconds');
    assert.equal(formatRetryAfter(60), '1 minute');
    assert.equal(formatRetryAfter(125.2), '2 minutes 6 seconds');
    assert.equal(formatRetryAfter(-3), '0 seconds');
  });

  it('says nothing was stored and when to retry', () => {
    const now = Date.UTC(2026, 11, 5, 23, 0, 0);
    const timestamps = Array.from({ length: 10 }, () => now - 30_000);
    const message = rateLimitMessage('ENG-42', rateLimitStatus({ timestamps }, now));
    assert.match(message, /Rate limit reached for ENG-42: 10 of 10/);
    assert.match(message, /Nothing was stored and no comment was posted/);
    assert.match(message, /Try again in 9 minutes 30 seconds \(at 23:09:30 UTC\)/);
    const open = rateLimitMessage('ENG-42', rateLimitStatus({ timestamps: [now - 1] }, now));
    assert.equal(open, '9 of 10 record attempts left for ENG-42 in the current 10-minute window.');
  });
});
