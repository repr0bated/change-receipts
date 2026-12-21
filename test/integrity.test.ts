import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashBody, integrityOf, sealReceipt, verifyChain } from '../src/core/integrity.js';
import { appendReceipt, createReceipt } from '../src/core/receipt.js';
import { applyReview } from '../src/core/review.js';
import { GENESIS_HASH } from '../src/core/constants.js';

const now = () => '2026-12-05T08:00:00.000Z';
const proposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared'],
};

describe('sealReceipt and verifyChain', () => {
  it('seals a trail so later receipts point at the previous hash', () => {
    const first = createReceipt(proposal, { now, id: () => 'a' });
    const second = createReceipt({ ...proposal, summary: 'A later change' }, { now, id: () => 'b' });
    const trail = appendReceipt(appendReceipt([], first, 50), second, 50);
    const report = verifyChain(trail);
    assert.equal(report.ok, true);
    assert.equal(report.sealed, 2);
    assert.equal(report.unsealed, 0);
    assert.equal(integrityOf(trail[0])?.prevHash, GENESIS_HASH);
    assert.equal(integrityOf(trail[1])?.prevHash, integrityOf(trail[0])?.hash);
  });

  it('detects a tampered immutable field', () => {
    const sealed = sealReceipt(createReceipt(proposal, { now, id: () => 'a' }), GENESIS_HASH);
    const tampered = {
      ...sealed,
      input: { ...(sealed.input as object), summary: 'tampered' },
    };
    const report = verifyChain([tampered]);
    assert.equal(report.ok, false);
    assert.equal(report.issues[0]?.kind, 'broken_hash');
    assert.notEqual(hashBody(tampered, GENESIS_HASH), integrityOf(sealed)?.hash);
  });

  it('keeps the body hash stable when a review is applied and updates reviewHash', () => {
    const trail = appendReceipt([], createReceipt(proposal, { now, id: () => 'a' }), 50);
    const originalHash = integrityOf(trail[0])?.hash;
    const approved = applyReview(trail[0], 'approved', { now, decidedBy: 'user-1' });
    assert.equal(integrityOf(approved)?.hash, originalHash);
    assert.ok(integrityOf(approved)?.reviewHash);
    assert.equal(verifyChain([approved]).ok, true);
  });

  it('reports unsealed legacy receipts without failing the chain', () => {
    const legacy = createReceipt(proposal, { now, id: () => 'legacy' });
    const report = verifyChain([legacy]);
    assert.equal(report.ok, true);
    assert.equal(report.unsealed, 1);
    assert.equal(report.issues[0]?.kind, 'unsealed');
  });
});
