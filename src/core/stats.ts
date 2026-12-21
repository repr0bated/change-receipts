import type { Receipt } from '../generated/types';
import { reviewOf } from './review';

export type ReceiptStats = {
  total: number;
  accepted: number;
  rejected: number;
  pending: number;
  approved: number;
  declined: number;
  byRisk: Record<string, number>;
};

function riskOf(receipt: Receipt): string {
  const event = receipt.event as Record<string, unknown> | undefined;
  const input = receipt.input as Record<string, unknown> | undefined;
  if (event && typeof event.riskLevel === 'string') {
    return event.riskLevel;
  }
  if (input && typeof input.riskLevel === 'string') {
    return input.riskLevel;
  }
  return 'unknown';
}

export function receiptStats(receipts: Receipt[]): ReceiptStats {
  const stats: ReceiptStats = {
    total: receipts.length,
    accepted: 0,
    rejected: 0,
    pending: 0,
    approved: 0,
    declined: 0,
    byRisk: { low: 0, medium: 0, high: 0, critical: 0, unknown: 0 },
  };
  for (const receipt of receipts) {
    if (receipt.result === 'accepted') {
      stats.accepted += 1;
    } else {
      stats.rejected += 1;
    }
    const status = reviewOf(receipt)?.status;
    if (status === 'pending') {
      stats.pending += 1;
    } else if (status === 'approved') {
      stats.approved += 1;
    } else if (status === 'declined') {
      stats.declined += 1;
    }
    const risk = riskOf(receipt);
    stats.byRisk[risk] = (stats.byRisk[risk] ?? 0) + 1;
  }
  return stats;
}
