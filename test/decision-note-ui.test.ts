import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createActions } from '../src/app.js';
import { createResolverHandler } from '../src/resolver.js';
import { memoryStore } from '../src/core/storage.js';
import { verifyChain } from '../src/core/integrity.js';
import { MAX_DECISION_NOTE, decisionNoteError, trimmedDecisionNote } from '../src/frontend/shared.js';
import { createT } from '../src/frontend/i18n-core.js';

const en = JSON.parse(readFileSync(new URL('../locales/en-US.json', import.meta.url), 'utf8'));
const indexSrc = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
const adminSrc = readFileSync(new URL('../src/frontend/admin.jsx', import.meta.url), 'utf8');

describe('decision note helpers', () => {
  it('trims notes and drops blank or non-string values', () => {
    assert.equal(trimmedDecisionNote(undefined), undefined);
    assert.equal(trimmedDecisionNote(null), undefined);
    assert.equal(trimmedDecisionNote('   '), undefined);
    assert.equal(trimmedDecisionNote('  verified rollback plan  '), 'verified rollback plan');
  });

  it('validates note length against MAX_DECISION_NOTE (500) with and without i18n', () => {
    const t = createT(en);
    assert.equal(MAX_DECISION_NOTE, 500);
    assert.equal(decisionNoteError('', t), null);
    assert.equal(decisionNoteError('a'.repeat(500), t), null);
    assert.equal(decisionNoteError('  ' + 'a'.repeat(500) + '  ', t), null);
    assert.equal(
      decisionNoteError('a'.repeat(501), t),
      'The note is 501 characters; the limit is 500.',
    );
    assert.equal(
      decisionNoteError('b'.repeat(505)),
      'The note is 505 characters; the limit is 500.',
    );
  });
});

describe('issue panel decision note and admin label wiring', () => {
  it('issue panel exposes a per-receipt optional decision note field gated to allowed reviewers', () => {
    assert.match(indexSrc, /ui\.panel\.decisionNoteLabel/);
    assert.match(indexSrc, /ui\.panel\.decisionNotePlaceholder/);
    assert.match(indexSrc, /decisionNoteError\(/);
    assert.match(indexSrc, /trimmedDecisionNote\(/);
    assert.match(indexSrc, /access\?\.canDecide !== false/);
    assert.match(indexSrc, /invoke\(action, \{ issueKey, receiptId, \.\.\.\(note \? \{ note \} : \{\}\) \}\)/);
  });

  it('admin page pairs Label labelFor with Textfield id and renders allowedHint via HelperMessage', () => {
    assert.doesNotMatch(adminSrc, /<Label\s+label=/);
    assert.match(adminSrc, /<Label labelFor="cr-admin-allowed">\{t\('ui\.admin\.allowedLabel'\)\}<\/Label>/);
    assert.match(adminSrc, /id="cr-admin-allowed"/);
    assert.match(adminSrc, /<HelperMessage>\{t\('ui\.admin\.allowedHint'\)\}<\/HelperMessage>/);
  });
});

describe('resolver end-to-end decision note flow', () => {
  it('stores, seals, and posts a decision note sent from the issue panel', async () => {
    const store = memoryStore();
    const comments: string[] = [];
    const app = createActions({
      store,
      postComment: async (_issueKey, text) => {
        comments.push(text);
        return { ok: true };
      },
      now: () => Date.parse('2026-12-18T11:00:00.000Z'),
    });
    const recorded = await app.recordChange({
      issueKey: 'ENG-99',
      summary: 'Rotate production webhook secret',
      riskLevel: 'high',
      confidence: 0.9,
      reasons: ['scheduled rotation'],
    });
    assert.equal(recorded.ok, true);
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;

    const handler = createResolverHandler(app);
    const decided = (await handler({
      call: {
        functionKey: 'approveReceipt',
        payload: { issueKey: 'ENG-99', receiptId, note: 'Verified staging smoke test\nReady for rollout' },
      },
      context: {
        extension: { type: 'jira:issuePanel', issue: { key: 'ENG-99' }, project: { key: 'ENG' } },
      },
    } as never, { principal: { accountId: 'reviewer-42' } } as never)) as Record<string, unknown>;

    assert.equal(decided.ok, true);
    const receipt = decided.receipt as { review?: { status?: string; decidedBy?: string; note?: string } };
    assert.equal(receipt.review?.status, 'approved');
    assert.equal(receipt.review?.decidedBy, 'reviewer-42');
    assert.equal(receipt.review?.note, 'Verified staging smoke test\nReady for rollout');

    // Chain verifies after review sealing, and the follow-up Jira comment includes the flattened Review note line.
    const listed = await app.listReceipts({ issueKey: 'ENG-99' });
    const stored = (listed.receipts as unknown[]).slice().reverse();
    assert.equal(verifyChain(stored as never).ok, true);
    assert.equal(comments.length, 2);
    assert.match(comments[1]!, /^Review: approved at 2026-12-18T11:00:00\.000Z\.$/m);
    assert.match(comments[1]!, /^Review note: Verified staging smoke test Ready for rollout$/m);
  });
});
