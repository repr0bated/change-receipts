import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { canDecide, interpretMyPermissions, lookupFailed, normalizeLookup } from '../src/core/permissions.js';
import { DEFAULT_POLICY } from '../src/core/policy.js';
import { memoryStore } from '../src/core/storage.js';

const adminOnly = { ...DEFAULT_POLICY, requirePermission: 'ADMINISTER_PROJECTS' as const };

describe('interpretMyPermissions', () => {
  it('maps a 200 answer to granted or denied', () => {
    const body = (have: boolean) => ({ permissions: { ADMINISTER_PROJECTS: { havePermission: have } } });
    assert.equal(interpretMyPermissions(200, body(true), 'ADMINISTER_PROJECTS').status, 'granted');
    assert.equal(interpretMyPermissions(200, body(false), 'ADMINISTER_PROJECTS').status, 'denied');
  });

  it('treats a 200 without the permission entry as unavailable, not denied', () => {
    const lookup = interpretMyPermissions(200, { permissions: {} }, 'ADMINISTER_PROJECTS');
    assert.equal(lookup.status, 'unavailable');
    assert.match(lookup.detail ?? '', /did not report ADMINISTER_PROJECTS/);
    assert.equal(interpretMyPermissions(200, null, 'ADMINISTER_PROJECTS').status, 'unavailable');
    assert.equal(
      interpretMyPermissions(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: 'yes' } } }, 'ADMINISTER_PROJECTS').status,
      'unavailable',
    );
  });

  it('maps non-200 statuses to unavailable with the HTTP status', () => {
    for (const status of [401, 403, 404, 429, 500, 503, 302]) {
      const lookup = interpretMyPermissions(status, null, 'ADMINISTER_PROJECTS');
      assert.equal(lookup.status, 'unavailable');
      assert.equal(lookup.httpStatus, status);
      assert.match(lookup.detail ?? '', new RegExp(String(status)));
    }
  });
});

describe('normalizeLookup and lookupFailed', () => {
  it('accepts legacy booleans and structured results, rejects junk', () => {
    assert.deepEqual(normalizeLookup(true), { status: 'granted' });
    assert.deepEqual(normalizeLookup(false), { status: 'denied' });
    assert.deepEqual(normalizeLookup({ status: 'unavailable', httpStatus: 403, detail: 'x' }), {
      status: 'unavailable',
      httpStatus: 403,
      detail: 'x',
    });
    assert.equal(normalizeLookup({ status: 'maybe' }), undefined);
    assert.equal(normalizeLookup(undefined), undefined);
  });

  it('turns a thrown error into unavailable', () => {
    const lookup = lookupFailed(new Error('socket hang up'));
    assert.equal(lookup.status, 'unavailable');
    assert.match(lookup.detail ?? '', /socket hang up/);
  });
});

describe('canDecide with a permission lookup', () => {
  it('returns stable codes', () => {
    assert.equal(canDecide({}).code, 'not_signed_in');
    assert.equal(canDecide({ accountId: 'u' }).code, 'allowed');
    assert.equal(canDecide({ accountId: 'u' }, { ...DEFAULT_POLICY, allowedAccountIds: ['x'] }).code, 'not_on_allow_list');
    assert.equal(canDecide({ accountId: 'u', permissionLookup: { status: 'denied' } }, adminOnly).code, 'missing_permission');
    assert.equal(canDecide({ accountId: 'u', permissionLookup: { status: 'granted' } }, adminOnly).allowed, true);
  });

  it('fails closed but honestly when the lookup is unavailable', () => {
    const forbidden = canDecide(
      { accountId: 'u', permissionLookup: interpretMyPermissions(403, null, 'ADMINISTER_PROJECTS') },
      adminOnly,
    );
    assert.equal(forbidden.allowed, false);
    assert.equal(forbidden.code, 'permission_unavailable');
    assert.equal(forbidden.retryable, false);
    assert.match(forbidden.reason ?? '', /Could not confirm/);
    assert.match(forbidden.reason ?? '', /HTTP 403/);
    assert.doesNotMatch(forbidden.reason ?? '', /is required to approve/);

    const throttled = canDecide(
      { accountId: 'u', permissionLookup: interpretMyPermissions(429, null, 'ADMINISTER_PROJECTS') },
      adminOnly,
    );
    assert.equal(throttled.retryable, true);
    assert.match(throttled.reason ?? '', /Try again/);
  });

  it('ignores the lookup when the policy does not require the permission', () => {
    assert.equal(canDecide({ accountId: 'u', permissionLookup: { status: 'unavailable' } }, DEFAULT_POLICY).allowed, true);
  });
});

const highRisk = {
  issueKey: 'OPS-7',
  summary: 'Rotate the production signing key',
  riskLevel: 'high',
  confidence: 0.9,
  reasons: 'Key is old',
};

function setup(lookup: () => Promise<unknown>) {
  const store = memoryStore();
  const comments: string[] = [];
  let calls = 0;
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: (async () => {
      calls += 1;
      return lookup();
    }) as never,
    hasGlobalPermission: async () => true,
    now: () => 2_000_000,
    log: () => undefined,
  });
  return { app, store, comments, calls: () => calls };
}

