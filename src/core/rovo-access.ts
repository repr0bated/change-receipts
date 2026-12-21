import type { ActionPayload } from '../app';
import { isIssueKey, isProjectKey, issueKeyFromPayload, projectKeyFromPayload } from './issue-key';
import type { PermissionLookup } from './permissions';
import { logAppEvent, type AppEvent, type LogLevel } from './telemetry';

/**
 * Read gate for the Rovo actions and MCP tools (2.17.0).
 *
 * Receipts live in this app's storage, not behind Jira's issue security. The UI resolvers are pinned to
 * the issue or project in view (2.16.0), but a Rovo action takes whatever issue or project key the user
 * names. Before an action reads or writes a trail, this gate asks Jira, as the calling user, whether that
 * user can see the issue (`GET /rest/api/3/issue/{key}?fields=summary`) or the project
 * (`GET /rest/api/3/project/{key}`), using the existing `read:jira-work` scope. This mirrors Atlassian's
 * "Read Jira issues with a Rovo MCP tool" pattern (`asUser()` so the agent cannot read what the user
 * cannot read).
 *
 * - 200: allowed, the action runs unchanged.
 * - 403 / 404: refused as `issue_not_visible` / `project_not_visible`. The message never says whether the
 *   issue exists, so the gate does not leak existence either.
 * - anything else (401, 429, 5xx, a network error): refused as `permission_unavailable`, fail closed.
 *
 * Refusals happen before any storage read, rate-limit slot, lock, or comment, and are logged as
 * `rovo_access_refused` with only the key, code, and HTTP status.
 */

export type VisibilityLookup = PermissionLookup;

export type RovoTarget = { kind: 'issue'; key: string } | { kind: 'project'; key: string };

export type RovoAccessDeps = {
  canViewIssue: (issueKey: string) => Promise<VisibilityLookup>;
  canViewProject: (projectKey: string) => Promise<VisibilityLookup>;
  /** Errors the platform must see (for example Forge's user-consent prompt). Rethrown, not swallowed. */
  isPlatformError?: (error: unknown) => boolean;
  log?: (level: LogLevel, event: AppEvent) => void;
};

export type RovoActionName =
  | 'recordChange'
  | 'listReceipts'
  | 'decideReceipt'
  | 'verifyReceipts'
  | 'exportReceipts'
  | 'listProjectReceipts';

export const ROVO_ACTION_NAMES: readonly RovoActionName[] = [
  'recordChange',
  'listReceipts',
  'decideReceipt',
  'verifyReceipts',
  'exportReceipts',
  'listProjectReceipts',
];

type Handler = (payload: ActionPayload) => Promise<Record<string, unknown>>;
export type RovoHandlers = Record<RovoActionName, Handler>;

/**
 * The second argument Forge passes to every function handler (Function arguments, "Context schema").
 * For a Rovo action or MCP tool the caller's Atlassian account id is here, as `principal.accountId`;
 * the payload only carries the action inputs plus the product context (cloudId, jira issue/project).
 */
export type InvocationContext = {
  principal?: { accountId?: unknown } | null;
  [key: string]: unknown;
};

/** A guarded Rovo entry point: called by Forge as `handler(payload, context)`. */
type GuardedHandler = (payload: ActionPayload, invocation?: InvocationContext) => Promise<Record<string, unknown>>;
export type GuardedRovoHandlers = Record<RovoActionName, GuardedHandler>;

/**
 * Who is calling a Rovo action (2.23.0). Before 2.23.0 the action layer read the caller only from
 * `payload.context.accountId`, which the UI resolvers fill but Rovo never does (Rovo's payload context
 * holds cloudId and the Jira issue/project, and the account id arrives in the function's second
 * argument). So every `decide-receipt` from the agent or an MCP tool was refused as `not_signed_in`,
 * even for an allowed reviewer. Now the account id comes only from `invocation.principal.accountId`;
 * any `accountId` inside the payload (LLM-shaped input territory, never trusted for authorization per
 * the Forge action docs) is dropped, and the product context (jira issue/project) is kept.
 */
