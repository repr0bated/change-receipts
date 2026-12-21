export type PanelRequest = {
  payload?: {
    issueKey?: unknown;
    projectKey?: unknown;
    receiptId?: unknown;
    note?: unknown;
    riskLevel?: unknown;
    result?: unknown;
    reviewStatus?: unknown;
    decidedBy?: unknown;
    query?: unknown;
    fromDate?: unknown;
    toDate?: unknown;
    remember?: unknown;
    surface?: unknown;
    format?: unknown;
    cursor?: unknown;
    approvalFromRisk?: unknown;
    allowedAccountIds?: unknown;
    requirePermission?: unknown;
    summary?: unknown;
    description?: unknown;
    confidence?: unknown;
    reasons?: unknown;
  };
  context?: {
    accountId?: string;
    extension?: {
      issue?: { key?: string };
      project?: { key?: string };
    };
  };
};

export function issueKeyFromRequest(request: PanelRequest): string | undefined {
  if (typeof request.payload?.issueKey === 'string' && request.payload.issueKey.trim()) {
    return request.payload.issueKey.trim();
  }
  const fromContext = request.context?.extension?.issue?.key;
  return typeof fromContext === 'string' && fromContext.trim() ? fromContext.trim() : undefined;
}

export function projectKeyFromRequest(request: PanelRequest): string | undefined {
  if (typeof request.payload?.projectKey === 'string' && request.payload.projectKey.trim()) {
    return request.payload.projectKey.trim();
  }
  const fromContext = request.context?.extension?.project?.key;
  return typeof fromContext === 'string' && fromContext.trim() ? fromContext.trim() : undefined;
}

export function filterPayloadFromRequest(request: PanelRequest) {
  return {
    riskLevel: request.payload?.riskLevel,
    result: request.payload?.result,
    reviewStatus: request.payload?.reviewStatus,
    decidedBy: request.payload?.decidedBy,
    query: request.payload?.query,
    fromDate: request.payload?.fromDate,
    toDate: request.payload?.toDate,
    format: request.payload?.format,
    cursor: request.payload?.cursor,
    // Reviewer "me" in a panel/project-page filter resolves to this caller (2.31.0; before, the UI
    // list and export resolvers dropped it and "me" was refused as not signed in). Taken only from
    // the Forge resolver context, never from the client payload.
    context: { accountId: request.context?.accountId },
  };
}

/**
 * Payload for the dry-run policy preview. Only the panel/page context and explicit preview fields
 * are passed through; the account id is not needed because nothing is decided or stored.
 */
export function previewPayloadFromRequest(request: PanelRequest) {
  const payload = request.payload ?? {};
  const issueKey = issueKeyFromRequest(request);
  return {
    projectKey: projectKeyFromRequest(request),
    issueKey,
    approvalFromRisk: payload.approvalFromRisk,
    allowedAccountIds: payload.allowedAccountIds,
    requirePermission: payload.requirePermission,
    summary: payload.summary,
    description: payload.description,
    riskLevel: payload.riskLevel,
    confidence: payload.confidence,
    reasons: payload.reasons,
  };
}

/**
 * Payload for the saved-filter resolvers. The account id comes only from the Forge resolver
 * context (never from the client payload), so one user cannot read or overwrite another's filters.
 */
export function savedFilterPayloadFromRequest(request: PanelRequest, surface: 'issue' | 'project') {
  return {
    ...filterPayloadFromRequest(request),
    format: undefined,
    cursor: undefined,
    surface,
    issueKey: surface === 'issue' ? issueKeyFromRequest(request) : undefined,
    projectKey: surface === 'project' ? projectKeyFromRequest(request) : undefined,
    remember: request.payload?.remember === true,
    context: { accountId: request.context?.accountId },
  };
}

export function surfaceFromRequest(request: PanelRequest & { payload?: { surface?: unknown } }): 'issue' | 'project' | undefined {
  const surface = request.payload?.surface;
  if (surface === 'issue' || surface === 'project') {
    return surface;
  }
  if (request.context?.extension?.issue?.key) {
    return 'issue';
  }
  if (request.context?.extension?.project?.key) {
    return 'project';
  }
  return undefined;
}

/**
 * Scope pinning for the shared UI resolver (2.16.0).
 *
 * The issue panel, project page, and Configure page share one resolver function, and a client can
 * call `invoke(...)` with any payload. Receipts live in app storage (not behind Jira's own
 * permission checks), so a payload `issueKey` or `projectKey` must not let someone viewing one
 * issue read, export, verify, or decide receipts for an issue or project they were not shown.
 * The Forge resolver context (`context.extension`) is set by the platform, so it is the only
 * source of the issue or project in view. A payload key may repeat it (any case) but never
 * replace it.
 */
