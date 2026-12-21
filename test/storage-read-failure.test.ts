/**
 * Storage failures on the read-only paths (2.30.0). Since 2.28.0 record-change and decide-receipt
 * answer a failed Forge KVS read with `code: storage_unavailable`, but list-receipts,
 * verify-receipts (issue and project), export-receipts, list-project-receipts, the project-page
 * export, and the panel's decision-access check still threw a bare error with no code, so Rovo got
 * an opaque failure and the panels showed a raw exception.
 *
 * Now each returns `ok: false`, `code: storage_unavailable`, `retryable: true`,
 * `storagePhase: 'read'`, `readOnly: true`, and a message saying nothing was changed. These paths
 * never write (no KVS set/delete, no lock, no comment, no saved filter), and Forge's consent error
 * (`NeedsAuthenticationError`, matched by `isPlatformError`) is still rethrown.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { createActions, storageReadUnavailableResponse } from '../src/app.js';
import { guardRovoActions, interpretVisibility } from '../src/core/rovo-access.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';
import { responseError } from '../src/frontend/shared.js';
import { createResolverHandler } from '../src/resolver.js';

const PROJECT = 'ENG';
const ISSUE = 'ENG-9';
const REVIEWER = '712020:reviewer';
const proposal = { issueKey: ISSUE, summary: 'Rotate the signing key', riskLevel: 'high', confidence: 0.8, reasons: 'Key is old' };

/** Stand-in for @forge/api's NeedsAuthenticationError (the user-consent prompt). */
class ConsentNeeded extends Error {}

type Faults = { failGet?: (key: string) => boolean; failQuery?: boolean; consent?: boolean };

function setup() {
  const base = memoryStore();
  const faults: Faults = {};
  const writes: string[] = [];
  const fail = () => {
    throw faults.consent ? new ConsentNeeded('consent required') : new Error('KVS read timed out');
  };
  const store: KeyValueStore = {
    get: async (key) => {
      if (faults.failGet?.(key)) fail();
      return base.get(key);
    },
    set: async (key, value) => {
      writes.push(`set:${key}`);
      return base.set(key, value);
    },
    delete: async (key) => {
      writes.push(`delete:${key}`);
      return base.delete!(key);
    },
    setIfAbsent: async (key, value, ttl) => {
      writes.push(`setIfAbsent:${key}`);
      return base.setIfAbsent!(key, value, ttl);
    },
    queryPrefixPage: async (prefix, page) => {
      if (faults.failQuery) fail();
      return base.queryPrefixPage(prefix, page);
    },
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
    now: () => Date.parse('2026-12-16T05:00:00Z'),
    log: (_level, entry) => logs.push(entry as Record<string, unknown>),
    isPlatformError: (error) => error instanceof ConsentNeeded,
  });
  /** Record one pending receipt with a healthy store, then forget those writes. */
  const seed = async () => {
    const recorded = await app.recordChange(proposal);
    assert.equal(recorded.storageWritten, true);
    writes.length = 0;
    comments.length = 0;
  };
  return { app, base, faults, writes, comments, logs, seed };
}

function assertReadFailure(result: Record<string, unknown>) {
  assert.equal(result.ok, false);
  assert.equal(result.code, 'storage_unavailable');
  assert.equal(result.retryable, true);
  assert.equal(result.storagePhase, 'read');
  assert.equal(result.readOnly, true);
  assert.equal(result.storageWritten, false);
  assert.equal(result.commentWritten, false);
  assert.match(String(result.message), /could not read .*\(KVS read timed out\)/);
  assert.match(String(result.message), /nothing was changed, stored, or commented/);
  assert.match(String(result.message), /does not mean the receipts are gone/);
  assert.deepEqual(result.errors, [result.message]);
}

const failTrail = (key: string) => key.startsWith('receipts:');

