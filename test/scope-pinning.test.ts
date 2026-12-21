/**
 * Scope pinning for the shared UI resolver (2.16.0). Receipts live in app storage, not behind Jira's
 * issue permissions, so before 2.16.0 a user viewing ENG-1 could invoke('listReceipts', { issueKey:
 * 'SEC-1' }) (or export, verify, approve/decline) for an issue they could not open. Now the issue or
 * project always comes from the Forge resolver context.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import {
  issueKeyFromRequest,
  pinIssueRequest,
  pinPolicyRequest,
  pinProjectRequest,
  pinSurfaceRequest,
  projectKeyFromRequest,
  type PanelRequest,
} from '../src/core/panel-request.js';
import { memoryStore } from '../src/core/storage.js';

const panel = (payload: PanelRequest['payload'] = {}): PanelRequest => ({
  payload,
  context: { accountId: 'viewer', extension: { issue: { key: 'ENG-1' }, project: { key: 'ENG' } } },
});
const projectPage = (payload: PanelRequest['payload'] = {}): PanelRequest => ({
  payload,
  context: { accountId: 'viewer', extension: { project: { key: 'ENG' } } },
});
const adminPage = (payload: PanelRequest['payload'] = {}): PanelRequest => ({
  payload,
  context: { accountId: 'admin', extension: {} },
});

describe('pinIssueRequest', () => {
  it('uses the issue in view and accepts the same key in any case or padding', () => {
    for (const issueKey of [undefined, 'ENG-1', 'eng-1', ' ENG-1 ']) {
      const pinned = pinIssueRequest(panel(issueKey === undefined ? {} : { issueKey }));
      assert.equal(pinned.ok, true, String(issueKey));
      if (pinned.ok) {
        assert.equal(pinned.key, 'ENG-1');
        assert.equal(issueKeyFromRequest(pinned.request), 'ENG-1');
        assert.equal(projectKeyFromRequest(pinned.request), 'ENG');
        assert.equal(pinned.request.context?.accountId, 'viewer');
      }
    }
  });

  it('refuses a payload issue key for another issue', () => {
    const pinned = pinIssueRequest(panel({ issueKey: 'SEC-1' }));
    assert.equal(pinned.ok, false);
    if (!pinned.ok) {
      assert.equal(pinned.code, 'context_mismatch');
      assert.equal(pinned.stored, false);
      assert.match(pinned.message, /ENG-1, the issue in view/);
    }
  });

  it('refuses a payload project key for another project (decisionAccess policy lookup)', () => {
    const pinned = pinIssueRequest(panel({ issueKey: 'ENG-1', projectKey: 'SEC' }));
    assert.equal(pinned.ok, false);
    if (!pinned.ok) assert.equal(pinned.code, 'context_mismatch');
    const noProjectContext = pinIssueRequest({
      payload: { projectKey: 'SEC' },
      context: { extension: { issue: { key: 'ENG-1' } } },
    });
    assert.equal(noProjectContext.ok, false);
  });

  it('refuses issue-scoped calls from pages with no issue in view (project page, Configure page)', () => {
    for (const request of [projectPage({ issueKey: 'SEC-1' }), adminPage({ issueKey: 'SEC-1' }), { payload: { issueKey: 'SEC-1' } }]) {
      const pinned = pinIssueRequest(request);
      assert.equal(pinned.ok, false);
      if (!pinned.ok) assert.equal(pinned.code, 'no_issue_context');
    }
  });

  it('does not echo an overlong payload key back in full', () => {
    const pinned = pinIssueRequest(panel({ issueKey: `X-${'9'.repeat(500)}` }));
    assert.equal(pinned.ok, false);
    if (!pinned.ok) assert.ok(pinned.message.length < 250);
  });
});

describe('pinProjectRequest', () => {
  it('uses the project in view on the project page and the issue panel', () => {
    for (const request of [projectPage(), projectPage({ projectKey: 'eng' }), panel()]) {
      const pinned = pinProjectRequest(request);
      assert.equal(pinned.ok, true);
      if (pinned.ok) assert.equal(projectKeyFromRequest(pinned.request), 'ENG');
    }
  });

  it('refuses another project and calls with no project in view', () => {
    const other = pinProjectRequest(projectPage({ projectKey: 'SEC' }));
    assert.equal(other.ok, false);
    if (!other.ok) assert.equal(other.code, 'context_mismatch');
    const none = pinProjectRequest(adminPage({ projectKey: 'SEC' }));
    assert.equal(none.ok, false);
    if (!none.ok) assert.equal(none.code, 'no_project_context');
  });
});

describe('pinPolicyRequest', () => {
  it('pins to the project in view and refuses another project there', () => {
    const same = pinPolicyRequest(projectPage({ projectKey: 'ENG' }));
    assert.equal(same.ok, true);
    if (same.ok) assert.equal(same.key, 'ENG');
    const other = pinPolicyRequest(projectPage({ projectKey: 'SEC' }));
    assert.equal(other.ok, false);
    const fromPanel = pinPolicyRequest(panel({ projectKey: 'SEC' }));
    assert.equal(fromPanel.ok, false);
    const otherIssue = pinPolicyRequest(panel({ issueKey: 'SEC-1' }));
    assert.equal(otherIssue.ok, false);
  });

  it('keeps the Configure page behaviour: default policy, or a named project (save is authorized server-side)', () => {
    const fallback = pinPolicyRequest(adminPage());
    assert.equal(fallback.ok, true);
    if (fallback.ok) assert.equal(fallback.key, undefined);
    const named = pinPolicyRequest(adminPage({ projectKey: 'OPS' }));
    assert.equal(named.ok, true);
    if (named.ok) assert.equal(projectKeyFromRequest(named.request), 'OPS');
  });

  it('keeps unrelated payload fields (policy draft, preview proposal)', () => {
    const pinned = pinPolicyRequest(projectPage({ approvalFromRisk: 'medium', summary: 'x', confidence: 0.5 }));
    assert.equal(pinned.ok, true);
    if (pinned.ok) {
      assert.equal(pinned.request.payload?.approvalFromRisk, 'medium');
      assert.equal(pinned.request.payload?.summary, 'x');
      assert.equal(pinned.request.payload?.confidence, 0.5);
    }
  });
});

describe('pinSurfaceRequest (saved filters)', () => {
  it('pins issue filters to the issue in view and project filters to the project in view', () => {
    assert.equal(pinSurfaceRequest(panel({ issueKey: 'SEC-1' }), 'issue').ok, false);
    assert.equal(pinSurfaceRequest(projectPage({ projectKey: 'SEC' }), 'project').ok, false);
    assert.equal(pinSurfaceRequest(projectPage(), 'issue').ok, false);
    assert.equal(pinSurfaceRequest(panel(), 'issue').ok, true);
    assert.equal(pinSurfaceRequest(projectPage(), 'project').ok, true);
  });
});

describe('cross-issue read through the panel path (end to end with the action layer)', () => {
  it('a viewer of ENG-1 cannot list, export, verify, or decide SEC-1 receipts', async () => {
    const app = createActions({
      store: memoryStore(),
      postComment: async () => ({ ok: true }),
      now: () => 4_000_000,
      log: () => undefined,
    });
    const secret = await app.recordChange({
      issueKey: 'SEC-1',
      summary: 'Rotate the payroll database credentials',
      riskLevel: 'high',
      confidence: 0.9,
      reasons: 'Quarterly rotation',
    });
    assert.equal(secret.ok, true);

    // The old resolver passed the payload key straight through; the action layer itself has no viewer.
    const leaked = await app.listReceipts({ issueKey: issueKeyFromRequest(panel({ issueKey: 'SEC-1' })) });
    assert.equal(leaked.count, 1, 'precondition: an unpinned read reaches another issue');

    // Pinned: refused before any storage read, so nothing about SEC-1 reaches the caller.
    const pinned = pinIssueRequest(panel({ issueKey: 'SEC-1' }));
    assert.equal(pinned.ok, false);
    assert.doesNotMatch(JSON.stringify(pinned), /payroll/);

    // The issue in view still works.
    const own = pinIssueRequest(panel({ issueKey: 'eng-1' }));
    assert.equal(own.ok, true);
    if (own.ok) {
      const listed = await app.listReceipts({ issueKey: issueKeyFromRequest(own.request) });
      assert.equal(listed.ok, true);
      assert.equal(listed.count, 0);
    }
  });
});

describe('resolver wiring', () => {
  const source = readFileSync(new URL('../src/resolver.ts', import.meta.url), 'utf8');
  const bodies = source.split("resolver.define('").slice(1);
  const pins: Record<string, RegExp> = {
    listReceipts: /pinIssueRequest\(raw\)/,
    decisionAccess: /pinIssueRequest\(raw\)/,
    approveReceipt: /decideFromPanel\(app, request, 'approved'\)/,
    declineReceipt: /decideFromPanel\(app, request, 'declined'\)/,
    exportReceipts: /pinIssueRequest\(raw\)/,
    verifyReceipts: /pinIssueRequest\(raw\)/,
    verifyProjectReceipts: /pinProjectRequest\(raw\)/,
    listProjectReceipts: /pinProjectRequest\(raw\)/,
    exportProjectReceipts: /pinProjectRequest\(raw\)/,
    getPolicy: /pinPolicyRequest\(raw\)/,
    savePolicy: /pinPolicyRequest\(raw\)/,
    policyAccess: /pinPolicyRequest\(raw\)/,
    previewPolicy: /pinPolicyRequest\(raw\)/,
    getSavedFilters: /pinSurfaceRequest\(raw, surface\)/,
    saveFilters: /pinSurfaceRequest\(raw, surface\)/,
    clearSavedFilters: /pinSurfaceRequest\(raw, surface\)/,
  };

  it('every resolver is pinned (a new resolver must be added here and pinned)', () => {
    const names = bodies.map((body) => body.slice(0, body.indexOf("'")));
    assert.deepEqual([...names].sort(), Object.keys(pins).sort());
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf("'"));
      assert.match(body, pins[name], name);
    }
  });

  it('decideFromPanel pins before reading the issue key', () => {
    const decide = source.slice(source.indexOf('async function decideFromPanel'), source.indexOf("resolver.define('"));
    assert.ok(decide.indexOf('pinIssueRequest(raw)') < decide.indexOf('issueKeyFromRequest(request)'));
  });

  it('resolver bodies read keys only from the pinned request, never the raw one', () => {
    const rawReads = source.match(/\w+FromRequest\(raw\b/g) ?? [];
    assert.deepEqual([...new Set(rawReads)], ['surfaceFromRequest(raw'], 'only the surface (not a key) is read from the raw request');
  });
});
