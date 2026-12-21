import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { integrityOf } from '../src/core/integrity.js';
import { memoryStore } from '../src/core/storage.js';

const proposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: 'The token is shared',
};

function setup(options: { comments?: Array<{ issueKey: string; text: string }>; hasPermission?: boolean } = {}) {
  const comments = options.comments ?? [];
  const store = memoryStore();
  const app = createActions({
    store,
    postComment: async (issueKey, text) => {
      comments.push({ issueKey, text });
      return { ok: true };
    },
    hasGlobalPermission: async () => true,
    hasProjectPermission: async () => options.hasPermission === true,
    now: () => 1_000_000,
  });
  return { app, store, comments };
}

describe('createActions record and list', () => {
  it('stores a sealed receipt, comments, and lists it newest first', async () => {
    const { app, comments } = setup();
    const recorded = await app.recordChange(proposal);
    assert.equal(recorded.ok, true);
    assert.equal((recorded.receipt as { result: string }).result, 'accepted');
    assert.equal((recorded.receipt as { review?: { status?: string } }).review?.status, 'pending');
    assert.equal(typeof integrityOf(recorded.receipt as never)?.hash, 'string');
    assert.equal(comments.length, 1);
    const listed = await app.listReceipts({ issueKey: 'ENG-42' });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.pendingCount, 1);
  });

  it('filters listed receipts and exports csv', async () => {
    const { app } = setup();
    await app.recordChange(proposal);
    await app.recordChange({
      issueKey: 'ENG-42',
      summary: 'Add a diagnostic label',
      riskLevel: 'low',
      confidence: 0.9,
      reasons: 'Informational only',
    });
    const filtered = await app.listReceipts({ issueKey: 'ENG-42', riskLevel: 'low' });
    assert.equal(filtered.count, 1);
    const exported = await app.exportReceipts({ issueKey: 'ENG-42', format: 'csv', result: 'accepted' });
    assert.equal(exported.ok, true);
    assert.equal(exported.filename, 'change-receipts-ENG-42.csv');
    assert.match(String(exported.content), /Add a diagnostic label/);
  });

  it('returns the existing receipt for an identical proposal', async () => {
    const { app, comments } = setup();
    await app.recordChange(proposal);
    const second = await app.recordChange(proposal);
    assert.equal(second.deduplicated, true);
    assert.equal(comments.length, 1);
    const listed = await app.listReceipts({ issueKey: 'ENG-42' });
    assert.equal(listed.count, 1);
  });

  it('rate-limits repeated unique writes on the same issue', async () => {
    const { app } = setup();
    for (let index = 0; index < 10; index += 1) {
      const result = await app.recordChange({
        ...proposal,
        summary: `Change ${index}`,
      });
      assert.equal(result.ok, true, String(result.errors ?? result.persistError ?? ''));
    }
    const blocked = await app.recordChange({ ...proposal, summary: 'One too many' });
    assert.equal(blocked.ok, false);
    assert.match(String((blocked.errors as string[])[0]), /Rate limit/);
  });

  it('returns structured retry details when rate-limited and stores nothing', async () => {
    const { app, comments } = setup();
    let last: Record<string, unknown> = {};
    for (let index = 0; index < 10; index += 1) {
      last = await app.recordChange({ ...proposal, summary: `Change ${index}` });
    }
    const lastLimit = last.rateLimit as { remaining: number; used: number; limited: boolean };
    assert.equal(lastLimit.remaining, 0);
    assert.equal(lastLimit.used, 10);
    assert.equal(lastLimit.limited, true);
    const blocked = await app.recordChange({ ...proposal, summary: 'One too many' });
    assert.equal(blocked.rateLimited, true);
    assert.equal(blocked.storageWritten, false);
    assert.equal(blocked.commentWritten, false);
    assert.equal(blocked.retryAfterSeconds, 600);
    assert.equal(blocked.retryAt, new Date(1_000_000 + 600_000).toISOString());
    assert.equal(blocked.message, (blocked.errors as string[])[0]);
    assert.match(String(blocked.message), /Nothing was stored and no comment was posted\. Try again in 10 minutes/);
    assert.equal(comments.length, 10);
    const listed = await app.listReceipts({ issueKey: 'ENG-42' });
    assert.equal(listed.count, 10);
    assert.equal((listed.rateLimit as { limited: boolean }).limited, true);
    assert.match(String(listed.rateLimitMessage), /Rate limit reached for ENG-42/);
  });

  it('reports the remaining record budget without consuming it', async () => {
    const { app } = setup();
    const first = await app.recordChange(proposal);
    assert.deepEqual(
      { remaining: (first.rateLimit as { remaining: number }).remaining, used: (first.rateLimit as { used: number }).used },
      { remaining: 9, used: 1 },
    );
    const dup = await app.recordChange(proposal);
    assert.equal(dup.deduplicated, true);
    assert.equal((dup.rateLimit as { remaining: number }).remaining, 9);
    for (let index = 0; index < 3; index += 1) {
      const listed = await app.listReceipts({ issueKey: 'ENG-42' });
      assert.equal((listed.rateLimit as { remaining: number }).remaining, 9);
      assert.equal(listed.rateLimitMessage, '9 of 10 record attempts left for ENG-42 in the current 10-minute window.');
    }
  });

  it('still lists receipts when the rate window cannot be read', async () => {
    const { app, store } = setup();
    await app.recordChange(proposal);
    const original = store.get.bind(store);
    store.get = async (key: string) => {
      if (key.startsWith('rate:record:')) {
        throw new Error('kvs unavailable');
      }
      return original(key);
    };
    const listed = await app.listReceipts({ issueKey: 'ENG-42' });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.rateLimit, null);
    assert.equal(listed.rateLimitMessage, null);
  });
});

