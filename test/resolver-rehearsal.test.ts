/**
 * Resolver-level rehearsal for the policy and saved-filter resolvers (ROADMAP suggested step after
 * 2.18.0). Drives the shipped UI resolver (`createResolverHandler` in src/resolver.ts) in the
 * `@forge/resolver` dispatch shape — `{ call: { functionKey, payload }, context: { extension } }`
 * plus the invocation principal — over the in-memory action layer, exactly as the Configure page,
 * project page, and issue panel call it (same payloads as src/frontend/*.jsx).
 *
 * The Jira permission lookups are fakes keyed by the signed-in principal, the way `asUser()` answers
 * for the caller in production. Nothing here talks to Jira or Forge storage.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import type { PermissionLookup } from '../src/core/permissions.js';
import { storageKeyForDefaultPolicy, storageKeyForProjectPolicy } from '../src/core/policy.js';
import { storageKeyForSavedFilters } from '../src/core/saved-filters.js';
import { memoryStore } from '../src/core/storage.js';
import { createResolverHandler } from '../src/resolver.js';

const PROJECT = 'DEMO';
const ISSUE = 'DEMO-1';
const OTHER_PROJECT = 'OPS';
const OTHER_ISSUE = 'OPS-9';

const JIRA_ADMIN = 'acct-jira-admin';
const PROJECT_ADMIN = 'acct-project-admin';
const MEMBER = 'acct-member';
const FLAKY = 'acct-flaky';

type Extension = { type?: string; issue?: { key: string }; project?: { key: string } };

const CONFIGURE: Extension = { type: 'jira:adminPage' };
const PROJECT_PAGE: Extension = { type: 'jira:projectPage', project: { key: PROJECT } };
const ISSUE_PANEL: Extension = { type: 'jira:issuePanel', issue: { key: ISSUE }, project: { key: PROJECT } };

function setup() {
  const inner = memoryStore();
  const writes: string[] = [];
  const deletes: string[] = [];
  const store = {
    ...inner,
    set: async (key: string, value: unknown) => {
      writes.push(key);
      return inner.set(key, value);
    },
    delete: async (key: string) => {
      deletes.push(key);
      return inner.delete!(key);
    },
  };
  const comments: string[] = [];
  const events: string[] = [];
  // The principal of the call in flight. Production lookups run asUser(), i.e. as this account.
  let caller: string | undefined;
  const lookups = { global: 0, project: 0 };
  const failure: PermissionLookup = { status: 'unavailable', httpStatus: 503, detail: 'Jira had an error (HTTP 503).' };
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasGlobalPermission: async (permission) => {
      lookups.global += 1;
      assert.equal(permission, 'ADMINISTER');
      if (caller === FLAKY) return failure;
      return { status: caller === JIRA_ADMIN ? 'granted' : 'denied' };
    },
    hasProjectPermission: async (projectKey, permission) => {
      lookups.project += 1;
      assert.equal(permission, 'ADMINISTER_PROJECTS');
      if (caller === FLAKY) throw new Error('socket hang up');
      return { status: caller === PROJECT_ADMIN && projectKey === PROJECT ? 'granted' : 'denied' };
    },
    now: (() => {
      let clock = Date.UTC(2026, 11, 14, 15, 0, 0);
      return () => (clock += 1_000);
    })(),
    log: (_level, event) => {
      events.push(event.event);
    },
  });
  const handler = createResolverHandler(app);
  /** `null` = no signed-in principal. A client-supplied context.accountId is always sent and must never count. */
  const call = async (
    functionKey: string,
    payload: Record<string, unknown>,
    extension: Extension,
    accountId: string | null,
  ) => {
    caller = accountId ?? undefined;
    try {
      return (await handler(
        { call: { functionKey, payload }, context: { extension, accountId: JIRA_ADMIN } },
        accountId ? { principal: { accountId } } : undefined,
      )) as Record<string, unknown>;
    } finally {
      caller = undefined;
    }
  };
  return { app, inner, writes, deletes, comments, events, lookups, call };
}

