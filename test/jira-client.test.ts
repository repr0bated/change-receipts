/**
 * Live Jira client glue (2.38.0):
 * - Permission lookups rethrow Forge's NeedsAuthenticationError (platform consent prompt) all the way
 *   through runPermissionLookup and src/app.ts (decisionAccess, decide-receipt, policyAccess, savePolicy),
 *   so a first-time user gets the consent prompt instead of a dead-end permission_unavailable error.
 * - Issue comment posting guards the 401/403 asApp() fallback and response.text(), and sanitizes/caps
 *   error bodies so proxy HTML pages cannot bloat persistError or structured logs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createActions } from '../src/app';
import { POLICY_SCHEMA_VERSION } from '../src/core/constants';
import {
  JIRA_ERROR_DETAIL_MAX,
  postIssueComment,
  runPermissionLookup,
  sanitizeErrorDetail,
  type CommentRequestFn,
} from '../src/core/jira-client';
import { memoryStore } from '../src/core/storage';
import type { AppEvent, LogLevel } from '../src/core/telemetry';

class ConsentNeeded extends Error {
  constructor() {
    super('User consent is required');
    this.name = 'NeedsAuthenticationError';
  }
}

describe('sanitizeErrorDetail', () => {
  it('strips control chars, flattens line breaks, and caps long bodies', () => {
    const dirty = '<html>\r\n\u0007  <body>' + 'x'.repeat(500) + '</body></html>';
    const clean = sanitizeErrorDetail(dirty);
    assert.ok(clean.length <= JIRA_ERROR_DETAIL_MAX);
    assert.ok(clean.endsWith('…'));
    assert.doesNotMatch(clean, /[\r\n\u0000-\u001f\u007f]/);
    assert.ok(clean.startsWith('<html> <body>xxx'));
  });
});

describe('postIssueComment', () => {
  it('posts ADF as the user and does not call asApp on 201', async () => {
    const calls: boolean[] = [];
    let sentBody = '';
    const req: CommentRequestFn = async (useApp, body) => {
      calls.push(useApp);
      sentBody = body;
      return { status: 201, text: async () => '' };
    };
    const res = await postIssueComment(req, 'Change receipt r-1\nResult: accepted');
    assert.deepEqual(res, { ok: true });
    assert.deepEqual(calls, [false]);
    const parsed = JSON.parse(sentBody) as { body: { type: string; version: number; content: unknown[] } };
    assert.equal(parsed.body.type, 'doc');
    assert.equal(parsed.body.version, 1);
    assert.equal(parsed.body.content.length, 2);
  });

  for (const status of [401, 403]) {
    it(`falls back to asApp when asUser returns ${status}`, async () => {
      const calls: boolean[] = [];
      const req: CommentRequestFn = async (useApp) => {
        calls.push(useApp);
        return { status: useApp ? 201 : status, text: async () => 'forbidden' };
      };
      const res = await postIssueComment(req, 'Receipt line');
      assert.deepEqual(res, { ok: true });
      assert.deepEqual(calls, [false, true]);
    });
  }

  it('catches a thrown error on the 401/403 asApp fallback instead of rejecting', async () => {
    const req: CommentRequestFn = async (useApp) => {
      if (!useApp) {
        return { status: 403, text: async () => 'denied' };
      }
      throw new Error('ECONNRESET\nupstream timeout');
    };
    const res = await postIssueComment(req, 'Receipt line');
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /Jira comment fallback failed: ECONNRESET upstream timeout/);
  });

  it('falls back to asApp when asUser throws (including user-consent errors)', async () => {
    const calls: boolean[] = [];
    const req: CommentRequestFn = async (useApp) => {
      calls.push(useApp);
      if (!useApp) {
        throw new ConsentNeeded();
      }
      return { status: 201, text: async () => '' };
    };
    const res = await postIssueComment(req, 'Receipt line');
    assert.deepEqual(res, { ok: true });
    assert.deepEqual(calls, [false, true]);
  });

  it('returns a sanitized error when both asUser and asApp throw', async () => {
    const req: CommentRequestFn = async (useApp) => {
      throw new Error(useApp ? 'app down\nline2' : 'user down\tline1');
    };
    const res = await postIssueComment(req, 'Receipt line');
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /^Jira comment failed: user down line1; app down line2$/);
  });

  it('does not retry asApp on non-auth statuses (400, 404, 500) and caps large error bodies', async () => {
    const calls: boolean[] = [];
    const hugeHtml = '<html>\n<body>' + 'Bad Gateway '.repeat(60) + '</body></html>';
    const req: CommentRequestFn = async (useApp) => {
      calls.push(useApp);
      return { status: 502, text: async () => hugeHtml };
    };
    const res = await postIssueComment(req, 'Receipt line');
    assert.deepEqual(calls, [false]);
    assert.equal(res.ok, false);
    assert.ok(res.error!.startsWith('Jira comment failed (502): <html> <body>Bad Gateway'));
    assert.ok(res.error!.length <= 'Jira comment failed (502): '.length + JIRA_ERROR_DETAIL_MAX);
    assert.doesNotMatch(res.error!, /\n/);
  });

  it('handles response.text() throwing on a non-201 response', async () => {
    const req: CommentRequestFn = async () => ({
      status: 503,
      text: async () => {
        throw new Error('stream closed');
      },
    });
    const res = await postIssueComment(req, 'Receipt line');
    assert.deepEqual(res, { ok: false, error: 'Jira comment failed (503)' });
  });
});

describe('runPermissionLookup', () => {
  it('returns granted / denied on 200 with valid JSON without logging', async () => {
    const logs: Array<{ level: LogLevel; event: AppEvent }> = [];
    const log = (level: LogLevel, event: AppEvent) => logs.push({ level, event });

    const granted = await runPermissionLookup(
      async () => ({ status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) }),
      'ADMINISTER',
      'global',
      { log },
    );
    assert.equal(granted.status, 'granted');

    const denied = await runPermissionLookup(
      async () => ({ status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: false } } }) }),
      'ADMINISTER',
      'global',
      { log },
    );
    assert.equal(denied.status, 'denied');
    assert.equal(logs.length, 0);
  });

  it('returns unavailable and logs on invalid JSON, HTTP failure, or network error', async () => {
    const logs: Array<{ level: LogLevel; event: AppEvent }> = [];
    const log = (level: LogLevel, event: AppEvent) => logs.push({ level, event });

    const badJson = await runPermissionLookup(
      async () => ({
        status: 200,
        json: async () => {
          throw new Error('Unexpected token <');
        },
      }),
      'ADMINISTER_PROJECTS',
      'ENG',
      { log },
    );
    assert.equal(badJson.status, 'unavailable');

    const netErr = await runPermissionLookup(
      async () => {
        throw new Error('fetch failed');
      },
      'ADMINISTER_PROJECTS',
      'ENG',
      { log },
    );
    assert.equal(netErr.status, 'unavailable');
    assert.equal(logs.length, 2);
    assert.equal(logs[0].event.event, 'permission_lookup_failed');
    assert.equal(logs[1].event.projectKey, 'ENG');
  });

  it('rethrows platform consent errors (NeedsAuthenticationError) without logging', async () => {
    const logs: Array<{ level: LogLevel; event: AppEvent }> = [];
    await assert.rejects(
      () =>
        runPermissionLookup(
          async () => {
            throw new ConsentNeeded();
          },
          'ADMINISTER',
          'global',
          {
            isPlatformError: (error) => error instanceof ConsentNeeded,
            log: (level, event) => logs.push({ level, event }),
          },
        ),
      ConsentNeeded,
    );
    assert.equal(logs.length, 0);
  });
});

describe('createActions: permission lookups rethrow platform consent errors', () => {
  function setupWithConsentOnPermission() {
    const store = memoryStore();
    return {
      store,
      app: createActions({
        store,
        postComment: async () => ({ ok: true }),
        hasProjectPermission: async () => {
          throw new ConsentNeeded();
        },
        hasGlobalPermission: async () => {
          throw new ConsentNeeded();
        },
        isPlatformError: (error) => error instanceof ConsentNeeded,
        log: () => {},
      }),
    };
  }

  it('decisionAccess and decideFromPayload rethrow NeedsAuthenticationError when ADMINISTER_PROJECTS is required', async () => {
    const { store, app } = setupWithConsentOnPermission();
    await store.set('policy:default', {
      schemaVersion: POLICY_SCHEMA_VERSION,
      approvalFromRisk: 'high',
      allowedAccountIds: [],
      requirePermission: 'ADMINISTER_PROJECTS',
    });

    await assert.rejects(
      () => app.decisionAccess({ issueKey: 'ENG-7', context: { accountId: 'user-1' } }),
      ConsentNeeded,
    );

    const recorded = await app.recordChange({
      issueKey: 'ENG-7',
      summary: 'Rotate key',
      riskLevel: 'high',
      confidence: 0.9,
      reasons: 'Key is old',
    });
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;

    await assert.rejects(
      () =>
        app.decideFromPayload({
          issueKey: 'ENG-7',
          receiptId,
          decision: 'approve',
          context: { accountId: 'user-1' },
        }),
      ConsentNeeded,
    );
  });

  it('policyAccess and savePolicy (default and project) rethrow NeedsAuthenticationError', async () => {
    const { app } = setupWithConsentOnPermission();
    const policy = { approvalFromRisk: 'medium' as const, allowedAccountIds: [] as string[], requirePermission: 'none' as const };

    await assert.rejects(() => app.policyAccess({ context: { accountId: 'user-1' } }), ConsentNeeded);
    await assert.rejects(
      () => app.policyAccess({ projectKey: 'ENG', context: { accountId: 'user-1' } }),
      ConsentNeeded,
    );
    await assert.rejects(
      () => app.savePolicy({ ...policy, context: { accountId: 'user-1' } }),
      ConsentNeeded,
    );
    await assert.rejects(
      () => app.savePolicy({ projectKey: 'ENG', ...policy, context: { accountId: 'user-1' } }),
      ConsentNeeded,
    );
  });

  it('project policyAccess rethrows NeedsAuthenticationError from hasProjectPermission when global is denied', async () => {
    const store = memoryStore();
    const app = createActions({
      store,
      postComment: async () => ({ ok: true }),
      hasGlobalPermission: async () => ({ status: 'denied' }),
      hasProjectPermission: async () => {
        throw new ConsentNeeded();
      },
      isPlatformError: (error) => error instanceof ConsentNeeded,
      log: () => {},
    });

    await assert.rejects(
      () => app.policyAccess({ projectKey: 'ENG', context: { accountId: 'user-1' } }),
      ConsentNeeded,
    );
  });

  it('src/actions.ts wires postIssueComment and runPermissionLookup with NeedsAuthenticationError', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'actions.ts'), 'utf8');
    assert.match(source, /return postIssueComment\(/);
    assert.match(
      source,
      /return runPermissionLookup\(request, permission, scope, \{[\s\S]*?isPlatformError: \(error\) => error instanceof NeedsAuthenticationError/,
    );
  });
});
