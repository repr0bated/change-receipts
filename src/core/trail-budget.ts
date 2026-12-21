import type { Receipt } from '../generated/types';
import { MAX_TRAIL_BYTES } from './constants';

/** UTF-8 size of a value as it would be stored (JSON). */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
}

export type TrailFit = {
  /** Receipts to store, oldest first. */
  receipts: Receipt[];
  /** Receipts dropped from the front (oldest first) to fit the budget. */
  dropped: Receipt[];
  /** Serialized size of `receipts`. */
  bytes: number;
  maxBytes: number;
  /** True when the trail is still over budget (one huge receipt, or the protected receipt stopped rotation). */
  overBudget: boolean;
};

/**
 * Drop the oldest receipts until the stored trail fits in `maxBytes`.
 * Only trims from the front, so the remaining hash chain stays contiguous (verify reports it as
 * truncated, never broken). Always keeps the newest receipt, and never drops `protectId`
 * (the receipt being decided) or anything after it.
 */
export function fitTrail(
  receipts: Receipt[],
  options: { maxBytes?: number; protectId?: string } = {},
): TrailFit {
  const maxBytes = options.maxBytes ?? MAX_TRAIL_BYTES;
  const sizes = receipts.map((receipt) => jsonBytes(receipt));
  // JSON array: "[" + items joined by "," + "]".
  let bytes = 2 + sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, receipts.length - 1);
  let start = 0;
  while (bytes > maxBytes && receipts.length - start > 1) {
    if (options.protectId && receipts[start]?.receiptId === options.protectId) {
      break;
    }
    bytes -= sizes[start]! + (receipts.length - start > 1 ? 1 : 0);
    start += 1;
  }
  return {
    receipts: start === 0 ? receipts : receipts.slice(start),
    dropped: receipts.slice(0, start),
    bytes,
    maxBytes,
    overBudget: bytes > maxBytes,
  };
}

export type TrailUsage = {
  bytes: number;
  maxBytes: number;
  /** Whole percent of the budget used (may exceed 100 for an over-budget legacy trail). */
  percent: number;
};

export function trailUsage(receipts: Receipt[], maxBytes: number = MAX_TRAIL_BYTES): TrailUsage {
  const bytes = receipts.length ? jsonBytes(receipts) : 0;
  return { bytes, maxBytes, percent: Math.round((bytes / maxBytes) * 100) };
}

function isPending(receipt: Receipt): boolean {
  const review = (receipt as { review?: { status?: string } }).review;
  return review?.status === 'pending';
}

export type Rotation = {
  rotatedOut: number;
  rotatedPending: number;
  rotatedIds: string[];
};

export function rotationOf(dropped: Receipt[]): Rotation {
  return {
    rotatedOut: dropped.length,
    rotatedPending: dropped.filter(isPending).length,
    rotatedIds: dropped.map((receipt) => receipt.receiptId),
  };
}

/** Plain sentence for the agent and panel, or undefined when nothing rotated. */
export function rotationMessage(issueKey: string, rotation: Rotation): string | undefined {
  if (rotation.rotatedOut <= 0) {
    return undefined;
  }
  const count = rotation.rotatedOut === 1 ? '1 older receipt was' : `${rotation.rotatedOut} older receipts were`;
  const pending =
    rotation.rotatedPending > 0
      ? ` ${rotation.rotatedPending} of them ${rotation.rotatedPending === 1 ? 'was' : 'were'} still pending and can no longer be decided in this app.`
      : '';
  return (
    `${count} rotated out of this app's storage for ${issueKey} to keep the trail within its size or count limit. ` +
    `Their Jira comments remain on the issue, and chain verification will report the trail as truncated, not broken.${pending}`
  );
}
