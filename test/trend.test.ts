import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { memoryStore } from '../src/core/storage.js';
import { TREND_DEFAULT_DAYS, TREND_MAX_DAYS, receiptTrend } from '../src/core/trend.js';

const NOW = Date.parse('2026-12-06T11:00:00Z');

function receipt(timestamp: unknown, result = 'accepted', status?: string) {
  return { id: `r-${String(timestamp)}-${result}`, timestamp, result, ...(status ? { review: { status } } : {}) } as never;
}

describe('receiptTrend', () => {
  it('defaults to the last 14 UTC days ending today with zero-filled buckets', () => {
    const trend = receiptTrend([], { now: NOW });
    assert.equal(trend.dayCount, TREND_DEFAULT_DAYS);
    assert.equal(trend.days.length, TREND_DEFAULT_DAYS);
    assert.equal(trend.to, '2026-12-06');
    assert.equal(trend.from, '2026-11-23');
    assert.equal(trend.total, 0);
    assert.equal(trend.peak, null);
    assert.equal(trend.timezone, 'UTC');
    assert.ok(trend.days.every((day) => day.total === 0));
  });

  it('counts per UTC day with accepted, rejected, and pending splits and a peak', () => {
    const trend = receiptTrend(
      [
        receipt('2026-12-05T23:59:59Z', 'accepted', 'pending'),
        receipt('2026-12-05T00:00:00Z', 'rejected'),
        receipt('2026-12-06T04:30:00-05:00', 'accepted', 'approved'), // 09:30 UTC on the 6th
        receipt('2026-12-01T12:00:00Z', 'accepted', 'not_required'),
      ],
      { now: NOW },
    );
    const byDate = Object.fromEntries(trend.days.map((day) => [day.date, day]));
    assert.deepEqual(byDate['2026-12-05'], { date: '2026-12-05', total: 2, accepted: 1, rejected: 1, pending: 1 });
    assert.equal(byDate['2026-12-06'].total, 1);
    assert.equal(byDate['2026-12-01'].total, 1);
    assert.equal(trend.total, 4);
    assert.deepEqual(trend.peak, { date: '2026-12-05', total: 2 });
    assert.match(trend.message, /4 receipts from 2026-11-23 to 2026-12-06/);
    assert.match(trend.message, /Busiest day: 2026-12-05 with 2/);
  });

  it('reports receipts outside the window and unreadable timestamps without counting them', () => {
    const trend = receiptTrend(
      [receipt('2026-10-01T00:00:00Z'), receipt('2027-01-01T00:00:00Z'), receipt('not a date'), receipt(undefined)],
      { now: NOW },
    );
    assert.equal(trend.total, 0);
    assert.equal(trend.outsideWindow, 2);
    assert.equal(trend.undated, 2);
    assert.match(trend.message, /2 receipts are outside this window/);
    assert.match(trend.message, /2 receipts have no readable timestamp/);
  });

  it('follows fromDate/toDate inclusively', () => {
    const trend = receiptTrend(
      [receipt('2026-12-01T00:00:00Z'), receipt('2026-12-03T23:59:59.999Z'), receipt('2026-12-04T00:00:00Z')],
      { now: NOW, fromDate: '2026-12-01', toDate: '2026-12-03' },
    );
    assert.equal(trend.from, '2026-12-01');
    assert.equal(trend.to, '2026-12-03');
    assert.equal(trend.dayCount, 3);
    assert.equal(trend.total, 2);
    assert.equal(trend.outsideWindow, 1);
    assert.equal(trend.clamped, false);
  });

  it('uses only fromDate up to today, or only toDate for the default span before it', () => {
    const fromOnly = receiptTrend([], { now: NOW, fromDate: '2026-12-04' });
    assert.equal(fromOnly.from, '2026-12-04');
    assert.equal(fromOnly.to, '2026-12-06');
    const toOnly = receiptTrend([], { now: NOW, toDate: '2026-06-30' });
    assert.equal(toOnly.to, '2026-06-30');
    assert.equal(toOnly.dayCount, TREND_DEFAULT_DAYS);
    const future = receiptTrend([], { now: NOW, fromDate: '2027-01-10' });
    assert.equal(future.from, '2027-01-10');
    assert.equal(future.dayCount, TREND_DEFAULT_DAYS);
  });

  it('caps long ranges to the most recent 31 days and says so', () => {
    const trend = receiptTrend([receipt('2026-01-15T00:00:00Z'), receipt('2026-12-20T00:00:00Z')], {
      now: NOW,
      fromDate: '2026-01-01',
      toDate: '2026-12-31',
    });
    assert.equal(trend.dayCount, TREND_MAX_DAYS);
    assert.equal(trend.to, '2026-12-31');
    assert.equal(trend.from, '2026-12-01');
    assert.equal(trend.clamped, true);
    assert.equal(trend.total, 1);
    assert.equal(trend.outsideWindow, 1);
    assert.match(trend.message, /cut to the most recent 31 days/);
  });

  it('does not mutate the receipts it reads', () => {
    const list = [receipt('2026-12-05T10:00:00Z', 'accepted', 'pending')];
    const before = JSON.stringify(list);
    receiptTrend(list, { now: NOW });
    assert.equal(JSON.stringify(list), before);
  });
});

