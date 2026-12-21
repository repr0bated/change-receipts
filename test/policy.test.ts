import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_POLICY, meetsApprovalThreshold, resolvePolicy } from '../src/core/policy.js';
import { createReceipt } from '../src/core/receipt.js';
import { requiresReview, reviewOf } from '../src/core/review.js';
import { policyFromInputs, validateRiskPolicy } from '../src/core/validate.js';

describe('meetsApprovalThreshold', () => {
  it('defaults to high and critical', () => {
    assert.equal(meetsApprovalThreshold('medium'), false);
    assert.equal(meetsApprovalThreshold('high'), true);
    assert.equal(requiresReview('low'), false);
  });

  it('honors a stricter or looser project policy', () => {
    const criticalOnly = { ...DEFAULT_POLICY, approvalFromRisk: 'critical' as const };
    const fromMedium = { ...DEFAULT_POLICY, approvalFromRisk: 'medium' as const };
    assert.equal(meetsApprovalThreshold('high', criticalOnly), false);
    assert.equal(meetsApprovalThreshold('critical', criticalOnly), true);
    assert.equal(meetsApprovalThreshold('medium', fromMedium), true);
  });
});

describe('validateRiskPolicy', () => {
  it('accepts a complete policy and rejects an unknown threshold', () => {
    const parsed = policyFromInputs({
      approvalFromRisk: 'critical',
      allowedAccountIds: 'aaid-1, aaid-2',
      requirePermission: 'ADMINISTER_PROJECTS',
    });
    const checked = validateRiskPolicy({ ...DEFAULT_POLICY, ...parsed });
    assert.equal(checked.ok, true);
    if (checked.ok) {
      assert.deepEqual(checked.value.allowedAccountIds, ['aaid-1', 'aaid-2']);
      assert.equal(checked.value.requirePermission, 'ADMINISTER_PROJECTS');
    }
    assert.equal(validateRiskPolicy({ approvalFromRisk: 'low' }).ok, false);
  });
});

describe('createReceipt policy', () => {
  it('marks medium risk pending when the project threshold is medium', () => {
    const receipt = createReceipt(
      {
        issueKey: 'ENG-42',
        summary: 'Change a workflow',
        riskLevel: 'medium',
        confidence: 0.5,
        reasons: ['Touches the workflow'],
      },
      { now: () => '2026-12-05T08:00:00.000Z', id: () => 'm-1', policy: { ...DEFAULT_POLICY, approvalFromRisk: 'medium' } },
    );
    assert.equal(reviewOf(receipt)?.status, 'pending');
  });
});

describe('resolvePolicy', () => {
  it('prefers the project policy over the default', () => {
    const project = { ...DEFAULT_POLICY, approvalFromRisk: 'critical' as const };
    assert.equal(resolvePolicy(project, DEFAULT_POLICY).approvalFromRisk, 'critical');
    assert.equal(resolvePolicy(undefined, undefined).approvalFromRisk, 'high');
  });
});
