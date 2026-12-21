import ResolverExport from '@forge/resolver';
import * as forgeActions from './actions';
import type { ActionPayload } from './actions';
import { isIssueKey, isProjectKey } from './core/issue-key';
import {
  filterPayloadFromRequest,
  previewPayloadFromRequest,
  savedFilterPayloadFromRequest,
  surfaceFromRequest,
  issueKeyFromRequest,
  projectKeyFromRequest,
  pinIssueRequest,
  pinPolicyRequest,
  pinProjectRequest,
  pinSurfaceRequest,
  type PanelRequest,
  type ScopeRefusal,
} from './core/panel-request';
import { logAppEvent } from './core/telemetry';

/**
 * The Forge bundler hands us the Resolver class as the default export. Plain Node ESM (the offline
 * tests) hands us the CommonJS exports object instead, with the class on `.default`. Accept both.
 */
const Resolver: typeof ResolverExport =
  (ResolverExport as unknown as { default?: typeof ResolverExport }).default ?? ResolverExport;

/**
 * The action-layer calls the resolvers make. Production passes the Forge-backed functions from
 * ./actions (KVS, Jira REST); the offline demo rehearsal passes createActions() over a memory store,
 * so the exact resolver code (scope pinning, Forge context handling) runs in tests too.
 */
