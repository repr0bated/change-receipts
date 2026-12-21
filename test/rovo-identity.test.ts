/**
 * Rovo caller identity (2.23.0). Forge calls a Rovo action or MCP tool as `handler(payload, context)`.
 * The payload carries the action inputs plus the product context (cloudId, jira issue/project); the
 * caller's account id is only in the second argument, as `context.principal.accountId`. Before 2.23.0
 * the Rovo entry points dropped that second argument and the action layer looked for the caller in
 * `payload.context.accountId`, which Rovo never fills, so every agent or MCP `decide-receipt` was
 * refused as `not_signed_in`, even for an allowed reviewer.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import {
  guardRovoActions,
  interpretVisibility,
  principalAccountId,
  withInvocationIdentity,
} from '../src/core/rovo-access.js';
import { memoryStore } from '../src/core/storage.js';

const REVIEWER = '5b10ac8d82e05b22cc7d4ef5';
const OTHER = '712020:other-person';

/** What Rovo sends in the payload for an agent opened on issue ENG-1 (Forge action docs shape). */
const rovoContext = {
  cloudId: '7607d59e-650b-4c16-adcf-c19d17c915ac',
  moduleKey: 'decide-receipt',
  jira: { url: 'https://example.atlassian.net/browse/ENG-1', resourceType: 'issue', issueKey: 1, issueId: 123, projectKey: 'ENG', projectId: 5678 },
};

const highRisk = {
  summary: 'Rotate the production signing key',
  riskLevel: 'high',
  confidence: 0.9,
  reasons: 'Key is 2 years old; rotation runbook tested',
};

function setup(seed: Record<string, unknown> = {}) {
  const store = memoryStore(seed);
  const comments: string[] = [];
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-14T11:00:00Z'),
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
  return { app, rovo, comments, store };
}

async function pendingReceiptId(rovo: ReturnType<typeof setup>['rovo']): Promise<string> {
  const recorded = await rovo.recordChange({ ...highRisk, context: rovoContext }, { principal: { accountId: OTHER } });
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const receipt = recorded.receipt as { receiptId: string; review?: { status: string } };
  assert.equal(receipt.review?.status, 'pending');
  return receipt.receiptId;
}

describe('principalAccountId and withInvocationIdentity', () => {
  it('reads the caller only from invocation.principal.accountId', () => {
    assert.equal(principalAccountId({ principal: { accountId: ` ${REVIEWER} ` } }), REVIEWER);
    assert.equal(principalAccountId({ principal: { accountId: '' } }), undefined);
    assert.equal(principalAccountId({ principal: { accountId: 42 } }), undefined);
    assert.equal(principalAccountId({ principal: null }), undefined);
    assert.equal(principalAccountId({ accountId: REVIEWER }), undefined, 'a top-level accountId is not the principal');
    assert.equal(principalAccountId({ actorAccountId: REVIEWER }), undefined, 'the impersonating admin is not the principal');
    assert.equal(principalAccountId(undefined), undefined);
    assert.equal(principalAccountId(null), undefined);
  });

  it('drops any payload accountId, keeps the Jira product context, and does not mutate the payload', () => {
    const payload = { receiptId: 'r1', context: { ...rovoContext, accountId: OTHER } };
    const shaped = withInvocationIdentity(payload, { principal: { accountId: REVIEWER } });
    assert.equal(shaped.context?.accountId, REVIEWER);
    assert.deepEqual(shaped.context?.jira, rovoContext.jira);
    assert.equal(shaped.receiptId, 'r1');
    assert.equal(payload.context.accountId, OTHER, 'input payload untouched');

    const anonymous = withInvocationIdentity(payload, undefined);
    assert.equal(anonymous.context?.accountId, undefined, 'a payload-supplied accountId never counts');
    assert.deepEqual(anonymous.context?.jira, rovoContext.jira);

    assert.deepEqual(withInvocationIdentity(undefined, undefined), { context: {} });
    assert.deepEqual(withInvocationIdentity(null, { principal: { accountId: REVIEWER } }), { context: { accountId: REVIEWER } });
  });
});

