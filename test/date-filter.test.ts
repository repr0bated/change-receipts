import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Receipt } from '../src/generated/types.js';
import { receiptFilterSchema } from '../src/generated/schemas.js';
import { filterReceipts, parseDateBound, parseFilter, parseFilterInput, sameFilter } from '../src/core/filter.js';
import { applyReview } from '../src/core/review.js';

function receipt(id: string, timestamp: string, decidedBy?: string): Receipt {
  const base = {
    receiptId: id,
    schemaVersion: 'change-proposal/v1',
    result: 'accepted',
    timestamp,
    input: { issueKey: 'ENG-1', summary: `Change ${id}`, riskLevel: 'high', confidence: 0.5, reasons: ['r'] },
    event: { riskLevel: 'high', confidence: 0.5, reasons: ['r'] },
    review: { status: 'pending' },
  } as unknown as Receipt;
  return decidedBy ? applyReview(base, 'approved', { decidedBy, now: () => timestamp }) : base;
}

const nov30 = receipt('a', '2026-11-30T23:59:59.999Z');
const dec1 = receipt('b', '2026-12-01T00:00:00.000Z', '557058:alice-1');
const dec1late = receipt('c', '2026-12-01T23:59:59.999Z', '557058:bob-2');
const dec2 = receipt('d', '2026-12-02T00:00:00.000Z');
const all = [nov30, dec1, dec1late, dec2];

describe('parseDateBound', () => {
  it('maps date-only values to the start or end of the UTC day', () => {
    assert.equal(parseDateBound('2026-12-01', 'start'), Date.parse('2026-12-01T00:00:00.000Z'));
    assert.equal(parseDateBound('2026-12-01', 'end'), Date.parse('2026-12-01T23:59:59.999Z'));
  });

  it('accepts ISO date-times with Z or an offset, including leap days', () => {
    assert.equal(parseDateBound('2026-12-01T09:30Z', 'start'), Date.parse('2026-12-01T09:30:00Z'));
    assert.equal(parseDateBound('2026-12-01T09:30:00.5-05:00', 'start'), Date.parse('2026-12-01T14:30:00.500Z'));
    assert.equal(parseDateBound('2028-02-29', 'start'), Date.parse('2028-02-29T00:00:00Z'));
  });

  it('rejects impossible dates, bad times, and date-times without a zone', () => {
    for (const bad of [
      '2026-02-29',
      '2026-02-30',
      '2026-13-01',
      '2026-00-10',
      '2026-12-32',
      '2026-12-01T24:00Z',
      '2026-12-01T10:60Z',
      '2026-12-01T10:00',
      '2026-12-01T10:00+15:00',
      '12/01/2026',
      'yesterday',
      '2026-12-1',
      ' 2026-12-01x',
    ]) {
      assert.equal(parseDateBound(bad, 'start'), undefined, bad);
    }
  });
});

describe('date range and reviewer filters', () => {
  it('keeps receipts inside an inclusive UTC date range', () => {
    const ids = (filter: Parameters<typeof filterReceipts>[1]) => filterReceipts(all, filter).map((r) => r.receiptId);
    assert.deepEqual(ids({ fromDate: '2026-12-01', toDate: '2026-12-01' }), ['b', 'c']);
    assert.deepEqual(ids({ fromDate: '2026-12-01' }), ['b', 'c', 'd']);
    assert.deepEqual(ids({ toDate: '2026-11-30' }), ['a']);
    assert.deepEqual(ids({ fromDate: '2026-12-01T12:00:00Z' }), ['c', 'd']);
    assert.deepEqual(ids({ toDate: '2026-11-30T18:59:59.999-05:00' }), ['a']);
  });

  it('excludes receipts with unreadable timestamps only when a date filter is set', () => {
    const broken = receipt('x', 'not-a-date');
    assert.equal(filterReceipts([broken], {}).length, 1);
    assert.equal(filterReceipts([broken], { fromDate: '2026-01-01' }).length, 0);
  });

  it('matches the reviewer case-insensitively on part of the account id and combines with dates', () => {
    assert.deepEqual(filterReceipts(all, { decidedBy: 'ALICE' }).map((r) => r.receiptId), ['b']);
    assert.deepEqual(
      filterReceipts(all, { decidedBy: '557058', fromDate: '2026-12-01T12:00Z' }).map((r) => r.receiptId),
      ['c'],
    );
  });
});

describe('parseFilterInput', () => {
  it('shapes inputs: trims, lowercases enums, accepts "not required", drops any/all', () => {
    const parsed = parseFilterInput({
      riskLevel: ' HIGH ',
      result: 'all',
      reviewStatus: 'Not Required',
      decidedBy: ' acc-1 ',
      fromDate: '2026-12-01',
      toDate: ' 2026-12-05 ',
      query: 42,
    });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.filter, {
      riskLevel: 'high',
      reviewStatus: 'not_required',
      decidedBy: 'acc-1',
      fromDate: '2026-12-01',
      toDate: '2026-12-05',
    });
  });

  it('rejects fromDate after toDate with a clear message', () => {
    const parsed = parseFilterInput({ fromDate: '2026-12-10', toDate: '2026-12-01' });
    assert.equal(parsed.ok, false);
    assert.deepEqual(parsed.errors, ['fromDate (2026-12-10) is after toDate (2026-12-01). Swap them or widen the range.']);
  });

  it('allows the same day for from and to, and a from date-time later on the to day', () => {
    assert.equal(parseFilterInput({ fromDate: '2026-12-01', toDate: '2026-12-01' }).ok, true);
    assert.equal(parseFilterInput({ fromDate: '2026-12-01T22:00Z', toDate: '2026-12-01' }).ok, true);
    assert.equal(parseFilterInput({ fromDate: '2026-12-02T00:00Z', toDate: '2026-12-01' }).ok, false);
  });

  it('reports invalid dates once each, with an example of the accepted format', () => {
    const parsed = parseFilterInput({ fromDate: '2026-02-30', toDate: 'tomorrow' });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.errors.length, 2);
    assert.match(parsed.errors[0] ?? '', /^fromDate "2026-02-30" is not a valid date\. Use YYYY-MM-DD/);
    assert.match(parsed.errors[1] ?? '', /^toDate "tomorrow" is not a valid date/);
  });

  it('rejects unknown enum values and over-long text through the JSON Schema', () => {
    const parsed = parseFilterInput({ riskLevel: 'extreme', query: 'x'.repeat(201) });
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some((e) => /^Filter \/riskLevel must be equal to one of the allowed values/.test(e)));
    assert.ok(parsed.errors.some((e) => /^Filter \/query must NOT have more than 200 characters/.test(e)));
  });

  it('lenient parseFilter keeps the valid fields and drops an inverted date range', () => {
    assert.deepEqual(parseFilter({ riskLevel: 'extreme', result: 'accepted' }), { result: 'accepted' });
    assert.deepEqual(parseFilter({ fromDate: '2026-12-10', toDate: '2026-12-01', query: 'q' }), { query: 'q' });
  });

  it('compares filters field by field', () => {
    assert.equal(sameFilter({ riskLevel: 'low' }, { riskLevel: 'low', query: undefined }), true);
    assert.equal(sameFilter({ riskLevel: 'low' }, { riskLevel: 'low', fromDate: '2026-12-01' }), false);
  });

  it('is backed by the receipt-filter JSON Schema with date fields', () => {
    assert.equal(receiptFilterSchema.title, 'ReceiptFilter');
    assert.equal(receiptFilterSchema.additionalProperties, false);
    assert.ok('fromDate' in receiptFilterSchema.properties && 'toDate' in receiptFilterSchema.properties);
  });
});
