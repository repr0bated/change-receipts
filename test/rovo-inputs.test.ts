import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { matchReceipt, normalizeReceiptId, pendingRefs } from '../src/core/decide-input.js';
import { issueKeyFromPayload, issueKeyProblem, normalizeIssueKey, normalizeProjectKey, projectKeyFromPayload, quoteInput } from '../src/core/issue-key.js';
import { memoryStore } from '../src/core/storage.js';
import type { Receipt } from '../src/generated/types.js';

const high = { summary: 'Rotate the staging API token', riskLevel: 'high', confidence: 0.8, reasons: 'The token is shared' };

function setup() {
  const comments: Array<{ issueKey: string; text: string }> = [];
  const store = memoryStore();
  const app = createActions({
    store,
    postComment: async (issueKey, text) => {
      comments.push({ issueKey, text });
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => 1_000_000,
    log: () => undefined,
  });
  return { app, store, comments };
}

async function trail(store: ReturnType<typeof memoryStore>, key: string): Promise<Receipt[]> {
  return ((await store.get(`receipts:${key}`)) as Receipt[] | undefined) ?? [];
}

const reviewer = { context: { accountId: 'acc-reviewer' } };

describe('normalizeIssueKey (Rovo text to a Jira key)', () => {
  it('accepts wrong case, spaces, quotes, trailing punctuation, and Jira links', () => {
    assert.equal(normalizeIssueKey('eng-42'), 'ENG-42');
    assert.equal(normalizeIssueKey('Eng-42'), 'ENG-42');
    assert.equal(normalizeIssueKey(' "ENG-42". '), 'ENG-42');
    assert.equal(normalizeIssueKey('(ENG-42)'), 'ENG-42');
    assert.equal(normalizeIssueKey('https://example.atlassian.net/browse/eng-42'), 'ENG-42');
    assert.equal(normalizeIssueKey('https://example.atlassian.net/browse/ENG-42?focusedCommentId=1'), 'ENG-42');
    assert.equal(normalizeIssueKey('https://example.atlassian.net/jira/software/projects/ENG/boards/1?selectedIssue=ENG-7'), 'ENG-7');
    assert.equal(normalizeIssueKey('MY_PROJ-1'), 'MY_PROJ-1');
  });

  it('rejects text that is not one unambiguous key', () => {
    for (const bad of ['', '   ', 'ticket 12', 'ENG 42', 'ENG-', '-42', '42', 'ENG-42 and ENG-43', 'E-1', 'ENG-4x2', 'x'.repeat(301), 'https://example.atlassian.net/browse/ENG-42x']) {
      assert.equal(normalizeIssueKey(bad), undefined, bad);
    }
    assert.equal(normalizeIssueKey(42), undefined);
    assert.equal(normalizeIssueKey(null), undefined);
    assert.equal(normalizeIssueKey({ key: 'ENG-1' }), undefined);
  });

  it('normalizes project keys and context keys the same way', () => {
    assert.equal(normalizeProjectKey(' eng '), 'ENG');
    assert.equal(normalizeProjectKey('"eng"'), 'ENG');
    assert.equal(normalizeProjectKey('not a key!'), undefined);
    assert.equal(normalizeProjectKey('E'), undefined);
    assert.equal(projectKeyFromPayload({ projectKey: 'eng' }), 'ENG');
    assert.equal(projectKeyFromPayload({ issueKey: 'eng-9' }), 'ENG');
    assert.equal(issueKeyFromPayload({ context: { jira: { issueKey: 'eng-9' } } }), 'ENG-9');
    assert.equal(issueKeyFromPayload({ context: { jira: { issueKey: 12, projectKey: 'eng' } } }), 'ENG-12');
  });

  it('does not build keys from negative, fractional, or zero issue numbers', () => {
    for (const issueKey of [-3, 1.5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(issueKeyFromPayload({ context: { jira: { issueKey, projectKey: 'ENG' } } }), undefined, String(issueKey));
    }
  });
});

describe('issueKeyProblem and quoteInput', () => {
  it('tells "missing" apart from "not a key" and never echoes control characters', () => {
    assert.equal(issueKeyProblem({}, 'x').code, 'missing_issue_key');
    assert.equal(issueKeyProblem({ issueKey: '  ' }, 'x').code, 'missing_issue_key');
    const bad = issueKeyProblem({ issueKey: 'ticket\u0000 12\u202e\nrm' }, 'nothing happened');
    assert.equal(bad.code, 'invalid_issue_key');
    assert.equal(bad.received, 'ticket 12 rm');
    assert.match(bad.message, /"ticket 12 rm" is not a Jira issue key, so nothing happened/);
    assert.doesNotMatch(bad.message, /[\u0000-\u001f\u202e]/);
  });

  it('shortens long input to 60 characters', () => {
    const quoted = quoteInput('A'.repeat(500));
    assert.equal(quoted.length, 60);
    assert.ok(quoted.endsWith('...'));
    assert.equal(quoteInput(17), '17');
  });
});

describe('record-change with malformed Rovo inputs', () => {
  it('records a lower-case key under the upper-case issue and comments there', async () => {
    const { app, store, comments } = setup();
    const result = await app.recordChange({ ...high, issueKey: 'eng-42' });
    assert.equal(result.storageWritten, true);
    assert.equal((result.receipt as Receipt).input.issueKey, 'ENG-42');
    assert.equal((await trail(store, 'ENG-42')).length, 1);
    assert.equal((await trail(store, 'eng-42')).length, 0);
    assert.deepEqual(comments.map((comment) => comment.issueKey), ['ENG-42']);
  });

  it('records against a pasted Jira link', async () => {
    const { app, store } = setup();
    const result = await app.recordChange({ ...high, issueKey: 'https://example.atlassian.net/browse/ENG-5' });
    assert.equal(result.storageWritten, true);
    assert.equal((await trail(store, 'ENG-5')).length, 1);
  });

  it('missing key: code missing_issue_key, nothing stored or commented', async () => {
    const { app, comments } = setup();
    const result = await app.recordChange({ ...high });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'missing_issue_key');
    assert.equal(result.storageWritten, false);
    assert.equal(result.commentWritten, false);
    assert.match(String(result.persistError), /Ask the user which issue/);
    assert.equal(comments.length, 0);
  });

  it('bad key: code invalid_issue_key with the quoted text, nothing stored', async () => {
    const { app, comments } = setup();
    const result = await app.recordChange({ ...high, issueKey: 'the login bug' });
    assert.equal(result.code, 'invalid_issue_key');
    assert.equal(result.received, 'the login bug');
    assert.equal(result.storageWritten, false);
    assert.equal(comments.length, 0);
  });

  it('oversized key text is refused before anything else runs', async () => {
    const { app, comments } = setup();
    const result = await app.recordChange({ ...high, issueKey: `ENG-${'9'.repeat(4100)}` });
    assert.equal(result.ok, false);
    assert.match(String((result.errors as string[])[0]), /issueKey exceeds/);
    assert.equal(comments.length, 0);
  });
});

describe('read actions with malformed issue keys', () => {
  it('list, export, and verify answer missing/invalid key with a code and accept lower case', async () => {
    const { app } = setup();
    await app.recordChange({ ...high, issueKey: 'ENG-42' });
    for (const call of [app.listReceipts, app.exportReceipts, app.verifyReceipts]) {
      const missing = await call({});
      assert.equal(missing.ok, false);
      assert.equal(missing.code, 'missing_issue_key');
      assert.equal(typeof missing.message, 'string');
      const invalid = await call({ issueKey: 'login page' });
      assert.equal(invalid.code, 'invalid_issue_key');
      assert.equal(invalid.received, 'login page');
      const lower = await call({ issueKey: 'eng-42' });
      assert.equal(lower.issueKey, 'ENG-42');
      assert.equal(lower.ok, true);
    }
    const listed = await app.listReceipts({ issueKey: 'nope' });
    assert.deepEqual(listed.receipts, []);
    assert.equal(listed.count, 0);
  });

  it('list-project-receipts accepts a lower-case project key', async () => {
    const { app } = setup();
    await app.recordChange({ ...high, issueKey: 'ENG-42' });
    const listed = await app.listProjectReceipts({ projectKey: 'eng' });
    assert.equal(listed.ok, true);
    assert.equal(listed.projectKey, 'ENG');
    assert.equal(listed.count, 1);
  });
});

describe('decide-receipt with malformed Rovo inputs', () => {
  async function pendingOn(issueKey = 'ENG-42') {
    const ctx = setup();
    const recorded = await ctx.app.recordChange({ ...high, issueKey });
    const receiptId = (recorded.receipt as Receipt).receiptId;
    ctx.comments.length = 0;
    return { ...ctx, receiptId };
  }

  it('no receipt id: lists pending receipts, stores and comments nothing', async () => {
    const { app, store, comments, receiptId } = await pendingOn();
    const before = JSON.stringify(await trail(store, 'ENG-42'));
    for (const id of [undefined, '', '   ', '""']) {
      const result = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: id, decision: 'approve', ...reviewer });
      assert.equal(result.ok, false);
      assert.equal(result.code, 'missing_receipt_id');
      assert.equal(result.pendingCount, 1);
      assert.equal((result.pending as Array<{ receiptId: string }>)[0].receiptId, receiptId);
      assert.match(String(result.message), new RegExp(`Pending on ENG-42: ${receiptId} \\(high risk: Rotate the staging API token\\)`));
      assert.equal(result.storageWritten, false);
    }
    assert.equal(JSON.stringify(await trail(store, 'ENG-42')), before);
    assert.equal(comments.length, 0);
  });

  it('no receipt id on an issue with nothing pending says so', async () => {
    const { app } = setup();
    const result = await app.decideFromPayload({ issueKey: 'ENG-1', decision: 'approve', ...reviewer });
    assert.equal(result.code, 'missing_receipt_id');
    assert.equal(result.pendingCount, 0);
    assert.match(String(result.message), /ENG-1 has no receipts pending a decision/);
  });

  it('wrong-case key, upper-case or quoted id, and a unique 8-char prefix all decide the right receipt', async () => {
    for (const shape of [(id: string) => id.toUpperCase(), (id: string) => `"${id}"`, (id: string) => id.slice(0, 8)]) {
      const { app, store, comments, receiptId } = await pendingOn();
      const result = await app.decideFromPayload({ issueKey: 'eng-42', receiptId: shape(receiptId), decision: 'Approve', ...reviewer });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      const [stored] = await trail(store, 'ENG-42');
      assert.equal((stored as Receipt & { review: { status: string } }).review.status, 'approved');
      assert.equal(comments.length, 1);
      assert.equal(comments[0].issueKey, 'ENG-42');
    }
  });

  it('a short prefix is not guessed', async () => {
    const { app, comments, receiptId } = await pendingOn();
    const result = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: receiptId.slice(0, 4), decision: 'approve', ...reviewer });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'receipt_not_found');
    assert.equal(result.pendingCount, 1);
    assert.equal(comments.length, 0);
  });

  it('an unknown id answers receipt_not_found with the pending list', async () => {
    const { app, receiptId } = await pendingOn();
    const result = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: 'r-does-not-exist', decision: 'decline', ...reviewer });
    assert.equal(result.code, 'receipt_not_found');
    assert.match(String(result.message), /No receipt r-does-not-exist was found on ENG-42\. Nothing was stored\./);
    assert.equal((result.pending as Array<{ receiptId: string }>)[0].receiptId, receiptId);
  });

  it('missing or unknown decision words are named, with every other problem in the same answer', async () => {
    const { app, comments } = await pendingOn();
    const missing = await app.decideFromPayload({ issueKey: 'ENG-42', ...reviewer });
    assert.deepEqual(missing.codes, ['missing_decision', 'missing_receipt_id']);
    assert.equal(missing.code, 'missing_decision');
    const odd = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: 'x', decision: 'maybe later', ...reviewer });
    assert.equal(odd.code, 'invalid_decision');
    assert.match(String((odd.errors as string[])[0]), /"maybe later" is not a decision/);
    assert.equal(comments.length, 0);
  });

  it('a note over 500 characters is refused before the lock with note_too_long', async () => {
    const { app, store, comments, receiptId } = await pendingOn();
    const result = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId, decision: 'approve', note: 'n'.repeat(501), ...reviewer });
    assert.equal(result.code, 'note_too_long');
    assert.match(String(result.message), /501 characters; the limit is 500/);
    const [stored] = await trail(store, 'ENG-42');
    assert.equal((stored as Receipt & { review: { status: string } }).review.status, 'pending');
    assert.equal(comments.length, 0);
    const ok = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId, decision: 'approve', note: ` ${'n'.repeat(500)} `, ...reviewer });
    assert.equal(ok.ok, true);
  });

  it('a non-text note is refused', async () => {
    const { app, receiptId } = await pendingOn();
    const result = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId, decision: 'approve', note: 42, ...reviewer });
    assert.equal(result.code, 'invalid_note');
  });

  it('missing or invalid issue key returns the key code first', async () => {
    const { app } = setup();
    assert.equal((await app.decideFromPayload({ receiptId: 'x', decision: 'approve', ...reviewer })).code, 'missing_issue_key');
    const invalid = await app.decideFromPayload({ issueKey: 'login', receiptId: 'x', decision: 'approve', ...reviewer });
    assert.equal(invalid.code, 'invalid_issue_key');
    assert.equal(invalid.storageWritten, false);
  });
});

