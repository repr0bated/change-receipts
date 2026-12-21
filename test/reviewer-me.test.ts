/**
 * Reviewer filter "me" (2.24.0). Rovo users ask "show the receipts I approved", but the agent has no
 * way to know the user's Atlassian account id, and the 2.23.0 identity rule says never to ask for it.
 * A decidedBy of "me" (also @me, myself, mine, current user, currentUser()) now resolves to the
 * caller's account id from the Forge context only. With no signed-in caller the filter is refused,
 * never dropped, so "my approvals" is never shown as everyone's.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { isSelfReviewerToken, resolveSelfReviewer } from '../src/core/filter.js';
import { guardRovoActions, interpretVisibility } from '../src/core/rovo-access.js';
import { memoryStore } from '../src/core/storage.js';

const ME = '5b10ac8d82e05b22cc7d4ef5';
const OTHER = '712020:other-person';
const rovoContext = {
  cloudId: '7607d59e-650b-4c16-adcf-c19d17c915ac',
  jira: { resourceType: 'issue', issueKey: 'ENG-1', projectKey: 'ENG' },
};

function setup() {
  const store = memoryStore({});
  const app = createActions({
    store,
    postComment: async () => ({ ok: true }),
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-14T17:00:00Z'),
    log: () => undefined,
  });
  const rovo = guardRovoActions(
    {
      recordChange: app.recordChange,
      listReceipts: app.listReceipts,
      decideReceipt: app.decideFromPayload,
      verifyReceipts: app.verifyReceipts,
      exportReceipts: app.exportReceipts,
      listProjectReceipts: app.listProjectReceipts,
    },
    {
      canViewIssue: async (key) => interpretVisibility(key.startsWith('ENG-') ? 200 : 404),
      canViewProject: async (key) => interpretVisibility(key === 'ENG' ? 200 : 404),
      log: () => undefined,
    },
  );
  return { app, rovo, store };
}

async function seedDecisions(rovo: ReturnType<typeof setup>['rovo']) {
  const ids: Record<string, string> = {};
  for (const [label, reviewer] of [
    ['mine', ME],
    ['theirs', OTHER],
  ] as const) {
    const recorded = await rovo.recordChange(
      { summary: 'Change ' + label, riskLevel: 'high', confidence: 0.9, reasons: 'Reason for ' + label, context: rovoContext },
      { principal: { accountId: OTHER } },
    );
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;
    const decided = await rovo.decideReceipt(
      { receiptId, decision: 'approve', context: rovoContext },
      { principal: { accountId: reviewer } },
    );
    assert.equal(decided.ok, true, JSON.stringify(decided));
    ids[label] = receiptId;
  }
  return ids;
}

type Listed = { receipts: { receiptId: string; review?: { decidedBy?: string } }[]; filter?: { decidedBy?: string } };

describe('self reviewer tokens', () => {
  it('recognizes me-words case-insensitively and nothing else', () => {
    for (const word of ['me', 'Me', ' ME ', '@me', 'myself', 'mine', 'current user', 'Current  User', 'currentUser()', 'currentuser']) {
      assert.equal(isSelfReviewerToken(word), true, word);
    }
    for (const word of ['', 'meg', 'name', ME, 'me,you', 'not me', undefined, 42, null]) {
      assert.equal(isSelfReviewerToken(word), false, String(word));
    }
  });

  it('resolves only to the caller and refuses without one', () => {
    assert.deepEqual(resolveSelfReviewer({ decidedBy: 'me', riskLevel: 'high' }, ME), {
      ok: true,
      input: { decidedBy: ME, riskLevel: 'high' },
      resolvedSelf: true,
    });
    const plain = { decidedBy: OTHER };
    assert.deepEqual(resolveSelfReviewer(plain, ME), { ok: true, input: plain, resolvedSelf: false });
    const refused = resolveSelfReviewer({ decidedBy: '@me' }, undefined);
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? '' : refused.error, /signed-in caller/);
  });
});

describe('decidedBy "me" through the Rovo actions', () => {
  it('list-receipts returns only the caller\'s decisions and echoes the resolved id', async () => {
    const { rovo } = setup();
    const ids = await seedDecisions(rovo);
    const listed = (await rovo.listReceipts({ decidedBy: 'me', context: rovoContext }, { principal: { accountId: ME } })) as unknown as Listed;
    assert.deepEqual(listed.receipts.map((r) => r.receiptId), [ids.mine]);
    assert.equal(listed.filter?.decidedBy, ME);
    const theirs = (await rovo.listReceipts({ decidedBy: 'Me', context: rovoContext }, { principal: { accountId: OTHER } })) as unknown as Listed;
    assert.deepEqual(theirs.receipts.map((r) => r.receiptId), [ids.theirs]);
  });

  it('a forged payload account id never answers "me"', async () => {
    const { rovo } = setup();
    await seedDecisions(rovo);
    const forged = await rovo.listReceipts(
      { decidedBy: 'myself', context: { ...rovoContext, accountId: ME } },
      undefined,
    );
    assert.equal(forged.ok, false);
    assert.match(String((forged.filterErrors as string[])[0]), /signed-in caller/);
    assert.deepEqual(forged.receipts, []);
  });

  it('list-project-receipts and export-receipts honour "me"', async () => {
    const { rovo } = setup();
    const ids = await seedDecisions(rovo);
    const project = (await rovo.listProjectReceipts(
      { projectKey: 'ENG', decidedBy: 'current user', context: rovoContext },
      { principal: { accountId: ME } },
    )) as unknown as Listed;
    assert.deepEqual(project.receipts.map((r) => r.receiptId), [ids.mine]);

    const exported = await rovo.exportReceipts({ format: 'csv', decidedBy: '@me', context: rovoContext }, { principal: { accountId: ME } });
    assert.equal(exported.ok, true, JSON.stringify(exported));
    const content = String(exported.content);
    assert.ok(content.includes(ids.mine!), 'own receipt exported');
    assert.ok(!content.includes(ids.theirs!), 'other reviewer receipt not exported');

    const anonymous = await rovo.exportReceipts({ format: 'json', decidedBy: 'me', context: rovoContext }, undefined);
    assert.equal(anonymous.ok, false);
    assert.equal(anonymous.content, undefined, 'nothing exported without a caller');
  });

  it('a literal account id still filters as before', async () => {
    const { rovo } = setup();
    const ids = await seedDecisions(rovo);
    const listed = (await rovo.listReceipts({ decidedBy: OTHER, context: rovoContext }, { principal: { accountId: ME } })) as unknown as Listed;
    assert.deepEqual(listed.receipts.map((r) => r.receiptId), [ids.theirs]);
  });
});

describe('saved filters keep "me"', () => {
  it('stores the literal word so the saved filter follows the user, and applying it resolves', async () => {
    const { app, rovo } = setup();
    const ids = await seedDecisions(rovo);
    const me = { context: { accountId: ME } };
    const saved = await app.saveFilters({ ...me, surface: 'issue', issueKey: 'ENG-1', decidedBy: 'me' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal((saved.filter as { decidedBy?: string }).decidedBy, 'me');
    const loaded = await app.getSavedFilters({ ...me, surface: 'issue', issueKey: 'ENG-1' });
    const filter = loaded.filter as { decidedBy?: string };
    assert.equal(filter.decidedBy, 'me');
    const listed = (await app.listReceipts({ ...me, issueKey: 'ENG-1', ...filter })) as unknown as Listed;
    assert.deepEqual(listed.receipts.map((r) => r.receiptId), [ids.mine]);
  });
});
