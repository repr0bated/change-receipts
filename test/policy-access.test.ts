/**
 * Who may change a risk policy. All three UI modules share one resolver function, so before 2.15.0
 * anyone who could open the issue panel could invoke('savePolicy') directly, loosen the approval
 * gate (or put themselves on the allow-list) and approve their own high-risk receipt.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { canEditPolicy, type PermissionLookup } from '../src/core/permissions.js';
import { storageKeyForDefaultPolicy, storageKeyForProjectPolicy } from '../src/core/policy.js';
import { memoryStore } from '../src/core/storage.js';

type Answer = boolean | PermissionLookup | Error;

function setup(options: { global?: Answer; project?: Answer; noLookups?: boolean } = {}) {
  const inner = memoryStore();
  const writes: string[] = [];
  const store = {
    ...inner,
    set: async (key: string, value: unknown) => {
      writes.push(key);
      return inner.set(key, value);
    },
  };
  const calls = { global: 0, project: 0 };
  const events: string[] = [];
  const answer = async (value: Answer | undefined) => {
    if (value instanceof Error) throw value;
    return value ?? false;
  };
  const app = createActions({
    store,
    postComment: async () => ({ ok: true }),
    ...(options.noLookups
      ? {}
      : {
          hasGlobalPermission: async () => {
            calls.global += 1;
            return answer(options.global);
          },
          hasProjectPermission: async () => {
            calls.project += 1;
            return answer(options.project);
          },
        }),
    now: () => 3_000_000,
    log: (_level, event) => {
      events.push(event.event);
    },
  });
  return { app, store, writes, calls, events };
}

const loosen = { approvalFromRisk: 'critical', allowedAccountIds: 'attacker', requirePermission: 'none' };

describe('canEditPolicy (pure)', () => {
  const granted: PermissionLookup = { status: 'granted' };
  const denied: PermissionLookup = { status: 'denied' };

  it('needs a signed-in account', () => {
    assert.equal(canEditPolicy({ globalLookup: granted }, 'default').code, 'not_signed_in');
    assert.equal(canEditPolicy({ accountId: '  ', globalLookup: granted }, 'project').code, 'not_signed_in');
  });

  it('default policy: Jira administrators only', () => {
    assert.equal(canEditPolicy({ accountId: 'a', globalLookup: granted }, 'default').allowed, true);
    const no = canEditPolicy({ accountId: 'a', globalLookup: denied, projectLookup: granted }, 'default');
    assert.equal(no.allowed, false);
    assert.equal(no.code, 'missing_permission');
    assert.match(no.reason ?? '', /Jira administrator/);
  });

  it('project policy: project administrators or Jira administrators', () => {
    assert.equal(canEditPolicy({ accountId: 'a', globalLookup: denied, projectLookup: granted }, 'project').allowed, true);
    assert.equal(canEditPolicy({ accountId: 'a', globalLookup: granted }, 'project').allowed, true);
    assert.equal(canEditPolicy({ accountId: 'a', globalLookup: denied, projectLookup: denied }, 'project').code, 'missing_permission');
  });

  it('fails closed and honest when Jira cannot answer', () => {
    const refused = canEditPolicy({ accountId: 'a', globalLookup: { status: 'unavailable', httpStatus: 403 } }, 'default');
    assert.equal(refused.allowed, false);
    assert.equal(refused.code, 'permission_unavailable');
    assert.equal(refused.retryable, false);
    assert.match(refused.reason ?? '', /Could not confirm/);
    const busy = canEditPolicy(
      { accountId: 'a', globalLookup: denied, projectLookup: { status: 'unavailable', httpStatus: 503 } },
      'project',
    );
    assert.equal(busy.code, 'permission_unavailable');
    assert.equal(busy.retryable, true);
    assert.equal(canEditPolicy({ accountId: 'a' }, 'default').code, 'permission_unavailable');
  });
});

describe('savePolicy authorization', () => {
  it('refuses a caller with no account id and stores nothing', async () => {
    const { app, writes, calls } = setup({ global: true });
    const saved = await app.savePolicy({ ...loosen });
    assert.equal(saved.ok, false);
    assert.equal(saved.code, 'not_signed_in');
    assert.equal(saved.stored, false);
    assert.deepEqual(writes, []);
    assert.equal(calls.global, 0, 'no Jira lookup without an account');
  });

  it('blocks the issue-panel takeover: a non-admin cannot loosen the gate and approve their own receipt', async () => {
    const { app, store, writes, events } = setup({ global: false, project: false });
    const recorded = await app.recordChange({
      issueKey: 'ENG-9',
      summary: 'Open the prod firewall',
      riskLevel: 'high',
      confidence: 0.9,
      reasons: 'Faster deploys',
    });
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;
    writes.length = 0;

    for (const payload of [{ ...loosen }, { ...loosen, projectKey: 'ENG' }]) {
      const saved = await app.savePolicy({ ...payload, context: { accountId: 'attacker' } });
      assert.equal(saved.ok, false);
      assert.equal(saved.code, 'missing_permission');
      assert.equal(saved.retryable, false);
      assert.equal(saved.stored, false);
    }
    assert.deepEqual(writes, []);
    assert.equal(await store.get(storageKeyForDefaultPolicy()), undefined);
    assert.equal(await store.get(storageKeyForProjectPolicy('ENG')), undefined);
    assert.equal(events.filter((e) => e === 'policy_save_denied').length, 2);

    // The built-in policy still holds: the receipt stays pending until a real reviewer decides.
    const listed = await app.listReceipts({ issueKey: 'ENG-9' });
    assert.equal(listed.pendingCount, 1);
    assert.ok(receiptId);
  });

  it('lets a project administrator save that project policy but not the default', async () => {
    const { app, store, calls } = setup({ global: false, project: true });
    const project = await app.savePolicy({ projectKey: 'ENG', approvalFromRisk: 'medium', context: { accountId: 'pa' } });
    assert.equal(project.ok, true);
    assert.equal(calls.global, 1);
    assert.equal(calls.project, 1);
    assert.equal((await store.get(storageKeyForProjectPolicy('ENG')) as { approvalFromRisk: string }).approvalFromRisk, 'medium');
    const fallback = await app.savePolicy({ approvalFromRisk: 'medium', context: { accountId: 'pa' } });
    assert.equal(fallback.ok, false);
    assert.equal(fallback.code, 'missing_permission');
    assert.equal(await store.get(storageKeyForDefaultPolicy()), undefined);
  });

  it('lets a Jira administrator save both with one lookup each', async () => {
    const { app, calls } = setup({ global: { status: 'granted', httpStatus: 200 } });
    assert.equal((await app.savePolicy({ approvalFromRisk: 'critical', context: { accountId: 'admin' } })).ok, true);
    assert.equal((await app.savePolicy({ projectKey: 'OPS', approvalFromRisk: 'medium', context: { accountId: 'admin' } })).ok, true);
    assert.equal(calls.global, 2);
    assert.equal(calls.project, 0, 'project lookup skipped once the Jira admin check passed');
  });

  it('reports permission_unavailable (not "you lack it") when Jira refuses or errors, and stores nothing', async () => {
    const refused = setup({ global: { status: 'unavailable', httpStatus: 403, detail: 'Jira refused the permission lookup (HTTP 403).' } });
    const r = await refused.app.savePolicy({ approvalFromRisk: 'critical', context: { accountId: 'admin' } });
    assert.equal(r.code, 'permission_unavailable');
    assert.equal(r.retryable, false);
    assert.match(String((r.errors as string[])[0]), /HTTP 403/);
    assert.deepEqual(refused.writes, []);
    assert.ok(refused.events.includes('policy_permission_check_failed'));

    const thrown = setup({ global: false, project: new Error('socket hang up') });
    const t = await thrown.app.savePolicy({ projectKey: 'ENG', approvalFromRisk: 'medium', context: { accountId: 'pa' } });
    assert.equal(t.code, 'permission_unavailable');
    assert.equal(t.retryable, true);
    assert.deepEqual(thrown.writes, []);

    const none = setup({ noLookups: true });
    const n = await none.app.savePolicy({ approvalFromRisk: 'critical', context: { accountId: 'admin' } });
    assert.equal(n.code, 'permission_unavailable');
    assert.deepEqual(none.writes, []);
  });

  it('never saves the default policy when an invalid project key was sent', async () => {
    const { app, writes, calls } = setup({ global: true });
    const bad = await app.savePolicy({ projectKey: 'not a key', approvalFromRisk: 'critical', context: { accountId: 'admin' } });
    assert.equal(bad.ok, false);
    assert.match(String((bad.errors as string[])[0]), /valid Jira project key/);
    assert.deepEqual(writes, []);
    assert.equal(calls.global, 0);
  });

  it('still reports schema errors for an invalid policy without saving', async () => {
    const { app, writes } = setup({ global: true });
    const bad = await app.savePolicy({ approvalFromRisk: 'whenever', context: { accountId: 'admin' } });
    assert.equal(bad.ok, false);
    assert.deepEqual(writes, []);
  });
});

describe('policyAccess (read-only)', () => {
  it('matches what savePolicy would do and writes nothing', async () => {
    const { app, writes } = setup({ global: false, project: true });
    const project = await app.policyAccess({ projectKey: 'ENG', context: { accountId: 'pa' } });
    assert.equal(project.ok, true);
    assert.equal(project.scope, 'project');
    assert.equal(project.canEdit, true);
    const fallback = await app.policyAccess({ context: { accountId: 'pa' } });
    assert.equal(fallback.scope, 'default');
    assert.equal(fallback.canEdit, false);
    assert.equal(fallback.code, 'missing_permission');
    assert.match(String(fallback.message), /Jira administrator/);
    assert.equal((await app.policyAccess({ projectKey: 'not a key', context: { accountId: 'pa' } })).ok, false);
    assert.deepEqual(writes, []);
  });
});

describe('resolver wiring', () => {
  const source = readFileSync(new URL('../src/resolver.ts', import.meta.url), 'utf8');

  it('passes only the Forge context account id to savePolicy and policyAccess', () => {
    const save = source.slice(source.indexOf("resolver.define('savePolicy'"), source.indexOf("resolver.define('policyAccess'"));
    assert.match(save, /context: \{ accountId: request\.context\?\.accountId \}/);
    assert.doesNotMatch(save, /payload\?\.context|payload\?\.accountId/);
    const access = source.slice(source.indexOf("resolver.define('policyAccess'"));
    assert.match(access, /context: \{ accountId: request\.context\?\.accountId \}/);
  });

  it('the Configure and project pages ask policyAccess and disable Save when refused', () => {
    for (const file of ['admin.jsx', 'project.jsx']) {
      const ui = readFileSync(new URL(`../src/frontend/${file}`, import.meta.url), 'utf8');
      assert.match(ui, /invoke\('policyAccess'/, file);
      // 2.25.0: Save goes through policySaveBlock, which returns 'read_only' when canEdit is false
      // (and also blocks while the stored policy is loading or failed to load; see policy-load-guard.test.ts).
      assert.match(ui, /policySaveBlock\(\{[^}]*access[^}]*\}\)/, file);
      assert.match(ui, /onClick=\{save\} isDisabled=\{[a-zA-Z]+ !== null\}/, file);
      assert.match(ui, /ui\.common\.policyReadOnlyTitle/, file);
    }
  });
});