describe('matchReceipt and pendingRefs', () => {
  const make = (receiptId: string, status = 'pending'): Receipt =>
    ({
      receiptId,
      schemaVersion: 'change-proposal/v1',
      timestamp: '2026-12-07T23:00:00.000Z',
      result: 'accepted',
      input: { summary: `S ${receiptId}` },
      event: { riskLevel: 'high' },
      review: { status },
    }) as unknown as Receipt;

  it('never guesses between two receipts sharing a prefix', () => {
    const receipts = [make('abcdef12-0001'), make('abcdef12-0002')];
    const match = matchReceipt(receipts, 'ABCDEF12');
    assert.equal(match.kind, 'ambiguous');
    assert.deepEqual(match.kind === 'ambiguous' ? match.candidates : [], ['abcdef12-0001', 'abcdef12-0002']);
    assert.equal(matchReceipt(receipts, 'abcdef12-0002').kind, 'found');
    assert.equal(normalizeReceiptId(' #ABC. '), 'abc');
  });

  it('lists newest pending first, capped at 5, with the total count', () => {
    const receipts = Array.from({ length: 8 }, (_, index) => make(`id-${index}`, index === 3 ? 'approved' : 'pending'));
    const refs = pendingRefs(receipts);
    assert.equal(refs.pendingCount, 7);
    assert.deepEqual(refs.pending.map((ref) => ref.receiptId), ['id-7', 'id-6', 'id-5', 'id-4', 'id-2']);
  });

  it('decide-receipt answers ambiguous_receipt_id end to end', async () => {
    const store = memoryStore({ 'receipts:ENG-1': [make('abcdef12-0001'), make('abcdef12-0002')] });
    const app = createActions({ store, postComment: async () => ({ ok: true }), log: () => undefined });
    const result = await app.decideFromPayload({ issueKey: 'ENG-1', receiptId: 'abcdef12', decision: 'approve', ...reviewer });
    assert.equal(result.code, 'ambiguous_receipt_id');
    assert.match(String(result.message), /matches 2 receipts on ENG-1/);
  });
});

describe('agent prompt covers the input error codes', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  it('names every code the actions return for bad input', () => {
    for (const code of ['missing_issue_key', 'invalid_issue_key', 'missing_receipt_id', 'ambiguous_receipt_id', 'receipt_not_found', 'missing_decision', 'invalid_decision', 'note_too_long']) {
      assert.ok(manifest.includes(code), code);
    }
    assert.match(manifest, /Never guess or make up a key/);
    assert.match(manifest, /Never pick a receipt for the user/);
  });
});
