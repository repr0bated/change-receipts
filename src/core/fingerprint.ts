import type { Receipt } from '../generated/types';
import { reviewOf } from './review';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Stable fingerprint of the proposal fields that define "the same change."
 * Used so a repeated record-change call returns the existing receipt.
 */
export function proposalFingerprint(input: unknown): string {
  const record = asRecord(input);
  const reasons = Array.isArray(record.reasons)
    ? record.reasons.filter((reason): reason is string => typeof reason === 'string').map((reason) => reason.trim())
    : [];
  const canonical = {
    issueKey: typeof record.issueKey === 'string' ? record.issueKey : '',
    summary: typeof record.summary === 'string' ? record.summary : '',
    description: typeof record.description === 'string' ? record.description : '',
    riskLevel: typeof record.riskLevel === 'string' ? record.riskLevel : '',
    confidence: typeof record.confidence === 'number' ? record.confidence : null,
    reasons,
  };
  return JSON.stringify(canonical);
}

export function findDuplicateReceipt(existing: Receipt[], candidate: Receipt): Receipt | undefined {
  const fingerprint = proposalFingerprint(candidate.input);
  for (let index = existing.length - 1; index >= 0; index -= 1) {
    const item = existing[index];
    if (!item || item.result !== candidate.result) {
      continue;
    }
    if (proposalFingerprint(item.input) !== fingerprint) {
      continue;
    }
    if (item.result === 'accepted' && reviewOf(item)?.status === 'declined') {
      continue;
    }
    return item;
  }
  return undefined;
}