export function principalAccountId(invocation: InvocationContext | undefined | null): string | undefined {
  const principal = invocation && typeof invocation === 'object' ? invocation.principal : undefined;
  const raw = principal && typeof principal === 'object' ? principal.accountId : undefined;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export function withInvocationIdentity(
  payload: ActionPayload | undefined | null,
  invocation: InvocationContext | undefined | null,
): ActionPayload {
  const base: ActionPayload = payload && typeof payload === 'object' ? payload : {};
  const productContext = base.context && typeof base.context === 'object' ? base.context : {};
  const { accountId: _ignored, ...rest } = productContext;
  const accountId = principalAccountId(invocation);
  return { ...base, context: { ...rest, ...(accountId ? { accountId } : {}) } };
}

/** Pure reading of a Jira GET issue / GET project status for visibility. */
export function interpretVisibility(httpStatus: number): VisibilityLookup {
  if (httpStatus === 200) {
    return { status: 'granted', httpStatus };
  }
  if (httpStatus === 403 || httpStatus === 404) {
    return { status: 'denied', httpStatus };
  }
  let detail: string;
  if (httpStatus === 401) {
    detail = 'Jira did not accept the app\'s user authorization (HTTP 401).';
  } else if (httpStatus === 429) {
    detail = 'Jira rate-limited the access check (HTTP 429).';
  } else if (httpStatus >= 500) {
    detail = `Jira had an error answering the access check (HTTP ${httpStatus}).`;
  } else {
    detail = `Jira answered the access check with HTTP ${httpStatus}.`;
  }
  return { status: 'unavailable', httpStatus, detail };
}

function retryable(lookup: VisibilityLookup): boolean {
  if (lookup.httpStatus === undefined) {
    return true;
  }
  return lookup.httpStatus === 429 || lookup.httpStatus >= 500;
}

/**
 * Which issue or project an action would read or write, resolved exactly like the action does.
 * Undefined means the action will refuse the input itself (missing or invalid key), so no Jira call is needed.
 */
export function rovoTarget(action: RovoActionName, payload: ActionPayload): RovoTarget | undefined {
  if (action === 'listProjectReceipts') {
    const projectKey = projectKeyFromPayload(payload);
    return projectKey && isProjectKey(projectKey) ? { kind: 'project', key: projectKey } : undefined;
  }
  if (action === 'verifyReceipts') {
    const hasIssueInput = typeof payload.issueKey === 'string' ? payload.issueKey.trim() !== '' : payload.issueKey != null;
    if (!hasIssueInput && typeof payload.projectKey === 'string' && payload.projectKey.trim()) {
      const key = payload.projectKey.trim().toUpperCase();
      return isProjectKey(key) ? { kind: 'project', key } : undefined;
    }
  }
  const issueKey = issueKeyFromPayload(payload);
  return issueKey && isIssueKey(issueKey) ? { kind: 'issue', key: issueKey } : undefined;
}

/** Structured refusal returned instead of running the action. Nothing was read, stored, or commented. */
export function accessRefusal(target: RovoTarget, lookup: VisibilityLookup): Record<string, unknown> {
  const noun = target.kind === 'issue' ? 'issue' : 'project';
  const keyField = target.kind === 'issue' ? { issueKey: target.key } : { projectKey: target.key };
  if (lookup.status === 'denied') {
    const refused = target.kind === 'issue' ? { code: 'issue_not_visible' } : { code: 'project_not_visible' };
    const message =
      `${target.key} is not a Jira ${noun} you can see, so no receipts were read, recorded, or decided. ` +
      `Check the key, or ask someone with access to that ${noun}.`;
    return { ok: false, ...refused, errors: [message], message, stored: false, ...keyField };
  }
  const canRetry = retryable(lookup);
  const message =
    `Could not confirm with Jira that you can see ${noun} ${target.key}, so nothing was read, recorded, or decided.` +
    (lookup.detail ? ` ${lookup.detail}` : '') +
    (canRetry ? ' Try again in a minute.' : '');
  return {
    ok: false,
    code: 'permission_unavailable',
    retryable: canRetry,
    ...(lookup.httpStatus !== undefined ? { httpStatus: lookup.httpStatus } : {}),
    errors: [message],
    message,
    stored: false,
    ...keyField,
  };
}

/**
 * Wrap the six Rovo action handlers so each takes the caller's identity from the Forge invocation
 * context (never from the payload) and checks the caller's Jira visibility of its target first.
 */
export function guardRovoActions(handlers: RovoHandlers, deps: RovoAccessDeps): GuardedRovoHandlers {
  const log = deps.log ?? logAppEvent;

  async function lookup(target: RovoTarget): Promise<VisibilityLookup> {
    try {
      return target.kind === 'issue' ? await deps.canViewIssue(target.key) : await deps.canViewProject(target.key);
    } catch (error) {
      if (deps.isPlatformError?.(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      return { status: 'unavailable', detail: `The Jira access check failed: ${message}` };
    }
  }

  const guarded = {} as GuardedRovoHandlers;
  for (const name of ROVO_ACTION_NAMES) {
    const handler = handlers[name];
    guarded[name] = async (rawPayload: ActionPayload, invocation?: InvocationContext) => {
      const payload = withInvocationIdentity(rawPayload, invocation);
      const target = rovoTarget(name, payload);
      if (!target) {
        return handler(payload);
      }
      const visibility = await lookup(target);
      if (visibility.status === 'granted') {
        return handler(payload);
      }
      const refusal = accessRefusal(target, visibility);
      log('warn', {
        event: 'rovo_access_refused',
        ...(target.kind === 'issue' ? { issueKey: target.key } : { projectKey: target.key }),
        error: String(refusal.code),
        extra: { action: name, httpStatus: visibility.httpStatus ?? null },
      });
      return refusal;
    };
  }
  return guarded;
}