describe('Rovo decide-receipt with the Forge invocation context', () => {
  it('lets an allowed reviewer approve from the agent (account id from principal, issue from Rovo context)', async () => {
    const { rovo, comments } = setup();
    const receiptId = await pendingReceiptId(rovo);
    const decided = await rovo.decideReceipt(
      { receiptId, decision: 'approve', note: 'Runbook checked', context: rovoContext },
      { principal: { accountId: REVIEWER } },
    );
    assert.equal(decided.ok, true, JSON.stringify(decided.errors ?? decided));
    const review = (decided.receipt as { review?: { status: string; decidedBy?: string } }).review;
    assert.equal(review?.status, 'approved');
    assert.equal(review?.decidedBy, REVIEWER);
    assert.equal(comments.length, 2);
    assert.match(comments[1]!, /Review: approved/);
    const listed = await rovo.listReceipts({ context: rovoContext }, { principal: { accountId: REVIEWER } });
    assert.equal(listed.pendingCount, 0);
  });

  it('works with an explicit issueKey input and no Rovo product context (MCP tool from Rovo Studio)', async () => {
    const { rovo } = setup();
    const receiptId = await pendingReceiptId(rovo);
    const decided = await rovo.decideReceipt(
      { issueKey: 'eng-1', receiptId, decision: 'decline' },
      { principal: { accountId: REVIEWER } },
    );
    assert.equal(decided.ok, true, JSON.stringify(decided.errors ?? decided));
    assert.equal((decided.receipt as { review?: { status: string } }).review?.status, 'declined');
  });

  it('refuses as not_signed_in when there is no principal, even if the payload claims an account id', async () => {
    const { rovo, app, comments } = setup();
    const receiptId = await pendingReceiptId(rovo);
    const refused = await rovo.decideReceipt(
      { receiptId, decision: 'approve', context: { ...rovoContext, accountId: REVIEWER } },
      undefined,
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'not_signed_in');
    assert.equal(refused.storageWritten, false);
    assert.equal(comments.length, 1, 'no decision comment');
    assert.equal((await app.listReceipts({ issueKey: 'ENG-1' })).pendingCount, 1, 'still pending');
  });

  it('checks the allow-list against the principal, not a payload-supplied account id', async () => {
    const { rovo, app } = setup({
      'policy:project:ENG': { schemaVersion: 'risk-policy/v1', approvalFromRisk: 'high', allowedAccountIds: [REVIEWER] },
    });
    const receiptId = await pendingReceiptId(rovo);
    const spoofed = await rovo.decideReceipt(
      { receiptId, decision: 'approve', context: { ...rovoContext, accountId: REVIEWER } },
      { principal: { accountId: OTHER } },
    );
    assert.equal(spoofed.ok, false);
    assert.equal(spoofed.code, 'not_on_allow_list');
    assert.equal((await app.listReceipts({ issueKey: 'ENG-1' })).pendingCount, 1);

    const allowed = await rovo.decideReceipt(
      { receiptId, decision: 'approve', context: rovoContext },
      { principal: { accountId: REVIEWER } },
    );
    assert.equal(allowed.ok, true, JSON.stringify(allowed.errors ?? allowed));
  });

  it('still runs the Jira visibility gate before anything else', async () => {
    const { rovo } = setup();
    const refused = await rovo.decideReceipt(
      { issueKey: 'SEC-9', receiptId: 'x', decision: 'approve' },
      { principal: { accountId: REVIEWER } },
    );
    assert.equal(refused.code, 'issue_not_visible');
  });
});

describe('Forge entry-point wiring', () => {
  it('passes the second Forge argument through every Rovo export in src/actions.ts', () => {
    const source = readFileSync(new URL('../src/actions.ts', import.meta.url), 'utf8');
    for (const name of ['RecordChange', 'ListReceipts', 'DecideReceipt', 'VerifyReceipts', 'ExportReceipts', 'ListProjectReceipts']) {
      const method = name[0]!.toLowerCase() + name.slice(1);
      const pattern = new RegExp(
        `export const rovo${name} = \\(payload: ActionPayload, context\\?: InvocationContext\\) => rovo\\.${method}\\(payload, context\\);`,
      );
      assert.match(source, pattern, `rovo${name} must forward (payload, context)`);
    }
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    assert.match(index, /rovoDecideReceipt as decideReceipt/);
  });
});
