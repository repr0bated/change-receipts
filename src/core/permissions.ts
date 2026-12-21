import type { RiskPolicy } from '../generated/types';
import { DEFAULT_POLICY } from './policy';

/**
 * Result of asking Jira whether the caller holds a project permission.
 * `unavailable` means Jira did not give a usable answer (403, 404, 429, 5xx,
 * network error, or an unexpected body). Decisions fail closed in that case,
 * but the caller is told the check could not run instead of "you lack the permission".
 */
export type PermissionLookup = {
  status: 'granted' | 'denied' | 'unavailable';
  httpStatus?: number;
  detail?: string;
};

export type DecisionActor = {
  accountId?: string;
  /** Legacy boolean form (true = granted, false = denied). */
  hasProjectPermission?: boolean;
  /** Preferred: the structured lookup result. Wins over hasProjectPermission. */
  permissionLookup?: PermissionLookup;
};

export type DecisionCode =
  | 'allowed'
  | 'not_signed_in'
  | 'not_on_allow_list'
  | 'missing_permission'
  | 'permission_unavailable';

export type PermissionDecision = {
  allowed: boolean;
  code: DecisionCode;
  reason?: string;
  /** True when trying again later may succeed (the Jira lookup failed transiently). */
  retryable?: boolean;
};

function unavailableDetail(httpStatus: number): { detail: string; retryable: boolean } {
  if (httpStatus === 401 || httpStatus === 403) {
    return { detail: `Jira refused the permission lookup (HTTP ${httpStatus}).`, retryable: false };
  }
  if (httpStatus === 404) {
    return { detail: 'Jira could not find this project for your account (HTTP 404).', retryable: false };
  }
  if (httpStatus === 429) {
    return { detail: 'Jira rate-limited the permission lookup (HTTP 429).', retryable: true };
  }
  if (httpStatus >= 500) {
    return { detail: `Jira had an error answering the permission lookup (HTTP ${httpStatus}).`, retryable: true };
  }
  return { detail: `Jira answered the permission lookup with HTTP ${httpStatus}.`, retryable: false };
}

/** Pure interpretation of a GET /rest/api/3/mypermissions response. */
export function interpretMyPermissions(httpStatus: number, body: unknown, permission: string): PermissionLookup {
  if (httpStatus !== 200) {
    return { status: 'unavailable', httpStatus, detail: unavailableDetail(httpStatus).detail };
  }
  const entry =
    body && typeof body === 'object'
      ? (body as { permissions?: Record<string, { havePermission?: unknown } | undefined> }).permissions?.[permission]
      : undefined;
  if (!entry || typeof entry.havePermission !== 'boolean') {
    return {
      status: 'unavailable',
      httpStatus,
      detail: `Jira did not report ${permission} in the permission lookup.`,
    };
  }
  return { status: entry.havePermission ? 'granted' : 'denied', httpStatus };
}

/** Accept the legacy boolean or the structured lookup from a dependency. */
export function normalizeLookup(value: unknown): PermissionLookup | undefined {
  if (value === true) {
    return { status: 'granted' };
  }
  if (value === false) {
    return { status: 'denied' };
  }
  if (value && typeof value === 'object') {
    const status = (value as { status?: unknown }).status;
    if (status === 'granted' || status === 'denied' || status === 'unavailable') {
      const httpStatus = (value as { httpStatus?: unknown }).httpStatus;
      const detail = (value as { detail?: unknown }).detail;
      return {
        status,
        ...(typeof httpStatus === 'number' ? { httpStatus } : {}),
        ...(typeof detail === 'string' && detail ? { detail } : {}),
      };
    }
  }
  return undefined;
}

export function lookupFailed(error: unknown): PermissionLookup {
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'unavailable', detail: `The Jira permission lookup failed: ${message}` };
}

