/**
 * Rovo action read gate (2.17.0). Receipts live in app storage, not behind Jira issue security, so before
 * 2.17.0 anyone could ask the agent (or an MCP client) to list, export, verify, decide, or record receipts
 * on an issue or project they cannot see in Jira. Now each Rovo action asks Jira, as the caller, first.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import {
  accessRefusal,
  guardRovoActions,
  interpretVisibility,
  ROVO_ACTION_NAMES,
  rovoTarget,
  type RovoAccessDeps,
  type VisibilityLookup,
} from '../src/core/rovo-access.js';
import { memoryStore } from '../src/core/storage.js';
import type { AppEvent } from '../src/core/telemetry.js';

const VISIBLE_ISSUES = new Set(['ENG-1', 'ENG-2']);
const VISIBLE_PROJECTS = new Set(['ENG']);

function setup(overrides: Partial<RovoAccessDeps> = {}) {
  const comments: string[] = [];
  const store = memoryStore();
  const logs: AppEvent[] = [];
  const lookups: string[] = [];
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-09T05:00:00Z'),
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
      canViewIssue: async (key): Promise<VisibilityLookup> => {
        lookups.push(`issue:${key}`);
        return interpretVisibility(VISIBLE_ISSUES.has(key) ? 200 : 404);
      },
      canViewProject: async (key): Promise<VisibilityLookup> => {
        lookups.push(`project:${key}`);
        return interpretVisibility(VISIBLE_PROJECTS.has(key) ? 200 : 404);
      },
      log: (_level, event) => logs.push(event),
      ...overrides,
    },
  );
  return { app, rovo, store, comments, logs, lookups };
}

const proposal = (issueKey: string, riskLevel = 'high') => ({
  issueKey,
  summary: 'Rotate the deploy token',
  riskLevel,
  confidence: 0.8,
  reasons: 'Token was shared in chat',
});

describe('interpretVisibility', () => {
  it('maps 200 to granted, 403/404 to denied, everything else to unavailable', () => {
    assert.equal(interpretVisibility(200).status, 'granted');
    assert.equal(interpretVisibility(403).status, 'denied');
    assert.equal(interpretVisibility(404).status, 'denied');
    for (const status of [400, 401, 429, 500, 503]) {
      const lookup = interpretVisibility(status);
      assert.equal(lookup.status, 'unavailable', String(status));
      assert.equal(lookup.httpStatus, status);
      assert.ok(lookup.detail?.includes(String(status)));
    }
  });
});

describe('rovoTarget resolves the same key the action would use', () => {
  it('issue actions use the normalized issue key, including links and lower case', () => {
    assert.deepEqual(rovoTarget('listReceipts', { issueKey: 'eng-7' }), { kind: 'issue', key: 'ENG-7' });
    assert.deepEqual(rovoTarget('exportReceipts', { issueKey: 'https://x.atlassian.net/browse/SEC-3' }), {
      kind: 'issue',
      key: 'SEC-3',
    });
    assert.deepEqual(rovoTarget('recordChange', { context: { jira: { issueKey: 'ENG-1' } } }), { kind: 'issue', key: 'ENG-1' });
    assert.deepEqual(rovoTarget('decideReceipt', { issueKey: 'ENG-2', receiptId: 'r' }), { kind: 'issue', key: 'ENG-2' });
  });

  it('verify-receipts with projectKey only targets the project; with an issue key, the issue', () => {
    assert.deepEqual(rovoTarget('verifyReceipts', { projectKey: 'sec' }), { kind: 'project', key: 'SEC' });
    assert.deepEqual(rovoTarget('verifyReceipts', { projectKey: 'SEC', issueKey: 'ENG-1' }), { kind: 'issue', key: 'ENG-1' });
  });

  it('list-project-receipts targets the project, or the project of an issue key', () => {
    assert.deepEqual(rovoTarget('listProjectReceipts', { projectKey: 'SEC' }), { kind: 'project', key: 'SEC' });
    assert.deepEqual(rovoTarget('listProjectReceipts', { issueKey: 'SEC-9' }), { kind: 'project', key: 'SEC' });
  });

  it('returns undefined when the action will refuse the key itself', () => {
    assert.equal(rovoTarget('listReceipts', {}), undefined);
    assert.equal(rovoTarget('listReceipts', { issueKey: 'ticket 12' }), undefined);
    assert.equal(rovoTarget('listProjectReceipts', {}), undefined);
    assert.equal(rovoTarget('verifyReceipts', { projectKey: '1-bad' }), undefined);
  });
});

describe('guardRovoActions', () => {
  it('wraps all six Rovo actions', () => {
    const { rovo } = setup();
    assert.deepEqual(Object.keys(rovo).sort(), [...ROVO_ACTION_NAMES].sort());
  });

  it('runs actions unchanged for an issue the caller can see', async () => {
    const { rovo, comments, lookups } = setup();
    const recorded = await rovo.recordChange(proposal('ENG-1'));
    assert.equal(recorded.ok, true);
    assert.equal(comments.length, 1);
    const listed = await rovo.listReceipts({ issueKey: 'eng-1' });
    assert.equal(listed.ok, true);
    assert.equal((listed.receipts as unknown[]).length, 1);
    assert.deepEqual(lookups, ['issue:ENG-1', 'issue:ENG-1']);
  });

  it('refuses every issue action on an issue the caller cannot see, before touching storage', async () => {
    const { app, rovo, store, comments, logs } = setup();
    // Seed SEC-1 directly (as if a permitted user recorded it) to prove nothing leaks.
    const seeded = await app.recordChange(proposal('SEC-1'));
    assert.equal(seeded.ok, true);
    const commentsBefore = comments.length;
    const before = JSON.stringify(await store.get('receipts:SEC-1'));
    const receiptId = String((seeded.receipt as { id: string }).id);

    const calls: Array<[string, Promise<Record<string, unknown>>]> = [
      ['record', rovo.recordChange(proposal('SEC-1'))],
      ['list', rovo.listReceipts({ issueKey: 'SEC-1' })],
      ['export', rovo.exportReceipts({ issueKey: 'sec-1', format: 'csv' })],
      ['verify', rovo.verifyReceipts({ issueKey: 'SEC-1' })],
      ['decide', rovo.decideReceipt({ issueKey: 'SEC-1', receiptId, decision: 'approve', context: { accountId: 'x' } })],
    ];
    for (const [label, call] of calls) {
      const result = await call;
      assert.equal(result.ok, false, label);
      assert.equal(result.code, 'issue_not_visible', label);
      assert.equal(result.stored, false, label);
      assert.equal(result.issueKey, 'SEC-1', label);
      assert.equal(result.receipts, undefined, label);
      assert.equal(result.content, undefined, label);
      assert.doesNotMatch(String(result.message), /Rotate the deploy token/, label);
      assert.doesNotMatch(String(result.message), /does not exist|exists/, label);
    }
    assert.equal(comments.length, commentsBefore);
    assert.equal(JSON.stringify(await store.get('receipts:SEC-1')), before);
    assert.equal(logs.filter((event) => event.event === 'rovo_access_refused').length, 5);
    for (const event of logs) {
      assert.equal(event.issueKey, 'SEC-1');
      assert.equal(event.error, 'issue_not_visible');
      assert.equal(JSON.stringify(event).includes('Rotate'), false);
    }
  });

  it('refuses project actions on a project the caller cannot see', async () => {
    const { rovo } = setup();
    const listed = await rovo.listProjectReceipts({ projectKey: 'SEC' });
    assert.equal(listed.code, 'project_not_visible');
    assert.equal(listed.projectKey, 'SEC');
    const verified = await rovo.verifyReceipts({ projectKey: 'sec' });
    assert.equal(verified.code, 'project_not_visible');
    const ok = await rovo.listProjectReceipts({ projectKey: 'ENG' });
    assert.equal(ok.ok, true);
  });

  it('does not call Jira when the action will refuse the key itself', async () => {
    const { rovo, lookups } = setup();
    const result = await rovo.listReceipts({});
    assert.equal(result.code, 'missing_issue_key');
    const bad = await rovo.recordChange({ ...proposal('ticket 12') });
    assert.equal(bad.code, 'invalid_issue_key');
    assert.deepEqual(lookups, []);
  });

  it('fails closed with permission_unavailable when Jira cannot answer, and does not consume a rate slot', async () => {
    const { rovo, store, comments } = setup({ canViewIssue: async () => interpretVisibility(503) });
    const result = await rovo.recordChange(proposal('ENG-1'));
    assert.equal(result.code, 'permission_unavailable');
    assert.equal(result.retryable, true);
    assert.equal(result.httpStatus, 503);
    assert.equal(result.stored, false);
    assert.match(String(result.message), /Could not confirm/);
    assert.equal(comments.length, 0);
    assert.equal(await store.get('receipts:ENG-1'), undefined);
    assert.equal(await store.get('rate:record:ENG-1'), undefined);

    const unauthorized = setup({ canViewIssue: async () => interpretVisibility(401) });
    const refused = await unauthorized.rovo.listReceipts({ issueKey: 'ENG-1' });
    assert.equal(refused.code, 'permission_unavailable');
    assert.equal(refused.retryable, false);
  });

  it('treats a thrown lookup as unavailable, but rethrows platform errors such as the consent prompt', async () => {
    const failing = setup({
      canViewIssue: async () => {
        throw new Error('socket hang up');
      },
    });
    const result = await failing.rovo.listReceipts({ issueKey: 'ENG-1' });
    assert.equal(result.code, 'permission_unavailable');
    assert.equal(result.retryable, true);
    assert.match(String(result.message), /socket hang up/);

    class ConsentNeeded extends Error {}
    const consent = setup({
      canViewIssue: async () => {
        throw new ConsentNeeded('NEEDS_AUTHENTICATION_ERR');
      },
      isPlatformError: (error) => error instanceof ConsentNeeded,
    });
    await assert.rejects(consent.rovo.listReceipts({ issueKey: 'ENG-1' }), ConsentNeeded);
  });

  it('accessRefusal never claims an issue exists or does not exist', () => {
    const denied = accessRefusal({ kind: 'issue', key: 'SEC-1' }, { status: 'denied', httpStatus: 404 });
    assert.match(String(denied.message), /not a Jira issue you can see/);
    assert.equal(denied.httpStatus, undefined);
  });
});

describe('wiring', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

  it('src/index.ts exports only the gated Rovo handlers for the six actions', () => {
    const index = read('src/index.ts');
    for (const name of ['recordChange', 'listReceipts', 'decideReceipt', 'verifyReceipts', 'exportReceipts', 'listProjectReceipts']) {
      const gated = `rovo${name[0].toUpperCase()}${name.slice(1)} as ${name}`;
      assert.ok(index.includes(gated), `index.ts must export ${gated}`);
    }
  });

  it('the live lookups run as the user against the issue and project endpoints with existing scopes', () => {
    const actions = read('src/actions.ts');
    assert.match(actions, /api\.asUser\(\)\.requestJira\(route`\/rest\/api\/3\/issue\/\$\{issueKey\}\?fields=summary`/);
    assert.match(actions, /api\.asUser\(\)\.requestJira\(route`\/rest\/api\/3\/project\/\$\{projectKey\}`/);
    assert.match(actions, /instanceof NeedsAuthenticationError/);
  });

  it('the agent prompt tells Rovo how to handle the new codes', () => {
    const manifest = read('manifest.yml');
    assert.ok(manifest.includes('issue_not_visible'));
    assert.ok(manifest.includes('project_not_visible'));
  });
});
