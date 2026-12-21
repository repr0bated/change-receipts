import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatConfidence, formatTimestamp, receiptMessage, summarizeReceipt } from '../src/core/display.js';
import { createReceipt } from '../src/core/receipt.js';

const now = () => '2026-12-01T15:00:00.000Z';
const proposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared'],
};

describe('formatters', () => {
  it('renders confidence as a percentage and shortens timestamps', () => {
    assert.equal(formatConfidence(0.8), '80%');
    assert.equal(formatConfidence(1), '100%');
    assert.equal(formatTimestamp('2026-12-01T15:00:00.000Z'), '2026-12-01 15:00 UTC');
  });
});

describe('receiptMessage', () => {
  it('tells the agent a high-risk receipt needs panel approval', () => {
    const receipt = createReceipt(proposal, { now, id: () => 'rec-1' });
    const message = receiptMessage(receipt, { commentWritten: true, storageWritten: true });
    assert.match(message, /Receipt rec-1 was accepted/);
    assert.match(message, /Risk: high/);
    assert.match(message, /Confidence: 0.8 \(80%\)/);
    assert.match(message, /Review: pending/);
    assert.match(message, /issue panel/);
  });

  it('explains when an identical proposal is returned instead of recorded again', () => {
    const receipt = createReceipt(proposal, { now, id: () => 'rec-1' });
    const message = receiptMessage(receipt, { deduplicated: true, commentWritten: true, storageWritten: true });
    assert.match(message, /already has receipt rec-1/);
    const summary = summarizeReceipt(receipt);
    assert.equal(summary.reviewStatus, 'pending');
    assert.deepEqual(summary.reasons, ['The token is shared']);
  });
});
