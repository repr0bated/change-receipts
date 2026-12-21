import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createReceipt } from '../src/core/receipt.js';
import {
  applyReview,
  initialReview,
  newestFirst,
  replaceReceipt,
  requiresReview,
  reviewOf,
} from '../src/core/review.js';

const now = () => '2026-12-01T15:00:00.000Z';
const lowProposal = {
  issueKey: 'ENG-42',
  summary: 'Add a diagnostic label',
  riskLevel: 'low',
  confidence: 0.9,
  reasons: ['The label is informational only'],
};
const highProposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared'],
};

describe('requiresReview', () => {
  it('requires a human decision only for high and critical risk', () => {
    assert.equal(requiresReview('low'), false);
    assert.equal(requiresReview('medium'), false);
    assert.equal(requiresReview('high'), true);
    assert.equal(requiresReview('critical'), true);
  });
});

describe('createReceipt review', () => {
  it('marks a low-risk accepted receipt as not requiring review', () => {
    const receipt = createReceipt(lowProposal, { now, id: () => 'low-1' });
    assert.equal(receipt.result, 'accepted');
    assert.deepEqual(reviewOf(receipt), { status: 'not_required' });
  });

  it('marks a high-risk accepted receipt as pending review', () => {
    const receipt = createReceipt(highProposal, { now, id: () => 'high-1' });
    assert.equal(receipt.result, 'accepted');
    assert.deepEqual(reviewOf(receipt), { status: 'pending' });
    assert.deepEqual(initialReview('critical'), { status: 'pending' });
  });

  it('does not attach a review to a rejected receipt', () => {
    const receipt = createReceipt({ issueKey: 'bad' }, { now, id: () => 'bad-1' });
    assert.equal(receipt.result, 'rejected');
    assert.equal(reviewOf(receipt), undefined);
  });
});

describe('applyReview', () => {
  it('approves a pending receipt and records the decision time', () => {
    const receipt = createReceipt(highProposal, { now, id: () => 'high-1' });
    const approved = applyReview(receipt, 'approved', { now, decidedBy: 'user-1' });
    assert.equal(reviewOf(approved)?.status, 'approved');
    assert.equal(reviewOf(approved)?.decidedAt, '2026-12-01T15:00:00.000Z');
    assert.equal(reviewOf(approved)?.decidedBy, 'user-1');
    assert.equal(approved.receiptId, receipt.receiptId);
  });

  it('declines a pending receipt', () => {
    const receipt = createReceipt(highProposal, { now, id: () => 'high-1' });
    const declined = applyReview(receipt, 'declined', { now, note: 'Need a rollback plan' });
    assert.equal(reviewOf(declined)?.status, 'declined');
    assert.equal(reviewOf(declined)?.note, 'Need a rollback plan');
  });

  it('refuses to review a receipt that is not pending', () => {
    const receipt = createReceipt(lowProposal, { now, id: () => 'low-1' });
    assert.throws(() => applyReview(receipt, 'approved', { now }), /pending review/);
  });
});

describe('replaceReceipt and newestFirst', () => {
  it('replaces one receipt in a trail and lists newest first', () => {
    const first = createReceipt(highProposal, { now, id: () => 'a' });
    const second = createReceipt({ ...highProposal, summary: 'A later change' }, { now, id: () => 'b' });
    const approved = applyReview(first, 'approved', { now });
    const replaced = replaceReceipt([first, second], approved);
    assert.equal(replaced[0]?.review?.status, 'approved');
    assert.equal(newestFirst(replaced)[0]?.receiptId, 'b');
  });
});
