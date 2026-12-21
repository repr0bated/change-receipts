/**
 * Settings storage failures (2.34.0). Since 2.28.0 / 2.30.0 every receipt path answers a failed
 * Forge KVS read or write with `code: storage_unavailable`, but the settings paths still threw a bare
 * error: `getPolicy`, `previewPolicy` of the saved policy, `savePolicy`, `saveFilters`, and
 * `clearSavedFilters` (`getSavedFilters` returned a generic "could not be read" with no code). The
 * Configure page and project page then showed Forge's generic invoke failure, and Clear said
 * "Filters cleared" even when the saved filter was still stored.
 *
 * Now each returns `ok: false`, `code: storage_unavailable`, `retryable: true`, `storagePhase`,
 * `settings: 'policy' | 'filters'`, and a message saying what was (not) changed. No receipt,
 * comment, or issue is touched, and Forge's consent error is still rethrown.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createActions, settingsStorageUnavailableResponse } from '../src/app.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';
import { clearedNoteKey, policyFormFromResponse, policySaveBlock, responseError } from '../src/frontend/shared.js';
import { createResolverHandler } from '../src/resolver.js';

const PROJECT = 'ENG';
const ISSUE = 'ENG-9';
const ADMIN = '712020:admin';

class ConsentNeeded extends Error {}

type Faults = {
  failGet?: (key: string) => boolean;
  failSet?: (key: string) => boolean;
  failDelete?: boolean;
  consent?: boolean;
};

function setup() {
  const base = memoryStore();
  const faults: Faults = {};
  const writes: string[] = [];
  const fail = (what: string) => {
    throw faults.consent ? new ConsentNeeded('consent required') : new Error(`KVS ${what} timed out`);
  };
  const store: KeyValueStore = {
    get: async (key) => {
      if (faults.failGet?.(key)) fail('read');
      return base.get(key);
    },
    set: async (key, value) => {
      if (faults.failSet?.(key)) fail('write');
      writes.push(`set:${key}`);
      return base.set(key, value);
    },
    delete: async (key) => {
      if (faults.failDelete) fail('delete');
      writes.push(`delete:${key}`);
      return base.delete!(key);
    },
    setIfAbsent: async (key, value, ttl) => {
      writes.push(`setIfAbsent:${key}`);
      return base.setIfAbsent!(key, value, ttl);
    },
    queryPrefixPage: async (prefix, page) => base.queryPrefixPage(prefix, page),
  };
  const comments: string[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    hasGlobalPermission: async () => true,
    now: () => Date.parse('2026-12-17T05:00:00Z'),
    log: (_level, entry) => logs.push(entry as Record<string, unknown>),
    isPlatformError: (error) => error instanceof ConsentNeeded,
  });
  return { app, base, faults, writes, comments, logs };
}

const failPolicy = (key: string) => key.startsWith('policy:');
const failFilters = (key: string) => key.startsWith('filters:');

function assertSettingsFailure(result: Record<string, unknown>, settings: 'policy' | 'filters', phase: 'read' | 'write') {
  assert.equal(result.ok, false);
  assert.equal(result.code, 'storage_unavailable');
  assert.equal(result.retryable, true);
  assert.equal(result.storagePhase, phase);
  assert.equal(result.settings, settings);
  assert.equal(result.readOnly, phase === 'read');
  assert.equal(result.stored, false);
  assert.equal(result.storageWritten, false);
  assert.equal(result.commentWritten, false);
  assert.deepEqual(result.errors, [result.message]);
  assert.match(String(result.message), /\(KVS (read|write|delete) timed out\)/);
  assert.match(String(result.message), /Try again in a moment\.$/);
}

describe('risk policy storage failures', () => {
  it('getPolicy (project) returns storage_unavailable with no policy, so the form is never filled with defaults', async () => {
    const env = setup();
    await env.base.set('policy:project:ENG', { approvalFromRisk: 'medium', allowedAccountIds: [ADMIN] });
    env.faults.failGet = failPolicy;
    const result = await env.app.getPolicy({ projectKey: PROJECT });
    assertSettingsFailure(result, 'policy', 'read');
    assert.equal(result.policy, null);
    assert.equal(result.source, null);
    assert.equal(result.projectKey, PROJECT);
    assert.match(String(result.message), /could not read the risk policy for project ENG/);
    assert.match(String(result.message), /Save policy stays off until the stored policy loads/);
    assert.deepEqual(env.writes, []);
    assert.ok(env.logs.some((entry) => entry.event === 'settings_read_failed' && entry.projectKey === PROJECT));
    // The page helpers keep Save off and show the server message.
    const parsed = policyFormFromResponse(result);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, result.message);
    assert.equal(policySaveBlock({ loadState: 'failed', access: { canEdit: true }, saving: false }), 'load_failed');
  });

  it('getPolicy (default) names the default policy', async () => {
    const env = setup();
    env.faults.failGet = failPolicy;
    const result = await env.app.getPolicy({});
    assertSettingsFailure(result, 'policy', 'read');
    assert.equal(result.projectKey, null);
    assert.match(String(result.message), /could not read the default risk policy/);
  });

  it('getPolicy recovers once storage answers again', async () => {
    const env = setup();
    await env.base.set('policy:default', { approvalFromRisk: 'critical' });
    env.faults.failGet = failPolicy;
    assert.equal((await env.app.getPolicy({})).ok, false);
    env.faults.failGet = undefined;
    const ok = await env.app.getPolicy({});
    assert.equal(ok.ok, true);
    assert.equal(ok.source, 'default');
    assert.equal((ok.policy as { approvalFromRisk: string }).approvalFromRisk, 'critical');
  });

  it('getPolicy source is unchanged on the healthy path (project, default, builtin)', async () => {
    const env = setup();
    assert.equal((await env.app.getPolicy({ projectKey: PROJECT })).source, 'builtin');
    await env.base.set('policy:default', { approvalFromRisk: 'medium' });
    assert.equal((await env.app.getPolicy({ projectKey: PROJECT })).source, 'default');
    await env.base.set('policy:project:ENG', { approvalFromRisk: 'critical' });
    assert.equal((await env.app.getPolicy({ projectKey: PROJECT })).source, 'project');
  });

  it('savePolicy write failure stores nothing and says the previous policy still applies', async () => {
    const env = setup();
    await env.base.set('policy:project:ENG', { approvalFromRisk: 'medium', allowedAccountIds: [ADMIN] });
    env.faults.failSet = failPolicy;
    const result = await env.app.savePolicy({
      projectKey: PROJECT,
      approvalFromRisk: 'critical',
      context: { accountId: ADMIN },
    });
    assertSettingsFailure(result, 'policy', 'write');
    assert.match(String(result.message), /could not save the risk policy for project ENG/);
    assert.match(String(result.message), /previously stored policy still applies/);
    assert.deepEqual(await env.base.get('policy:project:ENG'), { approvalFromRisk: 'medium', allowedAccountIds: [ADMIN] });
    assert.ok(!env.logs.some((entry) => entry.event === 'policy_saved'));
    assert.ok(env.logs.some((entry) => entry.event === 'settings_write_failed'));
  });

  it('savePolicy still checks validation and permission before touching storage', async () => {
    const env = setup();
    env.faults.failSet = failPolicy;
    const invalid = await env.app.savePolicy({ approvalFromRisk: 'sometimes', context: { accountId: ADMIN } });
    assert.equal(invalid.ok, false);
    assert.notEqual(invalid.code, 'storage_unavailable');
    const anonymous = await env.app.savePolicy({ approvalFromRisk: 'high' });
    assert.equal(anonymous.ok, false);
    assert.notEqual(anonymous.code, 'storage_unavailable');
  });

  it('previewPolicy of the saved policy returns a dry-run storage_unavailable; a draft preview needs no read', async () => {
    const env = setup();
    env.faults.failGet = failPolicy;
    const saved = await env.app.previewPolicy({ projectKey: PROJECT });
    assertSettingsFailure(saved, 'policy', 'read');
    assert.equal(saved.dryRun, true);
    assert.equal(saved.commented, false);
    const draft = await env.app.previewPolicy({ projectKey: PROJECT, approvalFromRisk: 'medium', summary: 'x', riskLevel: 'medium', confidence: 0.9, reasons: 'r' });
    assert.equal(draft.ok, true);
    assert.equal(draft.source, 'draft');
    assert.deepEqual(env.writes, []);
    assert.equal(env.comments.length, 0);
  });

  it('record-change still answers a failed policy read with the 2.28.0 storage_unavailable shape', async () => {
    const env = setup();
    env.faults.failGet = failPolicy;
    const result = await env.app.recordChange({ issueKey: ISSUE, summary: 'Rotate', riskLevel: 'high', confidence: 0.8, reasons: 'old' });
    assert.equal(result.code, 'storage_unavailable');
    assert.equal(result.storageWritten, false);
    assert.equal(env.comments.length, 0);
  });

  it('consent errors are rethrown on every settings path', async () => {
    const env = setup();
    env.faults.consent = true;
    env.faults.failGet = () => true;
    await assert.rejects(env.app.getPolicy({ projectKey: PROJECT }), ConsentNeeded);
    await assert.rejects(env.app.previewPolicy({ projectKey: PROJECT }), ConsentNeeded);
    await assert.rejects(
      env.app.getSavedFilters({ issueKey: ISSUE, surface: 'issue', context: { accountId: ADMIN } }),
      ConsentNeeded,
    );
    await assert.rejects(
      env.app.saveFilters({ issueKey: ISSUE, surface: 'issue', riskLevel: 'high', context: { accountId: ADMIN } }),
      ConsentNeeded,
    );
    env.faults.failGet = undefined;
    env.faults.failSet = () => true;
    env.faults.failDelete = true;
    await assert.rejects(env.app.savePolicy({ approvalFromRisk: 'high', context: { accountId: ADMIN } }), ConsentNeeded);
    await assert.rejects(
      env.app.clearSavedFilters({ issueKey: ISSUE, surface: 'issue', context: { accountId: ADMIN } }),
      ConsentNeeded,
    );
  });
});

describe('saved filter storage failures', () => {
  const issueFilters = { issueKey: ISSUE, surface: 'issue', context: { accountId: ADMIN } };

  it('getSavedFilters returns storage_unavailable with filter null (panels load unfiltered)', async () => {
    const env = setup();
    env.faults.failGet = failFilters;
    const result = await env.app.getSavedFilters(issueFilters);
    assertSettingsFailure(result, 'filters', 'read');
    assert.equal(result.filter, null);
    assert.equal(result.saved, false);
    assert.equal(result.surface, 'issue');
    assert.match(String(result.message), /saved filters for project ENG/);
    assert.deepEqual(env.writes, []);
  });

  it('saveFilters read or write failure reports written: false and stores nothing', async () => {
    const env = setup();
    env.faults.failGet = failFilters;
    const readFail = await env.app.saveFilters({ ...issueFilters, riskLevel: 'high' });
    assertSettingsFailure(readFail, 'filters', 'read');
    assert.equal(readFail.written, false);
    env.faults.failGet = undefined;
    env.faults.failSet = failFilters;
    const writeFail = await env.app.saveFilters({ ...issueFilters, riskLevel: 'high' });
    assertSettingsFailure(writeFail, 'filters', 'write');
    assert.equal(writeFail.written, false);
    assert.match(String(writeFail.message), /saved filters were not changed/);
    assert.deepEqual(env.writes, []);
  });

  it('a filter error is still reported before storage is touched', async () => {
    const env = setup();
    env.faults.failGet = failFilters;
    const result = await env.app.saveFilters({ ...issueFilters, fromDate: '2026-12-10', toDate: '2026-12-01' });
    assert.equal(result.ok, false);
    assert.notEqual(result.code, 'storage_unavailable');
  });

  it('clearSavedFilters delete failure keeps the saved filter and reports cleared: false', async () => {
    const env = setup();
    const saved = await env.app.saveFilters({ ...issueFilters, riskLevel: 'high' });
    assert.equal(saved.ok, true);
    env.faults.failDelete = true;
    const result = await env.app.clearSavedFilters(issueFilters);
    assertSettingsFailure(result, 'filters', 'write');
    assert.equal(result.cleared, false);
    const still = await env.app.getSavedFilters(issueFilters);
    assert.equal(still.saved, true);
    assert.equal(clearedNoteKey(result), 'ui.common.filtersClearedNotRemoved');
  });

  it('panel listReceipts with remember=true still lists when the saved-filter write fails', async () => {
    const env = setup();
    env.faults.failSet = failFilters;
    const handler = createResolverHandler(env.app);
    const extension = { type: 'jira:issuePanel', issue: { key: ISSUE }, project: { key: PROJECT } };
    const result = (await handler(
      {
        call: { functionKey: 'listReceipts', payload: { issueKey: ISSUE, riskLevel: 'high', surface: 'issue', remember: true } },
        context: { extension, accountId: ADMIN },
      },
      { principal: { accountId: ADMIN } },
    )) as Record<string, unknown>;
    assert.equal(result.ok, true);
    assert.equal(result.filterSaved, false);
    assert.ok(Array.isArray(result.filterSaveErrors));
    assert.match(String((result.filterSaveErrors as string[])[0]), /could not save your saved filters/);
  });

  it('the Configure-page resolvers return the structured failure instead of throwing', async () => {
    const env = setup();
    env.faults.failGet = failPolicy;
    const handler = createResolverHandler(env.app);
    const extension = { type: 'jira:adminPage' };
    const result = (await handler(
      { call: { functionKey: 'getPolicy', payload: {} }, context: { extension, accountId: ADMIN } },
      { principal: { accountId: ADMIN } },
    )) as Record<string, unknown>;
    assert.equal(result.code, 'storage_unavailable');
    assert.equal(result.settings, 'policy');
  });
});

describe('frontend wiring', () => {
  it('clearedNoteKey says "cleared" only on a confirmed ok: true', () => {
    assert.equal(clearedNoteKey({ ok: true, cleared: true }), 'ui.common.filtersCleared');
    for (const value of [{ ok: false }, settingsStorageUnavailableResponse('filters', 'write', PROJECT, 'x'), undefined, null, 'ok', { ok: 'true' }]) {
      assert.equal(clearedNoteKey(value), 'ui.common.filtersClearedNotRemoved');
    }
  });

  it('the issue panel and project page use the clear response, not just the absence of a throw', () => {
    const read = (file: string) => readFileSync(join(import.meta.dirname, '..', 'src', 'frontend', file), 'utf8');
    for (const file of ['index.jsx', 'project.jsx']) {
      const text = read(file);
      assert.match(text, /(?:const )?cleared = await invoke\('clearSavedFilters'/);
      assert.match(text, /setFilterNote\(t\(clearedNoteKey\(cleared\)\)\)/);
      assert.ok(!/await invoke\('clearSavedFilters'[^\n]*\);\s*setFilterNote\(t\('ui\.common\.filtersCleared'\)\)/.test(text));
    }
  });

  it('the policy and save messages reach the page through the existing error helpers', () => {
    const failure = settingsStorageUnavailableResponse('policy', 'write', null, 'KVS write timed out');
    assert.equal(responseError(failure, 'fallback'), failure.message);
    assert.match(String(failure.message), /could not save the default risk policy/);
  });
});