describe('policy resolvers through the shipped UI resolver', () => {
  it('Configure page: Jira admin reads, checks access, previews, and saves the default policy', async () => {
    const { call, inner, writes, comments } = setup();

    const before = await call('getPolicy', {}, CONFIGURE, JIRA_ADMIN);
    assert.equal(before.ok, true);
    assert.equal(before.source, 'builtin');
    assert.equal(before.projectKey, null);
    assert.equal((before.policy as { approvalFromRisk: string }).approvalFromRisk, 'high');

    const access = await call('policyAccess', {}, CONFIGURE, JIRA_ADMIN);
    assert.equal(access.ok, true);
    assert.equal(access.scope, 'default');
    assert.equal(access.canEdit, true);

    // Dry run of an unsaved draft: medium and up would be pending. Nothing is written.
    const preview = await call(
      'previewPolicy',
      { approvalFromRisk: 'medium', allowedAccountIds: '', requirePermission: 'none' },
      CONFIGURE,
      JIRA_ADMIN,
    );
    assert.equal(preview.ok, true);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.stored, false);
    assert.equal(preview.source, 'draft');
    assert.equal(writes.length, 0);

    const saved = await call(
      'savePolicy',
      { approvalFromRisk: 'medium', allowedAccountIds: ` ${PROJECT_ADMIN} , `, requirePermission: 'none' },
      CONFIGURE,
      JIRA_ADMIN,
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.source, 'default');
    assert.deepEqual(writes, [storageKeyForDefaultPolicy()]);
    const stored = (await inner.get(storageKeyForDefaultPolicy())) as { approvalFromRisk: string; allowedAccountIds: string[] };
    assert.equal(stored.approvalFromRisk, 'medium');
    assert.deepEqual(stored.allowedAccountIds, [PROJECT_ADMIN]);

    const after = await call('getPolicy', {}, CONFIGURE, MEMBER);
    assert.equal(after.source, 'default');
    // The project page inherits the default until the project saves its own.
    const inherited = await call('getPolicy', { projectKey: PROJECT }, PROJECT_PAGE, MEMBER);
    assert.equal(inherited.source, 'default');
    assert.equal(inherited.projectKey, PROJECT);
    assert.equal(comments.length, 0);
  });

  it('Configure page: a non-admin, a forged context account, and a failed lookup cannot save', async () => {
    const { call, writes, events } = setup();

    const access = await call('policyAccess', {}, CONFIGURE, MEMBER);
    assert.equal(access.canEdit, false);
    assert.equal(typeof access.message, 'string');

    const loosen = { approvalFromRisk: 'critical', allowedAccountIds: MEMBER, requirePermission: 'none' };
    const denied = await call('savePolicy', loosen, CONFIGURE, MEMBER);
    assert.equal(denied.ok, false);
    assert.equal(denied.stored, false);

    // No principal: the client sends context.accountId = the Jira admin, which must not count.
    const anonymous = await call('savePolicy', loosen, CONFIGURE, null);
    assert.equal(anonymous.ok, false);
    assert.equal(anonymous.code, 'not_signed_in');
    const anonymousAccess = await call('policyAccess', {}, CONFIGURE, null);
    assert.equal(anonymousAccess.canEdit, false);
    assert.equal(anonymousAccess.code, 'not_signed_in');

    // Jira answered 503: fail closed, say the check could not run, mark it retryable.
    const flaky = await call('savePolicy', loosen, CONFIGURE, FLAKY);
    assert.equal(flaky.ok, false);
    assert.equal(flaky.code, 'permission_unavailable');
    assert.equal(flaky.retryable, true);
    assert.ok(events.includes('policy_permission_check_failed'));

    // An invalid policy is refused before any permission lookup or write.
    const invalid = await call('savePolicy', { approvalFromRisk: 'low' }, CONFIGURE, JIRA_ADMIN);
    assert.equal(invalid.ok, false);

    assert.equal(writes.length, 0);
  });

  it('project page: project admin saves the project policy, which then gates new receipts', async () => {
    const { call, app, inner, writes, lookups } = setup();

    const memberAccess = await call('policyAccess', { projectKey: PROJECT }, PROJECT_PAGE, MEMBER);
    assert.equal(memberAccess.scope, 'project');
    assert.equal(memberAccess.canEdit, false);
    const memberSave = await call('savePolicy', { projectKey: PROJECT, approvalFromRisk: 'critical' }, PROJECT_PAGE, MEMBER);
    assert.equal(memberSave.ok, false);
    assert.equal(memberSave.stored, false);
    assert.equal(writes.length, 0);

    // A project admin is not a Jira admin: global lookup first (denied), then the project lookup.
    lookups.global = 0;
    lookups.project = 0;
    const adminAccess = await call('policyAccess', { projectKey: PROJECT }, PROJECT_PAGE, PROJECT_ADMIN);
    assert.equal(adminAccess.canEdit, true);
    assert.deepEqual(lookups, { global: 1, project: 1 });

    // A Jira admin needs only the global lookup.
    lookups.global = 0;
    lookups.project = 0;
    const jiraAdminAccess = await call('policyAccess', { projectKey: PROJECT }, PROJECT_PAGE, JIRA_ADMIN);
    assert.equal(jiraAdminAccess.canEdit, true);
    assert.deepEqual(lookups, { global: 1, project: 0 });

    const saved = await call(
      'savePolicy',
      { projectKey: PROJECT, approvalFromRisk: 'critical', allowedAccountIds: '', requirePermission: 'ADMINISTER_PROJECTS' },
      PROJECT_PAGE,
      PROJECT_ADMIN,
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.source, 'project');
    assert.deepEqual(writes, [storageKeyForProjectPolicy(PROJECT)]);
    assert.equal(await inner.get(storageKeyForDefaultPolicy()), undefined);

    const read = await call('getPolicy', { projectKey: PROJECT }, PROJECT_PAGE, MEMBER);
    assert.equal(read.source, 'project');
    assert.equal((read.policy as { approvalFromRisk: string }).approvalFromRisk, 'critical');
    // The issue panel of an issue in the project sees the same policy.
    const fromPanel = await call('getPolicy', {}, ISSUE_PANEL, MEMBER);
    assert.equal(fromPanel.source, 'project');

    // Saved policy preview (no draft) and the "Check without recording" proposal.
    const savedPreview = await call('previewPolicy', { projectKey: PROJECT }, PROJECT_PAGE, MEMBER);
    assert.equal(savedPreview.source, 'project');
    const high = await call(
      'previewPolicy',
      { projectKey: PROJECT, approvalFromRisk: 'critical', summary: 'Rotate the key', riskLevel: 'high', confidence: '0.8', reasons: 'Scheduled' },
      PROJECT_PAGE,
      MEMBER,
    );
    assert.equal((high.proposal as { result: string; reviewStatus: string }).result, 'accepted');
    assert.equal((high.proposal as { reviewStatus: string }).reviewStatus, 'not_required');
    const bad = await call(
      'previewPolicy',
      { projectKey: PROJECT, summary: 'Rotate the key', riskLevel: 'severe', confidence: '1.4', reasons: 'x' },
      PROJECT_PAGE,
      MEMBER,
    );
    assert.equal((bad.proposal as { result: string }).result, 'rejected');
    assert.equal(writes.length, 1, 'previews never write');

    // The saved project policy is the one record-change applies: high is no longer pending.
    const recorded = await app.recordChange({
      issueKey: ISSUE,
      summary: 'Rotate the signing key',
      riskLevel: 'high',
      confidence: 0.8,
      reasons: 'Scheduled rotation',
    });
    const receipt = recorded.receipt as { result: string; review?: { status: string } };
    assert.equal(receipt.result, 'accepted');
    assert.notEqual(receipt.review?.status, 'pending');
  });

  it('pins policy calls to the page in view (another project or issue is refused, nothing written)', async () => {
    const { call, writes } = setup();
    const loosen = { approvalFromRisk: 'critical', requirePermission: 'none' };

    for (const functionKey of ['getPolicy', 'policyAccess', 'previewPolicy']) {
      const fromPage = await call(functionKey, { projectKey: OTHER_PROJECT }, PROJECT_PAGE, JIRA_ADMIN);
      assert.equal(fromPage.ok, false, functionKey);
      assert.equal(fromPage.code, 'context_mismatch', functionKey);
      const fromPanel = await call(functionKey, { issueKey: OTHER_ISSUE }, ISSUE_PANEL, JIRA_ADMIN);
      assert.equal(fromPanel.code, 'context_mismatch', functionKey);
    }
    const crossSave = await call('savePolicy', { projectKey: OTHER_PROJECT, ...loosen }, PROJECT_PAGE, JIRA_ADMIN);
    assert.equal(crossSave.code, 'context_mismatch');
    assert.equal(crossSave.stored, false);
    const panelSave = await call('savePolicy', { projectKey: OTHER_PROJECT, ...loosen }, ISSUE_PANEL, JIRA_ADMIN);
    assert.equal(panelSave.code, 'context_mismatch');

    // Same project in another case is the same project.
    const sameCase = await call('getPolicy', { projectKey: PROJECT.toLowerCase() }, PROJECT_PAGE, MEMBER);
    assert.equal(sameCase.ok, true);

    // A malformed project key from the Configure page never falls back to the default policy.
    const malformed = await call('savePolicy', { projectKey: 'not a key!', ...loosen }, CONFIGURE, JIRA_ADMIN);
    assert.equal(malformed.ok, false);
    const malformedAccess = await call('policyAccess', { projectKey: 'not a key!' }, CONFIGURE, JIRA_ADMIN);
    assert.equal(malformedAccess.ok, false);

    // The Configure page may name a project, but saving it is still authorized per project.
    const memberNamed = await call('savePolicy', { projectKey: OTHER_PROJECT, ...loosen }, CONFIGURE, PROJECT_ADMIN);
    assert.equal(memberNamed.ok, false);
    assert.equal(memberNamed.stored, false);

    assert.equal(writes.length, 0);
  });
});

