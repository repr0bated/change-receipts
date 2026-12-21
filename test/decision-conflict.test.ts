/**
 * Stale and repeated decisions (2.26.0). A double-clicked Approve, a panel left open while another
 * reviewer decided, or a Rovo retry used to hit a bare thrown error with no code and no
 * storageWritten flag. Now the same decision again is idempotent (`already_decided`, ok, nothing
 * written, no new comment) and a conflicting one is refused with `receipt_not_pending`, the stored
 * status, who decided, and when. Decisions stay final; history is never rewritten.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { decisionConflict } from '../src/core/review.js';
import { memoryStore } from '../src/core/storage.js';
import { decisionOutcome } from '../src/frontend/shared.js';
import type { Receipt } from '../src/generated/types.js';

const A = '712020:reviewer-a';
const B = '712020:reviewer-b';

function setup() {
  const store = memoryStore();
  const comments: string[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-15T05:10:00Z'),
    log: (_level, entry) => logs.push(entry as Record<string, unknown>),
  });
  return { app, store, comments, logs };
}

async function recorded(app: ReturnType<typeof createActions>, riskLevel = 'high') {
  const result = await app.recordChange({ issueKey: 'ENG-7', summary: `Change ${riskLevel}`, riskLevel, confidence: 0.8, reasons: 'R' });
  return (result.receipt as Receipt).receiptId;
}

const decide = (app: ReturnType<typeof createActions>, receiptId: string, decision: string, accountId = A) =>
  app.decideFromPayload({ issueKey: 'ENG-7', receiptId, decision, context: { accountId } });

describe('decisionConflict (pure)', () => {
  const base = { receiptId: 'r-1', result: 'accepted' } as unknown as Receipt;
  it('returns undefined for a pending accepted receipt', () => {
    assert.equal(decisionConflict({ ...base, review: { status: 'pending' } } as Receipt, 'approved', 'ENG-7'), undefined);
  });
  it('same decision → already_decided with who and when', () => {
    const c = decisionConflict({ ...base, review: { status: 'approved', decidedBy: A, decidedAt: '2026-12-15T05:00:00.000Z' } } as Receipt, 'approved', 'ENG-7');
    assert.equal(c?.code, 'already_decided');
    assert.equal(c?.decidedBy, A);
    assert.match(c?.message ?? '', /already approved by 712020:reviewer-a at 2026-12-15T05:00:00.000Z/);
  });
  it('other decision → receipt_not_pending, final', () => {
    const c = decisionConflict({ ...base, review: { status: 'declined', decidedBy: B } } as Receipt, 'approved', 'ENG-7');
    assert.equal(c?.code, 'receipt_not_pending');
    assert.equal(c?.currentStatus, 'declined');
    assert.match(c?.message ?? '', /cannot be approved now/);
  });
  it('rejected and not_required receipts are not pending', () => {
    assert.equal(decisionConflict({ ...base, result: 'rejected' } as unknown as Receipt, 'approved', 'ENG-7')?.currentStatus, 'rejected');
    const low = decisionConflict({ ...base, review: { status: 'not_required' } } as Receipt, 'declined', 'ENG-7');
    assert.equal(low?.code, 'receipt_not_pending');
    assert.equal(low?.currentStatus, 'not_required');
    assert.equal(decisionConflict(base, 'approved', 'ENG-7')?.currentStatus, 'not_required');
  });
});

describe('decide-receipt on a receipt that is no longer pending', () => {
  it('approving twice is idempotent: ok, already_decided, no second write or comment', async () => {
    const { app, comments } = setup();
    const id = await recorded(app);
    const first = await decide(app, id, 'approve');
    assert.equal(first.ok, true);
    const before = JSON.stringify((await app.listReceipts({ issueKey: 'ENG-7' })).receipts);
    const commentCount = comments.length;
    const again = await decide(app, id, 'approve', B);
    assert.equal(again.ok, true);
    assert.equal(again.code, 'already_decided');
    assert.equal(again.alreadyDecided, true);
    assert.equal(again.storageWritten, false);
    assert.equal(again.commentWritten, false);
    assert.equal(again.decidedBy, A, 'reports the reviewer who actually decided');
    assert.equal(again.currentStatus, 'approved');
    assert.equal(comments.length, commentCount);
    assert.equal(JSON.stringify((await app.listReceipts({ issueKey: 'ENG-7' })).receipts), before);
  });

  it('declining an approved receipt is refused with receipt_not_pending and changes nothing', async () => {
    const { app, comments } = setup();
    const id = await recorded(app);
    await decide(app, id, 'approve');
    const before = JSON.stringify((await app.listReceipts({ issueKey: 'ENG-7' })).receipts);
    const commentCount = comments.length;
    const result = await decide(app, id, 'decline', B);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'receipt_not_pending');
    assert.equal(result.currentStatus, 'approved');
    assert.equal(result.storageWritten, false);
    assert.equal(result.commentWritten, false);
    assert.match((result.errors as string[])[0], /already approved by 712020:reviewer-a/);
    assert.equal(comments.length, commentCount);
    assert.equal(JSON.stringify((await app.listReceipts({ issueKey: 'ENG-7' })).receipts), before);
  });

  it('a low-risk (not_required) receipt cannot be approved', async () => {
    const { app } = setup();
    const id = await recorded(app, 'low');
    const result = await decide(app, id, 'approve');
    assert.equal(result.code, 'receipt_not_pending');
    assert.equal(result.currentStatus, 'not_required');
    assert.equal(result.storageWritten, false);
  });

  it('a rejected receipt cannot be approved', async () => {
    const { app } = setup();
    const result0 = await app.recordChange({ issueKey: 'ENG-7', summary: 'Bad', riskLevel: 'urgent', confidence: 0.5, reasons: 'R' });
    const id = (result0.receipt as Receipt).receiptId;
    const result = await decide(app, id, 'approve');
    assert.equal(result.code, 'receipt_not_pending');
    assert.equal(result.currentStatus, 'rejected');
  });

  it('the permission check still runs first: a non-reviewer learns nothing about the stored decision', async () => {
    const { app } = setup();
    const id = await recorded(app);
    await decide(app, id, 'approve');
    const anon = await app.decideFromPayload({ issueKey: 'ENG-7', receiptId: id, decision: 'approve' });
    assert.equal(anon.code, 'not_signed_in');
    assert.equal(anon.decidedBy, undefined);
  });

  it('logs decision_conflict with the code, never the note', async () => {
    const { app, logs } = setup();
    const id = await recorded(app);
    await decide(app, id, 'approve');
    await app.decideFromPayload({ issueKey: 'ENG-7', receiptId: id, decision: 'decline', note: 'secret-note', context: { accountId: B } });
    const entry = logs.find((item) => item.event === 'decision_conflict');
    assert.ok(entry);
    assert.doesNotMatch(JSON.stringify(logs), /secret-note/);
  });
});

describe('issue panel decision outcome', () => {
  it('already_decided is an info note, not an error, and does not re-check access', () => {
    const out = decisionOutcome({ ok: true, alreadyDecided: true, code: 'already_decided', message: 'Already approved.' }, 'fallback');
    assert.deepEqual(out, { note: 'Already approved.', rotation: null, error: null, recheckAccess: false });
  });
  it('receipt_not_pending shows the error without re-checking reviewer access', () => {
    const out = decisionOutcome({ ok: false, code: 'receipt_not_pending', errors: ['Already declined.'] }, 'fallback');
    assert.equal(out.error, 'Already declined.');
    assert.equal(out.recheckAccess, false);
  });
  it('reviewer failures re-check access; empty errors fall back', () => {
    assert.equal(decisionOutcome({ ok: false, code: 'not_on_allow_list', errors: ['No.'] }, 'f').recheckAccess, true);
    assert.equal(decisionOutcome({ ok: false }, 'fallback').error, 'fallback');
    assert.equal(decisionOutcome(undefined, 'fallback').error, 'fallback');
    assert.equal(decisionOutcome({ ok: true, rotationMessage: 'rot' }, 'f').rotation, 'rot');
  });
  it('the panel uses decisionOutcome and shows the already-decided note', () => {
    const src = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
    assert.match(src, /decisionOutcome\(response/);
    assert.match(src, /ui\.panel\.alreadyDecidedTitle/);
  });
});

describe('agent prompt', () => {
  it('tells the agent not to retry or reverse a final decision', () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    assert.match(manifest, /If code is already_decided[^\n]*Do not call decide-receipt again/);
    assert.match(manifest, /If code is receipt_not_pending[^\n]*Decisions are final/);
  });
});