export function canDecide(
  actor: DecisionActor,
  policy: RiskPolicy = DEFAULT_POLICY,
): PermissionDecision {
  const accountId = actor.accountId?.trim();
  if (!accountId) {
    return {
      allowed: false,
      code: 'not_signed_in',
      reason: 'A signed-in Atlassian account is required to approve or decline a receipt.',
    };
  }
  const allowedIds = Array.isArray(policy.allowedAccountIds)
    ? policy.allowedAccountIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    : [];
  if (allowedIds.length > 0 && !allowedIds.includes(accountId)) {
    return {
      allowed: false,
      code: 'not_on_allow_list',
      reason: 'This account is not on the project allow-list for receipt decisions.',
    };
  }
  if (policy.requirePermission === 'ADMINISTER_PROJECTS') {
    const lookup =
      actor.permissionLookup ??
      (actor.hasProjectPermission === true ? { status: 'granted' as const } : { status: 'denied' as const });
    if (lookup.status === 'unavailable') {
      const retryable =
        lookup.httpStatus === undefined ? true : unavailableDetail(lookup.httpStatus).retryable;
      return {
        allowed: false,
        code: 'permission_unavailable',
        retryable,
        reason:
          'Could not confirm that you administer this Jira project, so the decision was not stored.' +
          (lookup.detail ? ` ${lookup.detail}` : '') +
          (retryable
            ? ' Try again in a minute.'
            : ' Ask a Jira project administrator to decide, or ask an admin to set the reviewer rule to an allow-list.'),
      };
    }
    if (lookup.status !== 'granted') {
      return {
        allowed: false,
        code: 'missing_permission',
        reason: 'Administering this Jira project is required to approve or decline a receipt.',
      };
    }
  }
  return { allowed: true, code: 'allowed' };
}

export type PolicyScope = 'default' | 'project';

export type PolicyEditor = {
  accountId?: string;
  /** Jira global ADMINISTER (Jira administrator) lookup. */
  globalLookup?: PermissionLookup;
  /** ADMINISTER_PROJECTS on the policy's project (project scope only). */
  projectLookup?: PermissionLookup;
};

/**
 * Who may change a stored risk policy. All UI modules share one resolver function, so a caller
 * on the issue panel could otherwise invoke savePolicy directly and loosen (or take over) the
 * approval gate. Default policy: Jira administrators only. Project policy: project administrators
 * or Jira administrators. Fails closed; a lookup Jira could not answer is reported as
 * `permission_unavailable`, not as a missing permission.
 */
export function canEditPolicy(editor: PolicyEditor, scope: PolicyScope): PermissionDecision {
  const accountId = editor.accountId?.trim();
  if (!accountId) {
    return {
      allowed: false,
      code: 'not_signed_in',
      reason: 'A signed-in Atlassian account is required to change the risk policy.',
    };
  }
  const relevant = scope === 'project' ? [editor.globalLookup, editor.projectLookup] : [editor.globalLookup];
  if (relevant.some((lookup) => lookup?.status === 'granted')) {
    return { allowed: true, code: 'allowed' };
  }
  const unavailable = relevant.map((lookup) => lookup ?? { status: 'unavailable' as const }).filter((lookup) => lookup.status === 'unavailable');
  if (unavailable.length > 0) {
    const retryable = unavailable.some((lookup) =>
      lookup.httpStatus === undefined ? true : unavailableDetail(lookup.httpStatus).retryable,
    );
    const details = unavailable.map((lookup) => lookup.detail).filter((detail): detail is string => Boolean(detail));
    const who = scope === 'project' ? 'you administer this Jira project or Jira' : 'you are a Jira administrator';
    return {
      allowed: false,
      code: 'permission_unavailable',
      retryable,
      reason:
        `Could not confirm that ${who}, so the policy was not saved.` +
        (details.length ? ` ${details.join(' ')}` : '') +
        (retryable ? ' Try again in a minute.' : ' Ask a Jira administrator to save it.'),
    };
  }
  return {
    allowed: false,
    code: 'missing_permission',
    reason:
      scope === 'project'
        ? 'Only a project administrator or a Jira administrator can change this project\'s risk policy.'
        : 'Only a Jira administrator can change the default risk policy.',
  };
}