describe('issue-scoped read-only actions when the trail read fails', () => {
  it('list-receipts returns storage_unavailable with an empty list shape and writes nothing', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = failTrail;
    const result = await env.app.listReceipts({ issueKey: ISSUE });
    assertReadFailure(result);
    assert.equal(result.issueKey, ISSUE);
    assert.deepEqual(result.receipts, []);
    assert.deepEqual(result.summaries, []);
    assert.equal(result.count, 0);
    assert.equal(result.pendingCount, 0);
    assert.match(String(result.message), /receipt trail for ENG-9/);
    assert.deepEqual(env.writes, []);
    assert.equal(env.comments.length, 0);
    assert.ok(env.logs.some((entry) => entry.event === 'storage_read_failed' && entry.issueKey === ISSUE));
  });

  it('list-receipts still succeeds when only the rate-window read fails (budget shown as unknown)', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = (key) => key.startsWith('rate:');
    const result = await env.app.listReceipts({ issueKey: ISSUE });
    assert.equal(result.ok, true);
    assert.equal(result.count, 1);
    assert.equal(result.rateLimit, null);
    assert.deepEqual(env.writes, []);
  });

  it('verify-receipts (issue) returns storage_unavailable, never a verified chain', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = failTrail;
    const result = await env.app.verifyReceipts({ issueKey: ISSUE });
    assertReadFailure(result);
    assert.equal(result.scope, 'issue');
    assert.equal(result.report, undefined);
    assert.doesNotMatch(String(result.message), /verified|No tampering/);
    assert.deepEqual(env.writes, []);
  });

  for (const format of ['json', 'csv']) {
    it(`export-receipts (${format}) returns storage_unavailable with no content`, async () => {
      const env = setup();
      await env.seed();
      env.faults.failGet = failTrail;
      const result = await env.app.exportReceipts({ issueKey: ISSUE, format });
      assertReadFailure(result);
      assert.equal(result.format, format);
      assert.equal(result.content, undefined);
      assert.equal(result.filename, undefined);
      assert.equal(result.count, 0);
      assert.deepEqual(env.writes, []);
    });
  }

  it('input problems are still answered first (invalid format, bad filter) without touching storage', async () => {
    const env = setup();
    env.faults.failGet = () => true;
    assert.equal((await env.app.exportReceipts({ issueKey: ISSUE, format: 'xml' })).code, 'invalid_format');
    const badFilter = await env.app.listReceipts({ issueKey: ISSUE, fromDate: '2026-12-10', toDate: '2026-12-01' });
    assert.ok(Array.isArray(badFilter.filterErrors));
    assert.notEqual(badFilter.code, 'storage_unavailable');
  });

  it('a recovered store answers normally again (the failure was not cached)', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = failTrail;
    assert.equal((await env.app.listReceipts({ issueKey: ISSUE })).code, 'storage_unavailable');
    env.faults.failGet = undefined;
    const listed = await env.app.listReceipts({ issueKey: ISSUE });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    const verified = await env.app.verifyReceipts({ issueKey: ISSUE });
    assert.equal(verified.ok, true);
  });
});

describe('project-scoped read-only actions when the KVS query fails', () => {
  it('list-project-receipts returns storage_unavailable with an empty, non-truncated shape', async () => {
    const env = setup();
    await env.seed();
    env.faults.failQuery = true;
    const result = await env.app.listProjectReceipts({ projectKey: PROJECT });
    assertReadFailure(result);
    assert.equal(result.projectKey, PROJECT);
    assert.equal(result.issueKey, undefined);
    assert.match(String(result.message), /receipt trails for project ENG/);
    assert.deepEqual(result.receipts, []);
    assert.deepEqual(result.issueKeys, []);
    assert.equal(result.count, 0);
    assert.equal(result.truncated, false);
    assert.equal(result.stats, undefined);
    assert.deepEqual(env.writes, []);
    assert.ok(env.logs.some((entry) => entry.event === 'storage_read_failed' && entry.projectKey === PROJECT));
  });

  it('verify-receipts with only projectKey returns storage_unavailable (no broken list, no "verified")', async () => {
    const env = setup();
    await env.seed();
    env.faults.failQuery = true;
    const result = await env.app.verifyReceipts({ projectKey: PROJECT });
    assertReadFailure(result);
    assert.equal(result.scope, 'project');
    assert.equal(result.broken, undefined);
    assert.deepEqual(env.writes, []);
  });

  it('the project-page export returns storage_unavailable with no content', async () => {
    const env = setup();
    await env.seed();
    env.faults.failQuery = true;
    const result = await env.app.exportProjectReceipts({ projectKey: PROJECT, format: 'csv' });
    assertReadFailure(result);
    assert.equal(result.content, undefined);
    assert.equal(result.format, 'csv');
    assert.deepEqual(env.writes, []);
  });
});

