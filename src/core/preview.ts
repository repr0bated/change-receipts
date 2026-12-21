import type { RiskPolicy } from '../generated/types';
import { DEFAULT_POLICY } from './policy';
import { createReceipt } from './receipt';
import { initialReview, reviewOf, type ReviewStatus } from './review';
import { proposalFromActionInputs } from './validate';

/**
 * Dry-run helpers for the policy preview (ROADMAP P2.10).
 * Nothing here touches storage, comments, rate windows, or Jira issues.
 */

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** Placeholder suffix used only when a dry run has no issue in view. Never stored. */
export const DRY_RUN_ISSUE_NUMBER = '1';

export type PolicyMatrixRow = {
  riskLevel: RiskLevel;
  reviewStatus: Extract<ReviewStatus, 'pending' | 'not_required'>;
};

export type ProposalInputs = {
  issueKey?: unknown;
  summary?: unknown;
  description?: unknown;
  riskLevel?: unknown;
  confidence?: unknown;
  reasons?: unknown;
};

export type ProposalPreview = {
  dryRun: true;
  result: 'accepted' | 'rejected';
  errors: string[];
  riskLevel: string | null;
  reviewStatus: ReviewStatus | null;
  issueKeyChecked: boolean;
  message: string;
};

function effectivePolicy(policy: RiskPolicy | undefined): RiskPolicy {
  return policy ?? DEFAULT_POLICY;
}

/** Which risk levels would be pending under this policy, in rank order. */
export function policyMatrix(policy?: RiskPolicy): PolicyMatrixRow[] {
  const effective = effectivePolicy(policy);
  return RISK_LEVELS.map((riskLevel) => ({
    riskLevel,
    reviewStatus: initialReview(riskLevel, effective).status === 'pending' ? 'pending' : 'not_required',
  }));
}

/** Plain-language summary of who may decide pending receipts under this policy. */
export function reviewerSummary(policy?: RiskPolicy): string {
  const effective = effectivePolicy(policy);
  const ids = (effective.allowedAccountIds ?? []).filter((id) => typeof id === 'string' && id.trim().length > 0);
  const who = ids.length > 0 ? `${ids.length} allow-listed account${ids.length === 1 ? '' : 's'}` : 'any signed-in user';
  return effective.requirePermission === 'ADMINISTER_PROJECTS'
    ? `${who}, and only if they can administer the project`
    : who;
}

export function matrixSummary(rows: PolicyMatrixRow[]): string {
  const pending = rows.filter((row) => row.reviewStatus === 'pending').map((row) => row.riskLevel);
  return pending.length === 0
    ? 'No risk level would wait for a decision.'
    : `${pending.join(', ')} receipts would stay pending until a reviewer decides.`;
}

/**
 * Run a proposal through the same coercion, schema check, and policy as record-change,
 * without storing a receipt, posting a comment, or consuming the rate limit.
 */
export function previewProposal(
  inputs: ProposalInputs,
  policy?: RiskPolicy,
  options: { projectKey?: string } = {},
): ProposalPreview {
  const hasIssueKey = typeof inputs.issueKey === 'string' && inputs.issueKey.trim().length > 0;
  const placeholder = `${options.projectKey ?? 'DRYRUN'}-${DRY_RUN_ISSUE_NUMBER}`;
  const proposal = proposalFromActionInputs({ ...inputs, issueKey: hasIssueKey ? inputs.issueKey : placeholder });
  const receipt = createReceipt(proposal, { policy: effectivePolicy(policy) });
  const riskLevel = typeof proposal.riskLevel === 'string' ? proposal.riskLevel : null;

  if (receipt.result === 'rejected') {
    const errors = Array.isArray(receipt.errors) ? receipt.errors.map(String) : [];
    return {
      dryRun: true,
      result: 'rejected',
      errors,
      riskLevel,
      reviewStatus: null,
      issueKeyChecked: hasIssueKey,
      message: `Dry run: this proposal would be stored as a rejected receipt (${errors.length} schema error${
        errors.length === 1 ? '' : 's'
      }). Nothing was recorded.`,
    };
  }

  const reviewStatus = reviewOf(receipt)?.status ?? 'not_required';
  return {
    dryRun: true,
    result: 'accepted',
    errors: [],
    riskLevel,
    reviewStatus,
    issueKeyChecked: hasIssueKey,
    message:
      reviewStatus === 'pending'
        ? `Dry run: this ${riskLevel} proposal would be accepted and stay pending until an allowed reviewer decides. Nothing was recorded.`
        : `Dry run: this ${riskLevel} proposal would be accepted with no review needed. Nothing was recorded.`,
  };
}