async function pendingReceiptId(app: ReturnType<typeof createActions>): Promise<string> {
  await app.savePolicy({ projectKey: 'OPS', approvalFromRisk: 'high', requirePermission: 'ADMINISTER_PROJECTS', context: { accountId: 'policy-admin' } });
  const recorded = await app.recordChange(highRisk);
  return (recorded.receipt as { receiptId: string }).receiptId;
}

describe('decide-receipt with Jira permission lookups', () => {
  it('does not store a decision when the lookup is unavailable and reports the code', async () => {
    const { app, comments } = setup(async () => ({ status: 'unavailable', httpStatus: 403, detail: 'Jira refused the permission lookup (HTTP 403).' }));
    const receiptId = await pendingReceiptId(app);
    const before = comments.length;
    const decided = await app.decideFromPayload({
      issueKey: 'OPS-7',
      receiptId,
      decision: 'approve',
      context: { accountId: 'admin-1' },
    });
    assert.equal(decided.ok, false);
    assert.equal(decided.code, 'permission_unavailable');
    assert.equal(decided.storageWritten, false);
    assert.match(String((decided.errors as string[])[0]), /HTTP 403/);
    assert.equal(comments.length, before);
    const listed = await app.listReceipts({ issueKey: 'OPS-7' });
    assert.equal(listed.pendingCount, 1);
  });

  it('treats a thrown lookup as unavailable and retryable', async () => {
    const { app } = setup(async () => {
      throw new Error('network down');
    });
    const receiptId = await pendingReceiptId(app);
    const decided = await app.decideFromPayload({ issueKey: 'OPS-7', receiptId, decision: 'decline', context: { accountId: 'a' } });
    assert.equal(decided.code, 'permission_unavailable');
    assert.equal(decided.retryable, true);
  });

  it('still accepts the legacy boolean lookup', async () => {
    const { app } = setup(async () => true);
    const receiptId = await pendingReceiptId(app);
    const decided = await app.decideFromPayload({ issueKey: 'OPS-7', receiptId, decision: 'approve', context: { accountId: 'a' } });
    assert.equal(decided.ok, true);
  });

  it('reports missing_permission for a clear Jira "no"', async () => {
    const { app } = setup(async () => ({ status: 'denied', httpStatus: 200 }));
    const receiptId = await pendingReceiptId(app);
    const decided = await app.decideFromPayload({ issueKey: 'OPS-7', receiptId, decision: 'approve', context: { accountId: 'a' } });
    assert.equal(decided.code, 'missing_permission');
  });

  it('skips the lookup for a caller without an account id', async () => {
    const { app, calls } = setup(async () => true);
    const receiptId = await pendingReceiptId(app);
    const decided = await app.decideFromPayload({ issueKey: 'OPS-7', receiptId, decision: 'approve' });
    assert.equal(decided.code, 'not_signed_in');
    assert.equal(calls(), 0);
  });
});

describe('decisionAccess (read-only)', () => {
  it('explains access before a click and writes nothing', async () => {
    const { app, store, calls } = setup(async () => ({ status: 'unavailable', httpStatus: 429 }));
    await app.savePolicy({ projectKey: 'OPS', approvalFromRisk: 'high', requirePermission: 'ADMINISTER_PROJECTS', context: { accountId: 'policy-admin' } });
    const snapshot = JSON.stringify(await store.queryPrefixPage('', { limit: 100 }));
    const access = await app.decisionAccess({ issueKey: 'OPS-7', context: { accountId: 'a' } });
    assert.equal(access.ok, true);
    assert.equal(access.canDecide, false);
    assert.equal(access.code, 'permission_unavailable');
    assert.equal(access.retryable, true);
    assert.equal(access.permissionCheck, 'unavailable');
    assert.equal(access.requirePermission, 'ADMINISTER_PROJECTS');
    assert.match(String(access.reviewer), /administer the project/);
    assert.equal(calls(), 1);
    assert.equal(JSON.stringify(await store.queryPrefixPage('', { limit: 100 })), snapshot);
  });

  it('does not call Jira when the policy needs no permission', async () => {
    const { app, calls } = setup(async () => true);
    const access = await app.decisionAccess({ projectKey: 'OPS', context: { accountId: 'a' } });
    assert.equal(access.canDecide, true);
    assert.equal(access.permissionCheck, 'not_needed');
    assert.equal(calls(), 0);
  });

  it('reports allow-list denials and rejects missing keys', async () => {
    const { app } = setup(async () => true);
    await app.savePolicy({ projectKey: 'OPS', approvalFromRisk: 'high', allowedAccountIds: 'someone-else', context: { accountId: 'policy-admin' } });
    const access = await app.decisionAccess({ issueKey: 'OPS-1', context: { accountId: 'a' } });
    assert.equal(access.code, 'not_on_allow_list');
    assert.equal(access.allowListSize, 1);
    const bad = await app.decisionAccess({});
    assert.equal(bad.ok, false);
  });
});
