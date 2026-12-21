import api, { NeedsAuthenticationError, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { postIssueComment, runPermissionLookup } from './core/jira-client';
import type { KeyValueStore, StoredPage } from './core/storage';
import type { PermissionLookup } from './core/permissions';
import { logAppEvent } from './core/telemetry';
import { guardRovoActions, interpretVisibility, type InvocationContext, type VisibilityLookup } from './core/rovo-access';
import { createActions, type ActionPayload, type AppActions, type CommentResult } from './app';

export type { ActionPayload };

function addIssueComment(issueKey: string, text: string): Promise<CommentResult> {
  return postIssueComment(
    (useApp, body, headers) =>
      (useApp ? api.asApp() : api.asUser()).requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers,
        body,
      }),
    text,
  );
}

function lookupMyPermission(
  request: () => ReturnType<ReturnType<typeof api.asUser>['requestJira']>,
  permission: string,
  scope: string,
): Promise<PermissionLookup> {
  return runPermissionLookup(request, permission, scope, {
    isPlatformError: (error) => error instanceof NeedsAuthenticationError,
    log: logAppEvent,
  });
}

function hasProjectPermission(projectKey: string, permission: string): Promise<PermissionLookup> {
  return lookupMyPermission(
    () =>
      api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${permission}`, {
        headers: { Accept: 'application/json' },
      }),
    permission,
    projectKey,
  );
}

/** Global permission (for example ADMINISTER = Jira administrator) for the calling user. */
function hasGlobalPermission(permission: string): Promise<PermissionLookup> {
  return lookupMyPermission(
    () =>
      api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=${permission}`, {
        headers: { Accept: 'application/json' },
      }),
    permission,
    'global',
  );
}

/** Forge KVS reports a FAIL_IF_EXISTS collision as code KEY_CONFLICT (HTTP 409). */
export function isKeyConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as { code?: unknown; responseDetails?: { status?: unknown } };
  return candidate.code === 'KEY_CONFLICT' || candidate.responseDetails?.status === 409;
}

export const kvsStore: KeyValueStore = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: (key) => kvs.delete(key),
  async setIfAbsent(key, value, ttlSeconds) {
    try {
      await kvs.set(key, value, {
        keyPolicy: 'FAIL_IF_EXISTS',
        ...(ttlSeconds ? { ttl: { value: ttlSeconds, unit: 'SECONDS' as const } } : {}),
      });
      return true;
    } catch (error) {
      if (isKeyConflict(error)) {
        return false;
      }
      throw error;
    }
  },
  async queryPrefixPage(prefix, page): Promise<StoredPage> {
    let query = kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(Math.max(1, Math.min(100, Math.floor(page.limit))));
    if (page.cursor) {
      query = query.cursor(page.cursor);
    }
    const batch = await query.getMany();
    return {
      results: batch.results.map((item) => ({ key: item.key, value: item.value })),
      nextCursor: batch.nextCursor || undefined,
    };
  },
};

const app: AppActions = createActions({
  store: kvsStore,
  postComment: addIssueComment,
  hasProjectPermission,
  hasGlobalPermission,
  // Forge's user-consent prompt must reach the platform; storage-failure and permission-lookup handling rethrow it.
  isPlatformError: (error) => error instanceof NeedsAuthenticationError,
});

export const recordChange = (payload: ActionPayload) => app.recordChange(payload);
export const listReceipts = (payload: ActionPayload) => app.listReceipts(payload);
export const decideReceipt = (options: Parameters<AppActions['decideReceipt']>[0]) => app.decideReceipt(options);
export const decideFromPayload = (payload: ActionPayload) => app.decideFromPayload(payload);
export const decisionAccess = (payload: ActionPayload) => app.decisionAccess(payload);
export const verifyReceipts = (payload: ActionPayload) => app.verifyReceipts(payload);
export const verifyProjectReceipts = (payload: ActionPayload) => app.verifyProjectReceipts(payload);
export const exportReceipts = (payload: ActionPayload) => app.exportReceipts(payload);
export const listProjectReceipts = (payload: ActionPayload) => app.listProjectReceipts(payload);
export const exportProjectReceipts = (payload: ActionPayload) => app.exportProjectReceipts(payload);
export const getPolicy = (payload: ActionPayload) => app.getPolicy(payload);
export const savePolicy = (payload: ActionPayload) => app.savePolicy(payload);
export const policyAccess = (payload: ActionPayload) => app.policyAccess(payload);
export const previewPolicy = (payload: ActionPayload) => app.previewPolicy(payload);
export const getSavedFilters = (payload: ActionPayload) => app.getSavedFilters(payload);
export const saveFilters = (payload: ActionPayload) => app.saveFilters(payload);
export const clearSavedFilters = (payload: ActionPayload) => app.clearSavedFilters(payload);
export const withRemembered = (payload: ActionPayload, listed: Record<string, unknown>) => app.withRemembered(payload, listed);

/** Can the calling user see this issue in Jira? Same check as Atlassian's Rovo MCP issue-reader tutorial. */
async function canViewIssue(issueKey: string): Promise<VisibilityLookup> {
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`, {
    headers: { Accept: 'application/json' },
  });
  return interpretVisibility(response.status);
}

/** Can the calling user see (browse) this project in Jira? */
async function canViewProject(projectKey: string): Promise<VisibilityLookup> {
  const response = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, {
    headers: { Accept: 'application/json' },
  });
  return interpretVisibility(response.status);
}

/**
 * Rovo action / MCP tool entry points (src/index.ts). Same handlers as above, but each first checks that
 * the caller can see the named issue or project in Jira (2.17.0). The UI resolvers do not need this: they
 * are pinned to the issue or project the user already has open (2.16.0). Forge calls each one as
 * `handler(payload, context)`; the caller's account id is read from `context.principal` (2.23.0).
 */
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
    canViewIssue,
    canViewProject,
    isPlatformError: (error) => error instanceof NeedsAuthenticationError,
  },
);

export const rovoRecordChange = (payload: ActionPayload, context?: InvocationContext) => rovo.recordChange(payload, context);
export const rovoListReceipts = (payload: ActionPayload, context?: InvocationContext) => rovo.listReceipts(payload, context);
export const rovoDecideReceipt = (payload: ActionPayload, context?: InvocationContext) => rovo.decideReceipt(payload, context);
export const rovoVerifyReceipts = (payload: ActionPayload, context?: InvocationContext) => rovo.verifyReceipts(payload, context);
export const rovoExportReceipts = (payload: ActionPayload, context?: InvocationContext) => rovo.exportReceipts(payload, context);
export const rovoListProjectReceipts = (payload: ActionPayload, context?: InvocationContext) => rovo.listProjectReceipts(payload, context);