type Action = (payload: ActionPayload) => Promise<Record<string, unknown>>;
export type ResolverActions = {
  listReceipts: Action;
  decideFromPayload: Action;
  decisionAccess: Action;
  exportReceipts: Action;
  verifyReceipts: Action;
  verifyProjectReceipts: Action;
  listProjectReceipts: Action;
  exportProjectReceipts: Action;
  getPolicy: Action;
  savePolicy: Action;
  policyAccess: Action;
  previewPolicy: Action;
  getSavedFilters: Action;
  saveFilters: Action;
  clearSavedFilters: Action;
  withRemembered: (payload: ActionPayload, listed: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

/**
 * Every resolver below runs on a request pinned to the issue or project in view (Forge context),
 * never to a key the client chose. Refusals write nothing and are logged without payload data.
 */
function refused(name: string, request: PanelRequest, refusal: ScopeRefusal, extra: Record<string, unknown> = {}) {
  logAppEvent('warn', {
    event: 'resolver_scope_refused',
    issueKey: request.context?.extension?.issue?.key,
    projectKey: request.context?.extension?.project?.key,
    extra: { resolver: name, code: refusal.code },
  });
  return { ...extra, ...refusal };
}

async function decideFromPanel(app: ResolverActions, raw: PanelRequest, status: 'approved' | 'declined') {
  const pinned = pinIssueRequest(raw);
  if (!pinned.ok) {
    return refused(status === 'approved' ? 'approveReceipt' : 'declineReceipt', raw, pinned);
  }
  const request = pinned.request;
  const issueKey = issueKeyFromRequest(request);
  const receiptId = typeof request.payload?.receiptId === 'string' ? request.payload.receiptId.trim() : '';
  if (!issueKey || !isIssueKey(issueKey)) {
    return { ok: false, errors: ['A valid issue key is required to decide a receipt.'], storageWritten: false, commentWritten: false };
  }
  // A missing receipt id goes to the action layer too, which answers with code missing_receipt_id
  // and the pending receipt list (same shape as decide-receipt) and stores nothing.
  const note = typeof request.payload?.note === 'string' ? request.payload.note : undefined;
  return app.decideFromPayload({
    issueKey,
    receiptId,
    decision: status,
    note,
    context: { accountId: request.context?.accountId },
  });
}

/** Builds the shared UI resolver (issue panel, project page, Configure page) over the given actions. */
export function createResolverHandler(app: ResolverActions) {
  const resolver = new Resolver();

  resolver.define('listReceipts', async (raw: PanelRequest) => {
    const pinned = pinIssueRequest(raw);
    if (!pinned.ok) {
      return refused('listReceipts', raw, pinned, { receipts: [], summaries: [], count: 0, pendingCount: 0 });
    }
    const request = pinned.request;
    const issueKey = issueKeyFromRequest(request);
    if (!issueKey || !isIssueKey(issueKey)) {
      return { ok: false, errors: ['No valid issue key in this panel.'], receipts: [], summaries: [], count: 0, pendingCount: 0 };
    }
    const listed = await app.listReceipts({ issueKey, ...filterPayloadFromRequest(request) });
    return app.withRemembered(savedFilterPayloadFromRequest(request, 'issue'), listed);
  });

  resolver.define('decisionAccess', async (raw: PanelRequest) => {
    const pinned = pinIssueRequest(raw);
    if (!pinned.ok) {
      return refused('decisionAccess', raw, pinned);
    }
    const request = pinned.request;
    const issueKey = issueKeyFromRequest(request);
    const projectKey = projectKeyFromRequest(request);
    return app.decisionAccess({
      issueKey: issueKey && isIssueKey(issueKey) ? issueKey : undefined,
      projectKey,
      context: { accountId: request.context?.accountId },
    });
  });

  resolver.define('approveReceipt', async (request: PanelRequest) => {
    return decideFromPanel(app, request, 'approved');
  });

  resolver.define('declineReceipt', async (request: PanelRequest) => {
    return decideFromPanel(app, request, 'declined');
  });

  resolver.define('exportReceipts', async (raw: PanelRequest) => {
    const pinned = pinIssueRequest(raw);
    if (!pinned.ok) {
      return refused('exportReceipts', raw, pinned);
    }
    const request = pinned.request;
    const issueKey = issueKeyFromRequest(request);
    if (!issueKey || !isIssueKey(issueKey)) {
      return { ok: false, errors: ['A valid issue key is required to export.'] };
    }
    return app.exportReceipts({ issueKey, ...filterPayloadFromRequest(request) });
  });

  resolver.define('verifyReceipts', async (raw: PanelRequest) => {
    const pinned = pinIssueRequest(raw);
    if (!pinned.ok) {
      return refused('verifyReceipts', raw, pinned);
    }
    const request = pinned.request;
    const issueKey = issueKeyFromRequest(request);
    if (!issueKey || !isIssueKey(issueKey)) {
      return { ok: false, errors: ['A valid issue key is required to verify the chain.'] };
    }
    return app.verifyReceipts({ issueKey });
  });

  resolver.define('verifyProjectReceipts', async (raw: PanelRequest) => {
    const pinned = pinProjectRequest(raw);
    if (!pinned.ok) {
      return refused('verifyProjectReceipts', raw, pinned);
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { ok: false, errors: ['A valid project key is required to verify chains.'] };
    }
    const cursor = typeof request.payload?.cursor === 'string' ? request.payload.cursor : undefined;
    return app.verifyProjectReceipts({ projectKey, cursor });
  });

  resolver.define('listProjectReceipts', async (raw: PanelRequest) => {
    const pinned = pinProjectRequest(raw);
    if (!pinned.ok) {
      return refused('listProjectReceipts', raw, pinned, { receipts: [], count: 0 });
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { ok: false, errors: ['No valid project key in this page.'], receipts: [], count: 0 };
    }
    const listed = await app.listProjectReceipts({ projectKey, ...filterPayloadFromRequest(request) });
    return app.withRemembered(savedFilterPayloadFromRequest(request, 'project'), listed);
  });

  resolver.define('exportProjectReceipts', async (raw: PanelRequest) => {
    const pinned = pinProjectRequest(raw);
    if (!pinned.ok) {
      return refused('exportProjectReceipts', raw, pinned);
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { ok: false, errors: ['A valid project key is required to export.'] };
    }
    return app.exportProjectReceipts({ projectKey, ...filterPayloadFromRequest(request) });
  });

  resolver.define('getPolicy', async (raw: PanelRequest) => {
    const pinned = pinPolicyRequest(raw);
    if (!pinned.ok) {
      return refused('getPolicy', raw, pinned);
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    return app.getPolicy(projectKey ? { projectKey } : {});
  });

  resolver.define('savePolicy', async (raw: PanelRequest) => {
    const pinned = pinPolicyRequest(raw);
    if (!pinned.ok) {
      return refused('savePolicy', raw, pinned);
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    return app.savePolicy({
      projectKey,
      approvalFromRisk: request.payload?.approvalFromRisk,
      allowedAccountIds: request.payload?.allowedAccountIds,
      requirePermission: request.payload?.requirePermission,
      // Only the Forge resolver context identifies the caller; a client payload cannot claim an account.
      context: { accountId: request.context?.accountId },
    });
  });

  resolver.define('policyAccess', async (raw: PanelRequest) => {
    const pinned = pinPolicyRequest(raw);
    if (!pinned.ok) {
      return refused('policyAccess', raw, pinned);
    }
    const request = pinned.request;
    const projectKey = projectKeyFromRequest(request);
    return app.policyAccess({ ...(projectKey ? { projectKey } : {}), context: { accountId: request.context?.accountId } });
  });

  resolver.define('previewPolicy', async (raw: PanelRequest) => {
    const pinned = pinPolicyRequest(raw);
    if (!pinned.ok) {
      return refused('previewPolicy', raw, pinned);
    }
    const request = pinned.request;
    return app.previewPolicy(previewPayloadFromRequest(request));
  });

  resolver.define('getSavedFilters', async (raw: PanelRequest) => {
    const surface = surfaceFromRequest(raw);
    const pinned = surface ? pinSurfaceRequest(raw, surface) : undefined;
    if (pinned && !pinned.ok) {
      return refused('getSavedFilters', raw, pinned, { filter: null });
    }
    const request = pinned ? pinned.request : raw;
    if (!surface) {
      return { ok: false, errors: ['Saved filters need an issue panel or project page context.'], filter: null };
    }
    return app.getSavedFilters(savedFilterPayloadFromRequest(request, surface));
  });

  resolver.define('saveFilters', async (raw: PanelRequest) => {
    const surface = surfaceFromRequest(raw);
    const pinned = surface ? pinSurfaceRequest(raw, surface) : undefined;
    if (pinned && !pinned.ok) {
      return refused('saveFilters', raw, pinned);
    }
    const request = pinned ? pinned.request : raw;
    if (!surface) {
      return { ok: false, errors: ['Saved filters need an issue panel or project page context.'] };
    }
    return app.saveFilters(savedFilterPayloadFromRequest(request, surface));
  });

  resolver.define('clearSavedFilters', async (raw: PanelRequest) => {
    const surface = surfaceFromRequest(raw);
    const pinned = surface ? pinSurfaceRequest(raw, surface) : undefined;
    if (pinned && !pinned.ok) {
      return refused('clearSavedFilters', raw, pinned);
    }
    const request = pinned ? pinned.request : raw;
    if (!surface) {
      return { ok: false, errors: ['Saved filters need an issue panel or project page context.'] };
    }
    return app.clearSavedFilters(savedFilterPayloadFromRequest(request, surface));
  });

  return resolver.getDefinitions();
}

export const handler = createResolverHandler(forgeActions);