export type ScopeRefusal = {
  ok: false;
  code: 'no_issue_context' | 'no_project_context' | 'context_mismatch';
  errors: string[];
  message: string;
  stored: false;
};

export type PinnedRequest = { ok: true; key: string; request: PanelRequest };
export type PinnedOptionalRequest = { ok: true; key: string | undefined; request: PanelRequest };

function contextKey(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function payloadKey(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function refusal(code: ScopeRefusal['code'], message: string): ScopeRefusal {
  return { ok: false, code, errors: [message], message, stored: false };
}

function sameKey(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

/** Project key part of an issue key (ENG-12 -> ENG), or undefined if it does not look like one. */
function projectOfIssue(issueKey: string): string | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/.exec(issueKey);
  return match ? match[1] : undefined;
}

/**
 * Issue-scoped resolvers (list, export, verify, approve/decline, reviewer access, issue filters):
 * the issue must come from the panel context. A payload key that names another issue is refused.
 */
export function pinIssueRequest(request: PanelRequest): PinnedRequest | ScopeRefusal {
  const inView = contextKey(request.context?.extension?.issue?.key);
  const asked = payloadKey(request.payload?.issueKey);
  if (!inView) {
    return refusal(
      'no_issue_context',
      'This action only works from the Change Receipts issue panel, for the issue in view.',
    );
  }
  if (asked && !sameKey(asked, inView)) {
    return refusal(
      'context_mismatch',
      `This panel can only use receipts for ${inView}, the issue in view. Open ${asked.slice(0, 40)} to see its receipts.`,
    );
  }
  const contextProject = contextKey(request.context?.extension?.project?.key);
  const askedProject = payloadKey(request.payload?.projectKey);
  if (askedProject && contextProject && !sameKey(askedProject, contextProject)) {
    return refusal(
      'context_mismatch',
      `This panel can only use the policy of ${contextProject}, the project of the issue in view.`,
    );
  }
  const issueProject = projectOfIssue(inView);
  if (askedProject && !contextProject && issueProject && !sameKey(askedProject, issueProject)) {
    return refusal(
      'context_mismatch',
      `This panel can only use the policy of ${issueProject}, the project of the issue in view.`,
    );
  }
  return {
    ok: true,
    key: inView,
    request: {
      ...request,
      payload: { ...request.payload, issueKey: inView, projectKey: contextProject ?? (askedProject ? issueProject : undefined) },
    },
  };
}

/**
 * Project-scoped resolvers (project list, export, verify, project filters): the project must come
 * from the page context (project page, or the issue panel's project). Another project is refused.
 */
export function pinProjectRequest(request: PanelRequest): PinnedRequest | ScopeRefusal {
  const inView = contextKey(request.context?.extension?.project?.key);
  const asked = payloadKey(request.payload?.projectKey);
  if (!inView) {
    return refusal('no_project_context', 'This action only works from the Change Receipts project page, for the project in view.');
  }
  if (asked && !sameKey(asked, inView)) {
    return refusal(
      'context_mismatch',
      `This page can only use receipts for project ${inView}, the project in view. Open ${asked.slice(0, 40)} to see its receipts.`,
    );
  }
  return { ok: true, key: inView, request: { ...request, payload: { ...request.payload, projectKey: inView } } };
}

/**
 * Policy resolvers (get, save, access, preview). On the project page or issue panel the project in
 * view wins and another project is refused. The Configure (admin) page has no project context; it
 * may name a project, because `savePolicy` is authorized server-side per project and the read-only
 * calls expose only policy settings. An issue key in the payload must match the issue in view, if any.
 */
export function pinPolicyRequest(request: PanelRequest): PinnedOptionalRequest | ScopeRefusal {
  const issueInView = contextKey(request.context?.extension?.issue?.key);
  const askedIssue = payloadKey(request.payload?.issueKey);
  if (issueInView && askedIssue && !sameKey(issueInView, askedIssue)) {
    return refusal('context_mismatch', `This panel can only use ${issueInView}, the issue in view.`);
  }
  const inView = contextKey(request.context?.extension?.project?.key);
  const asked = payloadKey(request.payload?.projectKey);
  if (inView && asked && !sameKey(asked, inView)) {
    return refusal('context_mismatch', `This page can only use the policy of ${inView}, the project in view.`);
  }
  const key = inView ?? asked;
  const payload = { ...request.payload, projectKey: key };
  if (issueInView) {
    payload.issueKey = issueInView;
  }
  return { ok: true, key, request: { ...request, payload } };
}

/** Saved filters: pin by surface (issue filters to the issue in view, project filters to the project). */
export function pinSurfaceRequest(
  request: PanelRequest,
  surface: 'issue' | 'project',
): PinnedRequest | ScopeRefusal {
  return surface === 'issue' ? pinIssueRequest(request) : pinProjectRequest(request);
}