describe('decision-access (issue panel) when the policy read fails', () => {
  it('returns storage_unavailable with canDecide false instead of throwing', async () => {
    const env = setup();
    env.faults.failGet = (key) => key.startsWith('policy:');
    const result = await env.app.decisionAccess({ issueKey: ISSUE, context: { accountId: REVIEWER } });
    assertReadFailure(result);
    assert.equal(result.canDecide, false);
    assert.deepEqual(env.writes, []);
  });
});

describe('consent errors are rethrown, never turned into storage_unavailable', () => {
  const cases: Array<[string, (app: ReturnType<typeof setup>['app']) => Promise<unknown>, Faults]> = [
    ['list-receipts', (app) => app.listReceipts({ issueKey: ISSUE }), { failGet: failTrail }],
    ['verify-receipts (issue)', (app) => app.verifyReceipts({ issueKey: ISSUE }), { failGet: failTrail }],
    ['verify-receipts (project)', (app) => app.verifyReceipts({ projectKey: PROJECT }), { failQuery: true }],
    ['export-receipts', (app) => app.exportReceipts({ issueKey: ISSUE, format: 'csv' }), { failGet: failTrail }],
    ['list-project-receipts', (app) => app.listProjectReceipts({ projectKey: PROJECT }), { failQuery: true }],
    ['project export', (app) => app.exportProjectReceipts({ projectKey: PROJECT }), { failQuery: true }],
    ['decision-access', (app) => app.decisionAccess({ issueKey: ISSUE }), { failGet: (key) => key.startsWith('policy:') }],
    ['list-receipts rate read', (app) => app.listReceipts({ issueKey: ISSUE }), { failGet: (key) => key.startsWith('rate:') }],
    ['record-change', (app) => app.recordChange({ ...proposal, summary: 'Another change' }), { failGet: failTrail }],
  ];
  for (const [label, run, faults] of cases) {
    it(`${label} rethrows the consent error`, async () => {
      const env = setup();
      await env.seed();
      Object.assign(env.faults, faults, { consent: true });
      await assert.rejects(() => run(env.app), ConsentNeeded);
      assert.equal(env.comments.length, 0);
    });
  }

  it('src/actions.ts wires NeedsAuthenticationError as the platform error for createActions', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'actions.ts'), 'utf8');
    const created = source.slice(source.indexOf('createActions({'), source.indexOf('});', source.indexOf('createActions({')));
    assert.match(created, /isPlatformError: \(error\) => error instanceof NeedsAuthenticationError/);
  });
});

