import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findDuplicateReceipt, proposalFingerprint } from '../src/core/fingerprint.js';
import { createReceipt } from '../src/core/receipt.js';
import { applyReview } from '../src/core/review.js';

const now = () => '2026-12-01T15:00:00.000Z';
const proposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared'],
};

describe('proposalFingerprint', () => {
  it('is stable for the same proposal fields and changes when a field changes', () => {
    const first = proposalFingerprint(proposal);
    const second = proposalFingerprint({ ...proposal, reasons: ['The token is shared'] });
    const changed = proposalFingerprint({ ...proposal, summary: 'Something else' });
    assert.equal(first, second);
    assert.notEqual(first, changed);
  });
});

describe('findDuplicateReceipt', () => {
  it('returns the existing accepted receipt for the same proposal', () => {
    const existing = createReceipt(proposal, { now, id: () => 'kept' });
    const candidate = createReceipt(proposal, { now, id: () => 'new' });
    const found = findDuplicateReceipt([existing], candidate);
    assert.equal(found?.receiptId, 'kept');
  });

  it('does not treat a declined receipt as a duplicate, so the proposal can be recorded again', () => {
    const existing = applyReview(createReceipt(proposal, { now, id: () => 'old' }), 'declined', { now });
    const candidate = createReceipt(proposal, { now, id: () => 'new' });
    assert.equal(findDuplicateReceipt([existing], candidate), undefined);
  });

  it('does not match a rejected receipt to an accepted one', () => {
    const rejected = createReceipt({ issueKey: 'ENG-42' }, { now, id: () => 'rej' });
    const accepted = createReceipt(proposal, { now, id: () => 'ok' });
    assert.equal(findDuplicateReceipt([rejected], accepted), undefined);
  });
});