describe('saved-filter resolvers through the shipped UI resolver', () => {
  it('remembers, reloads, isolates, and clears last-used filters per user and surface', async () => {
    const { call, app, inner, writes, deletes } = setup();
    await app.recordChange({ issueKey: ISSUE, summary: 'Rotate key', riskLevel: 'high', confidence: 0.8, reasons: 'Scheduled' });
    await app.recordChange({ issueKey: ISSUE, summary: 'Fix typo', riskLevel: 'low', confidence: 0.9, reasons: 'Docs' });
    writes.length = 0;
    deletes.length = 0; // per-issue lock releases from the two records

    // Issue panel Apply with remember: list is filtered, and the filter is saved for this user.
    const listed = await call(
      'listReceipts',
      { issueKey: ISSUE, riskLevel: 'high', fromDate: '2026-12-14', toDate: '2026-12-14', surface: 'issue', remember: true },
      ISSUE_PANEL,
      MEMBER,
    );
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.filterSaved, true);
    const issueKey = storageKeyForSavedFilters(MEMBER, 'issue', PROJECT)!;
    assert.deepEqual(writes, [issueKey]);

    // Reload: the panel asks for the saved filter.
    const reloaded = await call('getSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, MEMBER);
    assert.equal(reloaded.ok, true);
    assert.equal(reloaded.saved, true);
    assert.equal((reloaded.filter as { riskLevel: string }).riskLevel, 'high');
    assert.equal((reloaded.filter as { fromDate: string }).fromDate, '2026-12-14');

    // Re-applying the same filter does not write again.
    const again = await call(
      'listReceipts',
      { issueKey: ISSUE, riskLevel: 'high', fromDate: '2026-12-14', toDate: '2026-12-14', surface: 'issue', remember: true },
      ISSUE_PANEL,
      MEMBER,
    );
    assert.equal(again.filterSaved, true);
    assert.equal(writes.length, 1);

    // Another user, the project page surface, and no principal each see nothing.
    const otherUser = await call('getSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, JIRA_ADMIN);
    assert.equal(otherUser.ok, true);
    assert.equal(otherUser.filter, null);
    const projectSurface = await call('getSavedFilters', { projectKey: PROJECT, surface: 'project' }, PROJECT_PAGE, MEMBER);
    assert.equal(projectSurface.ok, true);
    assert.equal(projectSurface.filter, null);
    // No principal: the client-supplied context.accountId (the Jira admin) is ignored.
    const anonymous = await call('getSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, null);
    assert.equal(anonymous.ok, false);
    assert.equal(anonymous.filter, null);

    // Project page remembers its own filter under its own key.
    const projectList = await call(
      'listProjectReceipts',
      { projectKey: PROJECT, result: 'accepted', surface: 'project', remember: true },
      PROJECT_PAGE,
      MEMBER,
    );
    assert.equal(projectList.ok, true);
    assert.equal(projectList.filterSaved, true);
    const projectKey = storageKeyForSavedFilters(MEMBER, 'project', PROJECT)!;
    assert.deepEqual(writes, [issueKey, projectKey]);

    // A list without remember leaves the saved filter alone.
    await call('listReceipts', { issueKey: ISSUE, riskLevel: 'low', surface: 'issue' }, ISSUE_PANEL, MEMBER);
    assert.equal(writes.length, 2);

    // Clear on the issue panel removes only this user's issue-surface filter.
    const cleared = await call('clearSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, MEMBER);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.cleared, true);
    assert.deepEqual(deletes, [issueKey]);
    assert.equal(await inner.get(issueKey), undefined);
    assert.notEqual(await inner.get(projectKey), undefined);
    const afterClear = await call('getSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, MEMBER);
    assert.equal(afterClear.filter, null);
  });

  it('refuses bad filters, other scopes, and calls without a panel or page context', async () => {
    const { call, writes, deletes } = setup();

    // From after To: rejected with a message, nothing saved.
    const backwards = await call(
      'saveFilters',
      { issueKey: ISSUE, surface: 'issue', fromDate: '2026-12-20', toDate: '2026-12-01' },
      ISSUE_PANEL,
      MEMBER,
    );
    assert.equal(backwards.ok, false);
    assert.ok(Array.isArray(backwards.errors) && (backwards.errors as string[]).length > 0);

    // Another issue or project than the one in view.
    const crossIssue = await call('getSavedFilters', { issueKey: OTHER_ISSUE, surface: 'issue' }, ISSUE_PANEL, MEMBER);
    assert.equal(crossIssue.code, 'context_mismatch');
    assert.equal(crossIssue.filter, null);
    const crossProject = await call('saveFilters', { projectKey: OTHER_PROJECT, surface: 'project', riskLevel: 'high' }, PROJECT_PAGE, MEMBER);
    assert.equal(crossProject.code, 'context_mismatch');
    const crossClear = await call('clearSavedFilters', { projectKey: OTHER_PROJECT, surface: 'project' }, PROJECT_PAGE, MEMBER);
    assert.equal(crossClear.code, 'context_mismatch');

    // Asking for issue filters from the project page (no issue in view).
    const wrongSurface = await call('saveFilters', { issueKey: ISSUE, surface: 'issue', riskLevel: 'high' }, PROJECT_PAGE, MEMBER);
    assert.equal(wrongSurface.code, 'no_issue_context');

    // The Configure page has neither an issue nor a project.
    for (const functionKey of ['getSavedFilters', 'saveFilters', 'clearSavedFilters']) {
      const none = await call(functionKey, { riskLevel: 'high' }, CONFIGURE, MEMBER);
      assert.equal(none.ok, false, functionKey);
    }

    // Signed out: cannot save or clear (and the forged context account does not count).
    const anonymousSave = await call('saveFilters', { issueKey: ISSUE, surface: 'issue', riskLevel: 'high' }, ISSUE_PANEL, null);
    assert.equal(anonymousSave.ok, false);
    const anonymousClear = await call('clearSavedFilters', { issueKey: ISSUE, surface: 'issue' }, ISSUE_PANEL, null);
    assert.equal(anonymousClear.ok, false);

    assert.equal(writes.length, 0);
    assert.equal(deletes.length, 0);
  });
});

describe('policy requirePermission input (2.19.0)', () => {
  it('refuses an unknown or non-string requirePermission instead of saving it as none', async () => {
    const { call, writes } = setup();
    for (const requirePermission of ['ADMINISTER_PROJECT', 'admin', true, 1]) {
      const saved = await call('savePolicy', { approvalFromRisk: 'high', requirePermission }, CONFIGURE, JIRA_ADMIN);
      assert.equal(saved.ok, false, String(requirePermission));
      assert.match((saved.errors as string[]).join(' '), /requirePermission/, String(requirePermission));
      const preview = await call('previewPolicy', { approvalFromRisk: 'high', requirePermission }, CONFIGURE, JIRA_ADMIN);
      assert.equal(preview.ok, false, String(requirePermission));
    }
    assert.equal(writes.length, 0);

    // Case is forgiven for the two real values; blank keeps the default (none).
    const lower = await call('savePolicy', { approvalFromRisk: 'high', requirePermission: 'administer_projects' }, CONFIGURE, JIRA_ADMIN);
    assert.equal(lower.ok, true);
    assert.equal((lower.policy as { requirePermission: string }).requirePermission, 'ADMINISTER_PROJECTS');
    const none = await call('savePolicy', { approvalFromRisk: 'high', requirePermission: 'NONE' }, CONFIGURE, JIRA_ADMIN);
    assert.equal((none.policy as { requirePermission: string }).requirePermission, 'none');
    const blank = await call('savePolicy', { approvalFromRisk: 'high', requirePermission: '  ' }, CONFIGURE, JIRA_ADMIN);
    assert.equal((blank.policy as { requirePermission: string }).requirePermission, 'none');
  });
});