describe('Rovo and UI entry points', () => {
  it('the guarded Rovo list-receipts action returns the structured failure after the visibility check', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = failTrail;
    const rovo = guardRovoActions(
      {
        recordChange: env.app.recordChange,
        listReceipts: env.app.listReceipts,
        decideReceipt: env.app.decideFromPayload,
        verifyReceipts: env.app.verifyReceipts,
        exportReceipts: env.app.exportReceipts,
        listProjectReceipts: env.app.listProjectReceipts,
      },
      {
        canViewIssue: async () => interpretVisibility(200),
        canViewProject: async () => interpretVisibility(200),
        log: () => undefined,
      },
    );
    const listed = await rovo.listReceipts({ issueKey: ISSUE }, { principal: { accountId: REVIEWER } });
    assert.equal(listed.code, 'storage_unavailable');
    env.faults.failGet = undefined;
    env.faults.failQuery = true;
    const project = await rovo.listProjectReceipts({ projectKey: PROJECT }, { principal: { accountId: REVIEWER } });
    assert.equal(project.code, 'storage_unavailable');
    assert.deepEqual(env.writes, []);
  });

  it('panel listReceipts with remember=true saves no filter when the read failed', async () => {
    const env = setup();
    await env.seed();
    env.faults.failGet = failTrail;
    const handler = createResolverHandler(env.app);
    const extension = { type: 'jira:issuePanel', issue: { key: ISSUE }, project: { key: PROJECT } };
    const result = (await handler(
      {
        call: { functionKey: 'listReceipts', payload: { issueKey: ISSUE, riskLevel: 'high', surface: 'issue', remember: true } },
        context: { extension, accountId: REVIEWER },
      },
      { principal: { accountId: REVIEWER } },
    )) as Record<string, unknown>;
    assert.equal(result.code, 'storage_unavailable');
    assert.equal(result.filterSaved, undefined);
    assert.deepEqual(env.writes, [], 'no saved-filter write after a failed list');
  });

  it('the panels show the returned message (responseError) rather than a generic or crashing path', () => {
    const failure = storageReadUnavailableResponse('issue', ISSUE, 'KVS read timed out');
    assert.equal(responseError(failure, 'Could not load receipts.'), failure.message);
    const projectFailure = storageReadUnavailableResponse('project', PROJECT, 'KVS read timed out');
    assert.match(responseError(projectFailure, 'Chain check failed.'), /receipt trails for project ENG/);
    assert.equal(responseError({ ok: false, message: 'Only a message' }, 'fallback'), 'Only a message');
    assert.equal(responseError({ ok: false, errors: 'not an array' }, 'fallback'), 'fallback');
    assert.equal(responseError({ ok: false, errors: ['', '  '] }, 'fallback'), 'fallback');
    assert.equal(responseError(undefined, 'fallback'), 'fallback');
    assert.equal(responseError(null, 'fallback'), 'fallback');
  });

  it('the issue panel and project page use responseError for list, export, and verify failures', () => {
    const read = (file: string) => readFileSync(join(import.meta.dirname, '..', 'src', 'frontend', file), 'utf8');
    const panel = read('index.jsx');
    const project = read('project.jsx');
    // Since 2.41.0 the list failure goes through reportLoadFailure: full-page error before the first
    // successful load, refresh banner afterwards (test/refresh-failure-ux.test.ts).
    assert.match(panel, /reportLoadFailure\(responseError\(response, tRef\.current\('ui\.panel\.loadErrorFallback'\)\)\)/);
    assert.match(panel, /setActionError\(responseError\(response, t\('ui\.common\.exportFailed'\)\)\)/);
    assert.match(panel, /setVerifyDoc\(null\);\s*setActionError\(responseError\(response, t\('ui\.panel\.verifyFailed'\)\)\)/);
    assert.match(project, /reportLoadFailure\(responseError\(list, tRef\.current\('ui\.project\.loadErrorFallback'\)\)\)/);
    assert.match(project, /setActionError\(responseError\(response, t\('ui\.common\.exportFailed'\)\)\)/);
    assert.match(project, /message: responseError\(response, t\('ui\.project\.chainCheckFailed'\)\)/);
  });
});

describe('agent prompt', () => {
  it('tells Rovo a storage_unavailable read is not an empty trail or a verified chain', () => {
    const manifest = parse(readFileSync(join(import.meta.dirname, '..', 'manifest.yml'), 'utf8')) as {
      modules: { 'rovo:agent': Array<{ prompt: string }> };
    };
    const prompt = manifest.modules['rovo:agent'][0]!.prompt;
    assert.match(
      prompt,
      /If list-receipts, list-project-receipts, export-receipts, or verify-receipts returns code storage_unavailable[^\n]*nothing was changed[^\n]*Never report zero receipts, an empty export, or a verified chain/,
    );
  });
});
