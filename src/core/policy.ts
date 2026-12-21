import type { RiskPolicy } from '../generated/types';
import { POLICY_SCHEMA_VERSION } from './constants';

export const DEFAULT_POLICY: RiskPolicy = {
  schemaVersion: POLICY_SCHEMA_VERSION,
  approvalFromRisk: 'high',
  allowedAccountIds: [],
  requirePermission: 'none',
};

const RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function storageKeyForDefaultPolicy(): string {
  return 'policy:default';
}

export function storageKeyForProjectPolicy(projectKey: string): string {
  return `policy:project:${projectKey}`;
}

export function riskRank(level: string): number {
  return RANK[level] ?? 0;
}

export function meetsApprovalThreshold(riskLevel: string, policy: RiskPolicy = DEFAULT_POLICY): boolean {
  const threshold = policy.approvalFromRisk ?? 'high';
  return riskRank(riskLevel) >= riskRank(threshold);
}

export function resolvePolicy(projectPolicy: RiskPolicy | undefined, defaultPolicy: RiskPolicy | undefined): RiskPolicy {
  return projectPolicy ?? defaultPolicy ?? DEFAULT_POLICY;
}