describe('list-project-receipts trend', () => {
  // Receipts are seeded straight into the store so their timestamps are fixed.
  function seeded(seed: Record<string, unknown[]>, scanLimits?: { maxIssues?: number; pageSize?: number }) {
    const store = memoryStore();
    const writes: string[] = [];
    const app = createActions({
      store: {
        ...store,
        set: async (key: string, value: unknown) => {
          writes.push(key);
          return store.set(key, value);
        },
      },
      postComment: async () => ({ ok: true }),
      now: () => NOW,
      scanLimits,
    });
    return {
      app,
      writes,
      ready: Promise.all(Object.entries(seed).map(([key, value]) => store.set(key, value))),
    };
  }

  it('returns receipts-per-day counts for the project without writing anything', async () => {
    const { app, writes, ready } = seeded({
      'receipts:ENG-1': [receipt('2026-12-04T15:00:00Z', 'accepted', 'pending')],
      'receipts:ENG-2': [receipt('2026-12-06T09:00:00Z'), receipt('2026-12-06T10:00:00Z', 'rejected')],
    });
    await ready;
    const listed = await app.listProjectReceipts({ projectKey: 'ENG' });
    assert.deepEqual(writes, []);
    assert.equal(listed.ok, true);
    const trend = listed.trend as {
      to: string;
      total: number;
      partial: boolean;
      peak: { date: string; total: number };
      days: Array<{ date: string; total: number; pending: number; rejected: number }>;
    };
    assert.equal(trend.to, '2026-12-06');
    assert.equal(trend.total, 3);
    assert.equal(trend.partial, false);
    assert.deepEqual(trend.peak, { date: '2026-12-06', total: 2 });
    const dec4 = trend.days.find((day) => day.date === '2026-12-04');
    assert.equal(dec4?.total, 1);
    assert.equal(dec4?.pending, 1);
    assert.equal(trend.days.find((day) => day.date === '2026-12-06')?.rejected, 1);
  });

  it('follows the applied date filter and flags partial scans', async () => {
    const { app, ready } = seeded(
      {
        'receipts:ENG-1': [receipt('2026-12-02T12:00:00Z')],
        'receipts:ENG-2': [receipt('2026-12-02T13:00:00Z')],
      },
      { maxIssues: 1, pageSize: 1 },
    );
    await ready;
    const listed = await app.listProjectReceipts({ projectKey: 'ENG', fromDate: '2026-12-01', toDate: '2026-12-03' });
    assert.equal(listed.ok, true);
    assert.equal(listed.truncated, true);
    const trend = listed.trend as { from: string; to: string; dayCount: number; partial: boolean; total: number; message: string };
    assert.equal(trend.from, '2026-12-01');
    assert.equal(trend.to, '2026-12-03');
    assert.equal(trend.dayCount, 3);
    assert.equal(trend.total, 1);
    assert.equal(trend.partial, true);
    assert.match(trend.message, /Partial: counts cover only the issues scanned/);
  });

  it('returns no trend when the filter is invalid', async () => {
    const { app } = seeded({});
    const listed = await app.listProjectReceipts({ projectKey: 'ENG', fromDate: '2026-12-05', toDate: '2026-12-01' });
    assert.equal(listed.ok, false);
    assert.equal(listed.trend, undefined);
  });
});
