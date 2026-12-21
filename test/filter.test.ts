import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterReceipts, parseFilter } from '../src/core/filter.js';
import { createReceipt } from '../src/core/receipt.js';
import { applyReview } from '../src/core/review.js';

const now = () => '2026-12-05T08:00:00.000Z';
const high = createReceipt(
  {
    issueKey: 'ENG-42',
    summary: 'Rotate the staging API token',
    riskLevel: 'high',
    confidence: 0.8,
    reasons: ['The token is shared'],
  },
  { now, id: () => 'high-1' },
);
const low = createReceipt(
  {
    issueKey: 'ENG-42',
    summary: 'Add a diagnostic label',
    riskLevel: 'low',
    confidence: 0.9,
    reasons: ['The label is informational only'],
  },
  { now, id: () => 'low-1' },
);
const rejected = createReceipt({ issueKey: 'bad' }, { now, id: () => 'bad-1' });
const approved = applyReview(high, 'approved', { now, decidedBy: 'user-99' });

describe('filterReceipts', () => {
  const all = [approved, low, rejected];

  it('filters by risk, result, review status, and reviewer', () => {
    assert.equal(filterReceipts(all, { riskLevel: 'low' }).length, 1);
    assert.equal(filterReceipts(all, { result: 'rejected' })[0]?.receiptId, 'bad-1');
    assert.equal(filterReceipts(all, { reviewStatus: 'approved' })[0]?.receiptId, 'high-1');
    assert.equal(filterReceipts(all, { decidedBy: 'user-99' })[0]?.receiptId, 'high-1');
    assert.equal(filterReceipts(all, { decidedBy: 'nobody' }).length, 0);
  });

  it('searches summary, reasons, and receipt id', () => {
    const hits = filterReceipts(all, { query: 'staging API' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.receiptId, 'high-1');
    assert.equal(filterReceipts(all, { query: 'low-1' })[0]?.receiptId, 'low-1');
  });
});

describe('parseFilter', () => {
  it('treats any and blank as no filter', () => {
    assert.deepEqual(parseFilter({ riskLevel: 'any', result: '  ', query: 'token' }), { query: 'token' });
  });
});