describe('createActions decide and verify', () => {
  it('approves a pending receipt when the caller is signed in', async () => {
    const { app } = setup();
    const recorded = await app.recordChange(proposal);
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;
    const denied = await app.decideFromPayload({
      issueKey: 'ENG-42',
      receiptId,
      decision: 'approve',
    });
    assert.equal(denied.ok, false);
    const decided = await app.decideFromPayload({
      issueKey: 'ENG-42',
      receiptId,
      decision: 'approve',
      context: { accountId: 'user-1' },
    });
    assert.equal(decided.ok, true);
    assert.equal((decided.receipt as { review?: { status?: string } }).review?.status, 'approved');
    const verified = await app.verifyReceipts({ issueKey: 'ENG-42' });
    assert.equal(verified.ok, true);
  });

  it('refuses a decision when the allow-list does not include the caller', async () => {
    const { app } = setup();
    await app.savePolicy({
      context: { accountId: 'policy-admin' },
      projectKey: 'ENG',
      approvalFromRisk: 'high',
      allowedAccountIds: 'allowed-1',
      requirePermission: 'none',
    });
    const recorded = await app.recordChange(proposal);
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;
    const denied = await app.decideFromPayload({
      issueKey: 'ENG-42',
      receiptId,
      decision: 'decline',
      context: { accountId: 'someone-else' },
    });
    assert.equal(denied.ok, false);
    assert.match(String((denied.errors as string[])[0]), /allow-list/);
  });
});

describe('createActions project list and policy', () => {
  it('aggregates receipts for a project and reports stats', async () => {
    const { app } = setup();
    await app.recordChange(proposal);
    await app.recordChange({
      issueKey: 'ENG-99',
      summary: 'Low risk note',
      riskLevel: 'low',
      confidence: 1,
      reasons: 'Docs only',
    });
    const listed = await app.listProjectReceipts({ projectKey: 'ENG' });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 2);
    assert.equal((listed.stats as { pending: number }).pending, 1);
  });

  it('lists a project in capped batches with truncated, message, and nextCursor', async () => {
    const store = memoryStore();
    const app = createActions({
      store,
      postComment: async () => ({ ok: true }),
      now: () => 1_000_000,
      scanLimits: { maxIssues: 2, pageSize: 2 },
    });
    for (const issue of ['ENG-1', 'ENG-2', 'ENG-3']) {
      await app.recordChange({ ...proposal, issueKey: issue, summary: `Change on ${issue}`, riskLevel: 'low' });
    }
    const first = await app.listProjectReceipts({ projectKey: 'ENG' });
    assert.equal(first.ok, true);
    assert.equal(first.count, 2);
    assert.equal(first.truncated, true);
    assert.deepEqual(first.truncatedReasons, ['issues']);
    assert.equal(typeof first.nextCursor, 'string');
    assert.match(String(first.message), /Truncated/);
    const second = await app.listProjectReceipts({ projectKey: 'ENG', cursor: first.nextCursor });
    assert.equal(second.count, 1);
    assert.equal(second.truncated, false);
    assert.equal(second.nextCursor, null);
    assert.deepEqual(second.issueKeys, ['ENG-3']);
  });

  it('rejects a project list without a valid project key', async () => {
    const { app } = setup();
    const listed = await app.listProjectReceipts({ projectKey: 'not a key' });
    assert.equal(listed.ok, false);
    assert.equal(listed.truncated, false);
  });

  it('exports a whole project as CSV through the shared exporter', async () => {
    const { app } = setup();
    await app.recordChange(proposal);
    await app.recordChange({
      issueKey: 'ENG-99',
      summary: 'Low risk, with "quotes", and commas',
      riskLevel: 'low',
      confidence: 1,
      reasons: 'Docs only',
    });
    await app.recordChange({ ...proposal, issueKey: 'OPS-1', summary: 'Other project' });
    const exported = await app.exportProjectReceipts({ projectKey: 'ENG', format: 'CSV' });
    assert.equal(exported.ok, true);
    assert.equal(exported.format, 'csv');
    assert.equal(exported.filename, 'change-receipts-ENG.csv');
    assert.equal(exported.count, 2);
    assert.equal(exported.issueCount, 2);
    assert.equal(exported.truncated, false);
    const lines = String(exported.content).trim().split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0]!, /^receiptId,issueKey,timestamp,result,riskLevel/);
    assert.ok(lines.some((line) => line.includes('"Low risk, with ""quotes"", and commas"')));
    assert.ok(!String(exported.content).includes('Other project'));
    const filtered = await app.exportProjectReceipts({ projectKey: 'ENG', format: 'csv', riskLevel: 'high' });
    assert.equal(filtered.count, 1);
    const json = await app.exportProjectReceipts({ projectKey: 'ENG' });
    assert.equal(json.format, 'json');
    assert.equal(JSON.parse(String(json.content)).length, 2);
    const bad = await app.exportProjectReceipts({ projectKey: '' });
    assert.equal(bad.ok, false);
  });

  it('saves and loads a schema-checked default policy', async () => {
    const { app } = setup();
    const saved = await app.savePolicy({
      context: { accountId: 'policy-admin' },
      approvalFromRisk: 'critical',
      requirePermission: 'ADMINISTER_PROJECTS',
    });
    assert.equal(saved.ok, true);
    const loaded = await app.getPolicy({});
    assert.equal((loaded.policy as { approvalFromRisk: string }).approvalFromRisk, 'critical');
    assert.equal(loaded.source, 'default');
  });
});
