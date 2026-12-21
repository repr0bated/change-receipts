import { createHash } from 'node:crypto';
import type { Receipt } from '../generated/types';
import { GENESIS_HASH } from './constants';
import { canonicalize } from './canonicalize';

export type Integrity = {
  prevHash: string;
  hash: string;
  reviewHash?: string;
};

export type ChainIssue = {
  receiptId: string;
  kind: 'unsealed' | 'broken_hash' | 'broken_prev' | 'broken_review';
  detail: string;
};

export type ChainReport = {
  ok: boolean;
  checked: number;
  sealed: number;
  unsealed: number;
  truncated: boolean;
  issues: ChainIssue[];
};

function reviewField(receipt: Receipt): unknown {
  return (receipt as Receipt & { review?: unknown }).review;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function asReceipt(receipt: Receipt): Receipt & { integrity?: Integrity } {
  return receipt as Receipt & { integrity?: Integrity };
}

export function immutableBody(receipt: Receipt): Record<string, unknown> {
  const { integrity: _integrity, review: _review, ...rest } = asReceipt(receipt);
  return rest;
}

export function hashBody(receipt: Receipt, prevHash: string): string {
  return sha256(`${prevHash}\n${canonicalize(immutableBody(receipt))}`);
}

export function hashReview(hash: string, review: unknown): string {
  return sha256(`${hash}\n${canonicalize(review ?? null)}`);
}

export function integrityOf(receipt: Receipt | undefined): Integrity | undefined {
  if (!receipt) {
    return undefined;
  }
  const integrity = asReceipt(receipt).integrity;
  if (!integrity || typeof integrity !== 'object') {
    return undefined;
  }
  if (typeof integrity.prevHash !== 'string' || typeof integrity.hash !== 'string') {
    return undefined;
  }
  return integrity;
}

export function sealReceipt(receipt: Receipt, prevHash: string = GENESIS_HASH): Receipt {
  const hash = hashBody(receipt, prevHash);
  const integrity: Integrity = { prevHash, hash };
  const review = reviewField(receipt);
  if (review) {
    integrity.reviewHash = hashReview(hash, review);
  }
  return { ...receipt, integrity };
}

export function resealReview(receipt: Receipt): Receipt {
  const integrity = integrityOf(receipt);
  if (!integrity) {
    return receipt;
  }
  const next: Integrity = { prevHash: integrity.prevHash, hash: integrity.hash };
  const review = reviewField(receipt);
  if (review) {
    next.reviewHash = hashReview(integrity.hash, review);
  }
  return { ...receipt, integrity: next };
}

/**
 * Is the review seal of a sealed receipt consistent (2.29.0)? `hash` covers only the immutable body, so
 * before 2.29.0 deleting `review` (or `review` and `integrity.reviewHash` together) passed verification
 * and silently turned a pending, approved, or declined receipt into one that looks like it never needed
 * a decision. Every sealed accepted receipt is created with a review and sealed with its reviewHash
 * (`createReceipt` + `sealReceipt`), and a rejected receipt never has one, so:
 * - review present: reviewHash must match it;
 * - review missing but reviewHash present: the review was removed;
 * - accepted (per the hashed body) with neither: the review and its seal were removed;
 * - rejected with a review: covered by the first rule (a review added without its seal fails), and a
 *   rejected receipt can never be decided, so a review on one is reported too.
 * Returns undefined when the review seal is consistent.
 */
export function reviewSealProblem(receipt: Receipt, integrity: Integrity): string | undefined {
  const review = reviewField(receipt);
  const hasReview = review !== undefined && review !== null;
  if (hasReview) {
    if (receipt.result !== 'accepted') {
      return 'A rejected receipt carries a review; rejected receipts are never reviewed.';
    }
    return integrity.reviewHash === hashReview(integrity.hash, review)
      ? undefined
      : 'reviewHash does not match the current review.';
  }
  if (typeof integrity.reviewHash === 'string') {
    return 'reviewHash is present but the review was removed.';
  }
  if (receipt.result === 'accepted') {
    return 'Accepted receipt has no review and no reviewHash; its review status was removed.';
  }
  return undefined;
}

/**
 * Verify the hash chain of receipts in stored (oldest-first) order.
 * Unsealed legacy receipts are reported but do not fail the whole report by themselves.
 * A broken hash, prevHash, or reviewHash makes ok false.
 */
export function verifyChain(receipts: Receipt[]): ChainReport {
  const issues: ChainIssue[] = [];
  let prev = GENESIS_HASH;
  let sealed = 0;
  let unsealed = 0;
  let seenSealed = false;
  let truncated = false;

  receipts.forEach((receipt, index) => {
    const integrity = integrityOf(receipt);
    if (!integrity) {
      unsealed += 1;
      issues.push({
        receiptId: receipt.receiptId,
        kind: 'unsealed',
        detail: 'Receipt has no integrity field (legacy or unsaved).',
      });
      return;
    }
    sealed += 1;
    if (!seenSealed && index > 0) {
      truncated = true;
    }
    if (!seenSealed && integrity.prevHash !== GENESIS_HASH && index === 0) {
      truncated = true;
      prev = integrity.prevHash;
    }
    seenSealed = true;

    if (integrity.prevHash !== prev) {
      issues.push({
        receiptId: receipt.receiptId,
        kind: 'broken_prev',
        detail: 'prevHash does not match the previous sealed receipt.',
      });
    }
    const expected = hashBody(receipt, integrity.prevHash);
    if (integrity.hash !== expected) {
      issues.push({
        receiptId: receipt.receiptId,
        kind: 'broken_hash',
        detail: 'hash does not match the immutable receipt body.',
      });
    }
    const reviewProblem = reviewSealProblem(receipt, integrity);
    if (reviewProblem) {
      issues.push({ receiptId: receipt.receiptId, kind: 'broken_review', detail: reviewProblem });
    }
    prev = integrity.hash;
  });

  const broken = issues.some((issue) => issue.kind !== 'unsealed');
  return {
    ok: !broken,
    checked: receipts.length,
    sealed,
    unsealed,
    truncated,
    issues,
  };
}
