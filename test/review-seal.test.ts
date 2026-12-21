/**
 * Review seal verification (2.29.0). `integrity.hash` covers only the immutable body; the review is
 * covered by `integrity.reviewHash`. Before 2.29.0 verifyChain checked reviewHash only when a review
 * was present, so deleting `review` (or `review` together with `reviewHash`) from a stored receipt
 * passed as "Hash chain verified. No tampering detected." and turned a pending (or declined) receipt
 * into one that looks like it never needed a decision. Every sealed accepted receipt is created with a
 * review and sealed with its reviewHash, and a rejected receipt never has one, so verify now reports
 * those cases as `broken_review`. Verification still never writes storage.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { GENESIS_HASH } from '../src/core/constants.js';
import { hashReview, integrityOf, reviewSealProblem, sealReceipt, verifyChain } from '../src/core/integrity.js';
import { createReceipt, storageKeyForIssue } from '../src/core/receipt.js';
import { applyReview } from '../src/core/review.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';
import type { Receipt } from '../src/generated/types.js';

const ISSUE = 'ENG-7';
const REVIEWER = '712020:reviewer';
const now = () => '2026-12-15T23:00:00.000Z';
const high = { issueKey: ISSUE, summary: 'Rotate the signing key', riskLevel: 'high', confidence: 0.8, reasons: ['Key is old'] };
const low = { issueKey: ISSUE, summary: 'Fix a typo in the runbook', riskLevel: 'low', confidence: 0.9, reasons: ['Copy edit'] };

type Mutable = Receipt & { review?: Record<string, unknown>; integrity?: { prevHash: string; hash: string; reviewHash?: string } };

function setup() {
  const base = memoryStore();
  let writes = 0;
  const store: KeyValueStore = {
    ...base,
    get: (key) => base.get(key),
    set: async (key, value) => {
      writes += 1;
      return base.set(key, value);
    },
    delete: base.delete ? (key) => base.delete!(key) : undefined,
    setIfAbsent: base.setIfAbsent ? (key, value, ttl) => base.setIfAbsent!(key, value, ttl) : undefined,
    queryPrefixPage: (prefix, page) => base.queryPrefixPage(prefix, page),
  };
  const app = createActions({ store, postComment: async () => ({ ok: true }), log: () => undefined });
  const trail = async () => structuredClone((await base.get(storageKeyForIssue(ISSUE))) as Mutable[]);
  const replace = async (next: Mutable[]) => base.set(storageKeyForIssue(ISSUE), next);
  return { app, trail, replace, writes: () => writes };
}

async function recordTrail() {
  const ctx = setup();
  const pending = await ctx.app.recordChange({ ...high });
  await ctx.app.recordChange({ ...low });
  await ctx.app.recordChange({ issueKey: ISSUE, summary: 'Bad', riskLevel: 'extreme', confidence: 1.4, reasons: ['x'] });
  const id = (pending.receipt as Receipt).receiptId;
  return { ...ctx, pendingId: id };
}

describe('reviewSealProblem', () => {
  it('accepts every review state the app itself writes', () => {
    const pending = sealReceipt(createReceipt(high, { now, id: () => 'p' }), GENESIS_HASH);
    const notRequired = sealReceipt(createReceipt(low, { now, id: () => 'n' }), GENESIS_HASH);
    const rejected = sealReceipt(createReceipt({ ...high, riskLevel: 'extreme' }, { now, id: () => 'r' }), GENESIS_HASH);
    const approved = applyReview(pending, 'approved', { now, decidedBy: REVIEWER, note: 'ok' });
    const declined = applyReview(pending, 'declined', { now, decidedBy: REVIEWER });
    for (const receipt of [pending, notRequired, rejected, approved, declined]) {
      assert.equal(reviewSealProblem(receipt, integrityOf(receipt)!), undefined, receipt.receiptId);
    }
    assert.equal(rejected.result, 'rejected');
    assert.equal(integrityOf(rejected)?.reviewHash, undefined);
  });

  it('flags a removed review, a removed review with its seal, and a review on a rejected receipt', () => {
    const pending = sealReceipt(createReceipt(high, { now, id: () => 'p' }), GENESIS_HASH) as Mutable;
    const { review: _dropped, ...noReview } = pending;
    assert.match(reviewSealProblem(noReview as Receipt, integrityOf(pending)!)!, /review was removed/);
    const noSeal = { prevHash: pending.integrity!.prevHash, hash: pending.integrity!.hash };
    assert.match(reviewSealProblem(noReview as Receipt, noSeal)!, /no review and no reviewHash/);

    const rejected = sealReceipt(createReceipt({ ...high, riskLevel: 'extreme' }, { now, id: () => 'r' }), GENESIS_HASH) as Mutable;
    const review = { status: 'approved', decidedBy: REVIEWER, decidedAt: now() };
    const forged = { ...rejected, review, integrity: { ...rejected.integrity!, reviewHash: hashReview(rejected.integrity!.hash, review) } };
    assert.match(reviewSealProblem(forged as Receipt, forged.integrity)!, /rejected receipt carries a review/);
  });
});

describe('verify-receipts catches a stripped review (2.29.0)', () => {
  it('an untouched trail (pending, not required, rejected) still verifies clean', async () => {
    const { app } = await recordTrail();
    const result = await app.verifyReceipts({ issueKey: ISSUE });
    assert.equal(result.ok, true);
    assert.equal(result.message, 'Hash chain verified. No tampering detected.');
  });

  it('deleting the review of a pending receipt is reported, not shown as no-decision-needed', async () => {
    const ctx = await recordTrail();
    const stored = await ctx.trail();
    const target = stored.find((receipt) => receipt.receiptId === ctx.pendingId)!;
    assert.equal(target.review?.status, 'pending');
    delete target.review;
    await ctx.replace(stored);
    const before = ctx.writes();
    const result = await ctx.app.verifyReceipts({ issueKey: ISSUE });
    assert.equal(result.ok, false);
    const report = result.report as ReturnType<typeof verifyChain>;
    assert.deepEqual(
      report.issues.map((issue) => [issue.receiptId, issue.kind]),
      [[ctx.pendingId, 'broken_review']],
    );
    assert.match(String(result.message), /failed with 1 issue/);
    assert.equal(ctx.writes(), before, 'verify never writes');
  });

  it('deleting the review and its reviewHash together is reported too', async () => {
    const ctx = await recordTrail();
    const stored = await ctx.trail();
    const target = stored.find((receipt) => receipt.receiptId === ctx.pendingId)!;
    delete target.review;
    delete target.integrity!.reviewHash;
    await ctx.replace(stored);
    const result = await ctx.app.verifyReceipts({ issueKey: ISSUE });
    assert.equal(result.ok, false);
    const report = result.report as ReturnType<typeof verifyChain>;
    assert.equal(report.issues[0]?.kind, 'broken_review');
    assert.match(report.issues[0]!.detail, /review status was removed/);
  });

  it('deleting a decided (declined) review is reported', async () => {
    const ctx = await recordTrail();
    const decided = await ctx.app.decideFromPayload({
      issueKey: ISSUE,
      receiptId: ctx.pendingId,
      decision: 'decline',
      context: { accountId: REVIEWER },
    });
    assert.equal(decided.ok, true);
    assert.equal((await ctx.app.verifyReceipts({ issueKey: ISSUE })).ok, true);
    const stored = await ctx.trail();
    const target = stored.find((receipt) => receipt.receiptId === ctx.pendingId)!;
    assert.equal(target.review?.status, 'declined');
    delete target.review;
    delete target.integrity!.reviewHash;
    await ctx.replace(stored);
    assert.equal((await ctx.app.verifyReceipts({ issueKey: ISSUE })).ok, false);
  });

  it('project-wide verify names the issue with the stripped review', async () => {
    const ctx = await recordTrail();
    const stored = await ctx.trail();
    delete stored.find((receipt) => receipt.receiptId === ctx.pendingId)!.review;
    await ctx.replace(stored);
    const result = await ctx.app.verifyReceipts({ projectKey: 'ENG' });
    assert.equal(result.scope, 'project');
    assert.equal(result.ok, false);
    const broken = result.broken as Array<{ issueKey: string; kinds: string[]; firstReceiptId?: string }>;
    assert.deepEqual(broken.map((item) => [item.issueKey, item.kinds, item.firstReceiptId]), [[ISSUE, ['broken_review'], ctx.pendingId]]);
  });
});
