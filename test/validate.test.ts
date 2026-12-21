import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  proposalFromActionInputs,
  validateChangeProposal,
} from '../src/core/validate.js';

const validProposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared', 'Staging is reachable from the laptop network'],
};

describe('validateChangeProposal', () => {
  it('accepts a complete proposal', () => {
    const result = validateChangeProposal(validProposal);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.issueKey, 'ENG-42');
      assert.equal(result.value.riskLevel, 'high');
      assert.equal(result.value.confidence, 0.8);
    }
  });

  it('rejects a missing reasons array', () => {
    const { reasons: _reasons, ...rest } = validProposal;
    const result = validateChangeProposal(rest);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.errors.some((error) => error.includes('reasons')));
    }
  });

  it('rejects an unknown risk level', () => {
    const result = validateChangeProposal({ ...validProposal, riskLevel: 'urgent' });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.errors.some((error) => error.includes('riskLevel')));
    }
  });

  it('rejects confidence outside 0 to 1', () => {
    const result = validateChangeProposal({ ...validProposal, confidence: 1.4 });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.errors.some((error) => error.includes('confidence')));
    }
  });

  it('rejects a malformed issue key', () => {
    const result = validateChangeProposal({ ...validProposal, issueKey: 'ticket 12' });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.errors.some((error) => error.includes('issueKey')));
    }
  });

  it('rejects extra properties', () => {
    const result = validateChangeProposal({ ...validProposal, autoMerge: true });
    assert.equal(result.ok, false);
  });
});

describe('proposalFromActionInputs', () => {
  it('splits semicolon-separated reasons and lowercases risk', () => {
    const proposal = proposalFromActionInputs({
      issueKey: ' ENG-42 ',
      summary: ' Rotate the staging API token ',
      riskLevel: 'High',
      confidence: '0.8',
      reasons: 'The token is shared; Staging is reachable from the laptop network',
    });
    const result = validateChangeProposal(proposal);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.value.reasons, [
        'The token is shared',
        'Staging is reachable from the laptop network',
      ]);
      assert.equal(result.value.riskLevel, 'high');
      assert.equal(result.value.confidence, 0.8);
    }
  });

  it('does not accept a non-numeric confidence string', () => {
    const proposal = proposalFromActionInputs({
      ...validProposal,
      confidence: 'pretty sure',
      reasons: 'The token is shared',
    });
    const result = validateChangeProposal(proposal);
    assert.equal(result.ok, false);
  });
});

describe('proposalFromActionInputs coercion', () => {
  it('normalizes risk aliases and first-word forms', () => {
    const high = proposalFromActionInputs({ ...validProposal, riskLevel: 'High risk', reasons: 'The token is shared' });
    const critical = proposalFromActionInputs({ ...validProposal, riskLevel: 'P1', reasons: 'The token is shared' });
    assert.equal(validateChangeProposal(high).ok, true);
    assert.equal((high as { riskLevel?: string }).riskLevel, 'high');
    assert.equal((critical as { riskLevel?: string }).riskLevel, 'critical');
  });

  it('treats whole-number percents as a 0 to 1 confidence', () => {
    const fromNumber = proposalFromActionInputs({ ...validProposal, confidence: 80, reasons: 'The token is shared' });
    const fromPercent = proposalFromActionInputs({ ...validProposal, confidence: '80%', reasons: 'The token is shared' });
    const alreadyUnit = proposalFromActionInputs({ ...validProposal, confidence: '0.8', reasons: 'The token is shared' });
    assert.equal(validateChangeProposal(fromNumber).ok, true);
    assert.equal((fromNumber as { confidence?: number }).confidence, 0.8);
    assert.equal((fromPercent as { confidence?: number }).confidence, 0.8);
    assert.equal((alreadyUnit as { confidence?: number }).confidence, 0.8);
  });

  it('never turns an over-range fraction into a valid percent (1.4 is rejected, not 0.014)', () => {
    for (const confidence of [1.4, '1.4', 1.05, 99.5, '150', 150, -0.2]) {
      const proposal = proposalFromActionInputs({ ...validProposal, confidence, reasons: 'The token is shared' });
      const result = validateChangeProposal(proposal);
      assert.equal(result.ok, false, `confidence ${String(confidence)} must be rejected`);
      if (!result.ok) {
        assert.ok(result.errors.some((error) => error.startsWith('/confidence')), result.errors.join(' | '));
      }
    }
    assert.equal((proposalFromActionInputs({ ...validProposal, confidence: 1.4 }) as { confidence?: number }).confidence, 1.4);
  });

  it('still reads whole-number and explicit percents, and keeps 0 and 1 as they are', () => {
    const cases: Array<[unknown, number]> = [
      [80, 0.8], ['80', 0.8], [2, 0.02], [100, 1], ['85.5%', 0.855], ['80 %', 0.8], [1, 1], [0, 0], ['1', 1], [0.95, 0.95],
    ];
    for (const [confidence, expected] of cases) {
      const proposal = proposalFromActionInputs({ ...validProposal, confidence, reasons: 'The token is shared' });
      assert.equal((proposal as { confidence?: number }).confidence, expected, `confidence ${String(confidence)}`);
      assert.equal(validateChangeProposal(proposal).ok, true, `confidence ${String(confidence)}`);
    }
  });

  it('parses a JSON array of reasons', () => {
    const proposal = proposalFromActionInputs({
      ...validProposal,
      reasons: '["The token is shared","Staging is reachable from the laptop network"]',
    });
    const result = validateChangeProposal(proposal);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.value.reasons, [
        'The token is shared',
        'Staging is reachable from the laptop network',
      ]);
    }
  });
});
