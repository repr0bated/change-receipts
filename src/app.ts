import type { Receipt, RiskPolicy } from './generated/types';
import { commentText } from './core/comment';
import { MAX_RECEIPTS_PER_ISSUE } from './core/constants';
import { receiptMessage, summarizeReceipt } from './core/display';
import {
  EXPORT_FORMATS,
  exportFilename,
  exportReceiptsCsv,
  exportReceiptsJson,
  offlineVerifyCommand,
  parseExportFormat,
  type ExportFormatParse,
} from './core/export';
import { findDuplicateReceipt } from './core/fingerprint';
import {
  filterReceipts,
  parseFilterInput,
  resolveSelfReviewer,
  sameFilter,
  type FilterParse,
  type ReceiptFilter,
} from './core/filter';
import { parseSurface, readSavedFilter, storageKeyForSavedFilters, type FilterSurface } from './core/saved-filters';
import { verifyChain } from './core/integrity';
import { busyMessage, withIssueLock, type LockOptions } from './core/issue-lock';
import {
  isIssueKey,
  isProjectKey,
  issueKeyFromPayload,
  issueKeyProblem,
  projectKeyFromIssueKey,
  projectKeyFromPayload,
} from './core/issue-key';
import {
  assessRateLimit,
  payloadTooLarge,
  rateLimitMessage,
  rateLimitStatus,
  storageKeyForRate,
  type RateLimitStatus,
} from './core/limits';
import {
  canDecide,
  canEditPolicy,
  lookupFailed,
  normalizeLookup,
  type PermissionLookup,
  type PolicyScope,
} from './core/permissions';
import { DEFAULT_POLICY, resolvePolicy, storageKeyForDefaultPolicy, storageKeyForProjectPolicy } from './core/policy';
import { matrixSummary, policyMatrix, previewProposal, reviewerSummary } from './core/preview';
import { reviewerPeople } from './core/reviewers';
import { scanProjectReceipts, type ProjectScanLimits } from './core/project-scan';
import { verifyProjectChains } from './core/project-verify';
import { appendReceipt, createReceipt, storageKeyForIssue } from './core/receipt';
import { applyReview, decisionConflict, newestFirst, replaceReceipt, reviewOf } from './core/review';
import { receiptStats } from './core/stats';
import { receiptTrend } from './core/trend';
import type { KeyValueStore } from './core/storage';
import { logAppEvent } from './core/telemetry';
import { fitTrail, rotationMessage, rotationOf, trailUsage, type Rotation } from './core/trail-budget';
import { decisionProblem, matchReceipt, noteProblem, normalizeReceiptId, pendingRefs, pendingSentence } from './core/decide-input';
import { parseDecision, policyFromInputs, proposalFromActionInputs, validateRiskPolicy } from './core/validate';

export type ActionPayload = {
  issueKey?: unknown;
  projectKey?: unknown;
  summary?: unknown;
  description?: unknown;
  riskLevel?: unknown;
  confidence?: unknown;
  reasons?: unknown;
  receiptId?: unknown;
  decision?: unknown;
  note?: unknown;
  format?: unknown;
  cursor?: unknown;
  result?: unknown;
  reviewStatus?: unknown;
  decidedBy?: unknown;
  query?: unknown;
  fromDate?: unknown;
  toDate?: unknown;
  /** Saved-filter surface for the panels: issue or project. */
  surface?: unknown;
  /** Panels only: remember this filter as the caller's last-used filter after a successful list. */
  remember?: unknown;
  approvalFromRisk?: unknown;
  allowedAccountIds?: unknown;
  requirePermission?: unknown;
  context?: {
    accountId?: unknown;
    jira?: {
      issueKey?: unknown;
      projectKey?: unknown;
    };
    extension?: {
      issue?: { key?: unknown };
      project?: { key?: unknown };
    };
  };
};

/** Structured "which issue?" error shared by every issue-scoped action. */
function issueKeyError(payload: ActionPayload, action: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const problem = issueKeyProblem(payload, action);
  return {
    ok: false,
    code: problem.code,
    errors: [problem.message],
    message: problem.message,
    ...(problem.received !== undefined ? { received: problem.received } : {}),
    ...extra,
  };
}

export type CommentResult = { ok: true } | { ok: false; error: string };

export type AppDeps = {
  store: KeyValueStore;
  postComment: (issueKey: string, text: string) => Promise<CommentResult>;
  /** Returns a structured lookup (preferred) or a legacy boolean. */
  hasProjectPermission?: (projectKey: string, permission: string) => Promise<boolean | PermissionLookup>;
  /** Jira global permission lookup (for example ADMINISTER), structured or legacy boolean. */
  hasGlobalPermission?: (permission: string) => Promise<boolean | PermissionLookup>;
  now?: () => number;
  log?: typeof logAppEvent;
  /** Overrides for project scan caps (tests only). */
  scanLimits?: Partial<ProjectScanLimits>;
  /** Overrides for the per-issue write lock (tests only: sleep, lease, backoff). */
  lock?: Partial<LockOptions>;
  /** Override the per-issue trail byte budget (tests only). */
  maxTrailBytes?: number;
  /**
   * Errors the Forge platform must see (for example `NeedsAuthenticationError`, the user-consent
   * prompt). Storage-failure handling rethrows these instead of turning them into storage_unavailable.
   */
  isPlatformError?: (error: unknown) => boolean;
};

function busyResponse(issueKey: string, waitedMs: number): Record<string, unknown> {
  const message = busyMessage(issueKey);
  return {
    ok: false,
    busy: true,
    code: 'issue_busy',
    retryable: true,
    errors: [message],
    message,
    persistError: message,
    waitedMs,
    storageWritten: false,
    commentWritten: false,
    deduplicated: false,
  };
}

/**
 * Forge KVS could not be read or written (2.28.0). Nothing was stored, no Jira comment was posted,
 * and no rate slot was used, so there is no orphan "pending" comment that nobody can decide.
 */
export function storageUnavailableResponse(
  issueKey: string,
  phase: 'read' | 'write',
  detail: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const message =
    `Change Receipts could not ${phase === 'read' ? 'read' : 'save'} the receipt trail for ${issueKey} (${detail}). ` +
    'Nothing was stored, no comment was posted, and nothing is waiting for review. Try again in a moment.';
  return {
    ok: false,
    code: 'storage_unavailable',
    retryable: true,
    storagePhase: phase,
    errors: [message],
    message,
    persistError: message,
    issueKey,
    storageWritten: false,
    commentWritten: false,
    deduplicated: false,
    ...extra,
  };
}

/**
 * Forge KVS could not be read on a read-only path (2.30.0): list-receipts, verify-receipts (issue or
 * project), export-receipts, list-project-receipts, the project export, and the panel's decision-access
 * check. Before 2.30.0 these threw a bare error with no code. These paths never write, so nothing
 * was changed; the receipts are not reported as missing.
 */
export function storageReadUnavailableResponse(
  scope: 'issue' | 'project',
  key: string,
  detail: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const what = scope === 'issue' ? `the receipt trail for ${key}` : `the receipt trails for project ${key}`;
  const message =
    `Change Receipts could not read ${what} (${detail}). ` +
    'This was a read-only request: nothing was changed, stored, or commented, and it does not mean the receipts are gone. Try again in a moment.';
  return {
    ok: false,
    code: 'storage_unavailable',
    retryable: true,
    storagePhase: 'read',
    readOnly: true,
    errors: [message],
    message,
    ...(scope === 'issue' ? { issueKey: key } : { projectKey: key }),
    storageWritten: false,
    commentWritten: false,
    ...extra,
  };
}

/**
 * Forge KVS could not read or write this app's settings (2.34.0): the risk policy (`getPolicy`,
 * `previewPolicy` of the saved policy, `savePolicy`) or a user's saved filters (`getSavedFilters`,
 * `saveFilters`, `clearSavedFilters`). Before 2.34.0 these threw a bare error, so the Configure page
 * and project page showed Forge's generic invoke failure, and the panels said "Filters cleared" even
 * when the saved filter was still stored. No receipt, comment, or issue is ever touched here.
 */
export function settingsStorageUnavailableResponse(
  target: 'policy' | 'filters',
  phase: 'read' | 'write',
  projectKey: string | null,
  detail: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const what =
    target === 'policy'
      ? projectKey
        ? `the risk policy for project ${projectKey}`
        : 'the default risk policy'
      : `your saved filters for project ${projectKey ?? 'this view'}`;
  const verb = phase === 'read' ? 'read' : 'save';
  const outcome =
    target === 'policy'
      ? phase === 'read'
        ? 'This was a read-only request: nothing was changed. Save policy stays off until the stored policy loads, so the built-in defaults cannot overwrite it.'
        : 'The policy was not changed: the previously stored policy still applies to new receipts.'
      : phase === 'read'
        ? 'Nothing was changed: your saved filters, the receipts, and the issue were not touched.'
        : 'Your saved filters were not changed. Receipts and the issue were not touched.';
  const message = `Change Receipts could not ${verb} ${what} (${detail}). ${outcome} Try again in a moment.`;
  return {
    ok: false,
    code: 'storage_unavailable',
    retryable: true,
    storagePhase: phase,
    settings: target,
    readOnly: phase === 'read',
    errors: [message],
    message,
    projectKey,
    stored: false,
    storageWritten: false,
    commentWritten: false,
    ...extra,
  };
}

/** Allow-listed reviewers as account ids for UI Kit `User` display (display only; never used to decide). */
function reviewerFields(policy: RiskPolicy | undefined): { reviewerAccountIds: string[]; reviewerAccountIdsMore: number } {
  const people = reviewerPeople(policy);
  return { reviewerAccountIds: people.accountIds, reviewerAccountIdsMore: people.more };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parse the filter inputs. By default a reviewer filter of "me" becomes the caller's account id
 * (from the Forge context only). Saved filters keep the literal "me" so they follow the user.
 */
function filterFromPayload(payload: ActionPayload, options: { resolveSelf?: boolean } = {}): FilterParse {
  if (options.resolveSelf === false) {
    return parseFilterInput(payload);
  }
  const resolved = resolveSelfReviewer(payload, accountIdFrom(payload));
  if (!resolved.ok) {
    const parsed = parseFilterInput({ ...payload, decidedBy: undefined });
    return { ok: false, filter: parsed.filter, errors: [resolved.error, ...parsed.errors] };
  }
  return parseFilterInput(resolved.input);
}

function filterErrorResponse(parsed: FilterParse, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: false,
    errors: parsed.errors,
    filterErrors: parsed.errors,
    message: `The filter was not applied: ${parsed.errors.join(' ')}`,
    ...extra,
  };
}

function accountIdFrom(payload: ActionPayload): string | undefined {
  const fromContext = payload.context?.accountId;
  return typeof fromContext === 'string' && fromContext.trim() ? fromContext.trim() : undefined;
}

export function createActions(deps: AppDeps) {
  const log = deps.log ?? logAppEvent;
  const now = deps.now ?? (() => Date.now());
  /** One clock for receipt timestamps, review times, rate limits, and the trend window. */
  const nowIso = () => new Date(now()).toISOString();

  /** Consent and other platform errors must reach Forge (it shows the prompt); never swallow them. */
  function rethrowPlatform(error: unknown): void {
    if (deps.isPlatformError?.(error)) {
      throw error;
    }
  }

  /** A read-only path could not read KVS: log it and answer storage_unavailable (2.30.0). Never writes. */
  function readFailed(
    scope: 'issue' | 'project',
    key: string,
    action: string,
    error: unknown,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    rethrowPlatform(error);
    const detail = errorText(error);
    log('error', {
      event: 'storage_read_failed',
      ...(scope === 'issue' ? { issueKey: key } : { projectKey: key }),
      error: detail,
      extra: { action },
    });
    return storageReadUnavailableResponse(scope, key, detail, extra);
  }

  /** A settings read or write (policy, saved filters) failed: log it and answer storage_unavailable (2.34.0). */
  function settingsFailed(
    target: 'policy' | 'filters',
    phase: 'read' | 'write',
    projectKey: string | null,
    action: string,
    error: unknown,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    rethrowPlatform(error);
    const detail = errorText(error);
    log('error', {
      event: phase === 'read' ? 'settings_read_failed' : 'settings_write_failed',
      projectKey: projectKey ?? 'default',
      error: detail,
      extra: { action, settings: target },
    });
    return settingsStorageUnavailableResponse(target, phase, projectKey, detail, extra);
  }

  async function loadReceipts(issueKey: string): Promise<Receipt[]> {
    const stored = await deps.store.get(storageKeyForIssue(issueKey));
    return Array.isArray(stored) ? (stored as Receipt[]) : [];
  }

  async function writeReceipts(issueKey: string, receipts: Receipt[]): Promise<void> {
    await deps.store.set(storageKeyForIssue(issueKey), receipts);
  }

  async function loadPolicy(projectKey: string | undefined): Promise<RiskPolicy> {
    let projectPolicy: RiskPolicy | undefined;
    let defaultPolicy: RiskPolicy | undefined;
    if (projectKey) {
      const stored = await deps.store.get(storageKeyForProjectPolicy(projectKey));
      const checked = stored ? validateRiskPolicy(stored) : undefined;
      if (checked?.ok) {
        projectPolicy = checked.value;
      }
    }
    const storedDefault = await deps.store.get(storageKeyForDefaultPolicy());
    const checkedDefault = storedDefault ? validateRiskPolicy(storedDefault) : undefined;
    if (checkedDefault?.ok) {
      defaultPolicy = checkedDefault.value;
    }
    return resolvePolicy(projectPolicy, defaultPolicy);
  }

  /** Read-only record budget for an issue. Never consumes a slot; null if the store cannot be read. */
  async function readRateLimit(issueKey: string): Promise<RateLimitStatus | null> {
    try {
      const stored = (await deps.store.get(storageKeyForRate(issueKey))) as { timestamps?: number[] } | undefined;
      return rateLimitStatus({ timestamps: Array.isArray(stored?.timestamps) ? stored.timestamps : [] }, now());
    } catch (error) {
      rethrowPlatform(error);
      log('warn', { event: 'rate_status_failed', issueKey, error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /** Run a read-modify-write on an issue's receipt trail under the per-issue lock. */
  function lockedIssue<T>(issueKey: string, fn: () => Promise<T>) {
    return withIssueLock(deps.store, issueKey, fn, {
      now,
      ...deps.lock,
      onDegraded: (error) => log('warn', { event: 'issue_lock_degraded', issueKey, error }),
    });
  }

  /** Append under the caller's lock. Never posts comments. */
  async function storeReceipt(
    issueKey: string,
    receipt: Receipt,
    loaded?: Receipt[],
  ): Promise<{ receipts: Receipt[]; storageWritten: boolean; persistError?: string; rotation: Rotation }> {
    const existing = loaded ?? (await loadReceipts(issueKey));
    const appended = appendReceipt(existing, receipt, MAX_RECEIPTS_PER_ISSUE);
    const fit = fitTrail(appended, { maxBytes: deps.maxTrailBytes });
    const next = fit.receipts;
    // Count cap and byte budget both trim the oldest receipts; report everything that left storage.
    const keptIds = new Set(next.map((item) => item.receiptId));
    const rotation = rotationOf(existing.filter((item) => !keptIds.has(item.receiptId)));
    if (fit.overBudget) {
      log('warn', { event: 'trail_over_budget', issueKey, receiptId: receipt.receiptId, extra: { bytes: fit.bytes, maxBytes: fit.maxBytes } });
    }
    try {
      await writeReceipts(issueKey, next);
      if (rotation.rotatedOut > 0) {
        log('info', {
          event: 'receipts_rotated',
          issueKey,
          receiptId: receipt.receiptId,
          extra: { rotatedOut: rotation.rotatedOut, rotatedPending: rotation.rotatedPending, bytes: fit.bytes },
        });
      }
      return { receipts: next, storageWritten: true, rotation };
    } catch (error) {
      const persistError = error instanceof Error ? error.message : String(error);
      log('error', { event: 'storage_write_failed', issueKey, receiptId: receipt.receiptId, error: persistError });
      return { receipts: existing, storageWritten: false, persistError, rotation: rotationOf([]) };
    }
  }

  /** Post the receipt comment after the lock is released (Jira calls can be slow). */
  async function commentReceipt(issueKey: string, receipt: Receipt): Promise<{ commentWritten: boolean; error?: string }> {
    try {
      const commented = await deps.postComment(issueKey, commentText(receipt));
      if (commented.ok) {
        return { commentWritten: true };
      }
      log('warn', { event: 'comment_failed', issueKey, receiptId: receipt.receiptId, error: commented.error });
      return { commentWritten: false, error: commented.error };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log('warn', { event: 'comment_failed', issueKey, receiptId: receipt.receiptId, error: detail });
      return { commentWritten: false, error: detail };
    }
  }

  async function recordChange(payload: ActionPayload): Promise<Record<string, unknown>> {
    const oversized = payloadTooLarge(payload as Record<string, unknown>);
    if (oversized) {
      log('warn', { event: 'payload_too_large', error: oversized });
      return { ok: false, errors: [oversized], receipts: [], persistError: oversized };
    }

    const issueKey = issueKeyFromPayload(payload);
    const projectKey = issueKey && isIssueKey(issueKey) ? projectKeyFromIssueKey(issueKey) : undefined;
    let policy: RiskPolicy;
    try {
      policy = await loadPolicy(projectKey);
    } catch (error) {
      rethrowPlatform(error);
      // Without the policy the approval threshold is unknown; refuse rather than guess.
      const detail = errorText(error);
      log('error', { event: 'storage_read_failed', issueKey, error: detail });
      return storageUnavailableResponse(issueKey ?? 'this issue', 'read', detail);
    }
    const proposal = proposalFromActionInputs({ ...payload, issueKey: issueKey ?? payload.issueKey });
    const receipt = createReceipt(proposal, { policy, now: nowIso });

    let commentWritten = false;
    let storageWritten = false;
    let persistError: string | undefined;
    let deduplicated = false;
    let keyProblem: ReturnType<typeof issueKeyProblem> | undefined;

    const candidateKey = typeof proposal.issueKey === 'string' ? proposal.issueKey : undefined;
    if (candidateKey && isIssueKey(candidateKey)) {
      const rateKey = storageKeyForRate(candidateKey);
      type Locked =
        | { kind: 'response'; response: Record<string, unknown> }
        | {
            kind: 'stored';
            receipts: Receipt[];
            storageWritten: boolean;
            persistError?: string;
            rotation: Rotation;
            rateAfterWrite: RateLimitStatus;
          };
      const outcome = await lockedIssue(candidateKey, async (): Promise<Locked> => {
        let existing: Receipt[];
        let rateWindow: { timestamps: number[] };
        try {
          const storedRate = (await deps.store.get(rateKey)) as { timestamps?: number[] } | undefined;
          rateWindow = { timestamps: Array.isArray(storedRate?.timestamps) ? storedRate.timestamps : [] };
          existing = await loadReceipts(candidateKey);
        } catch (error) {
          rethrowPlatform(error);
          const detail = errorText(error);
          log('error', { event: 'storage_read_failed', issueKey: candidateKey, receiptId: receipt.receiptId, error: detail });
          return { kind: 'response', response: storageUnavailableResponse(candidateKey, 'read', detail) };
        }
        const at = now();

        // An identical proposal writes nothing, so it is answered before the rate limit (2.28.0):
        // a retry at the limit gets the existing receipt instead of "rate limited".
        const duplicate = findDuplicateReceipt(existing, receipt);
        if (duplicate) {
          const message = receiptMessage(duplicate, {
            deduplicated: true,
            commentWritten: true,
            storageWritten: true,
          });
          return {
            kind: 'response',
            response: {
              ok: duplicate.result === 'accepted',
              receipt: duplicate,
              summary: summarizeReceipt(duplicate),
              fixHints: summarizeReceipt(duplicate).fixHints,
              message,
              commentWritten: true,
              storageWritten: true,
              deduplicated: true,
              persistError: null,
              rateLimit: rateLimitStatus(rateWindow, at),
            },
          };
        }

        const decision = assessRateLimit(rateWindow, at);
        if (!decision.allowed) {
          const status = rateLimitStatus(rateWindow, at);
          const error = rateLimitMessage(candidateKey, status);
          log('warn', { event: 'rate_limited', issueKey: candidateKey, error });
          return {
            kind: 'response',
            response: {
              ok: false,
              rateLimited: true,
              errors: [error],
              message: error,
              persistError: error,
              retryAfterMs: status.retryAfterSeconds * 1000,
              retryAfterSeconds: status.retryAfterSeconds,
              retryAt: status.retryAt,
              rateLimit: status,
              commentWritten: false,
              storageWritten: false,
              deduplicated: false,
            },
          };
        }

        const stored = await storeReceipt(candidateKey, receipt, existing);
        if (!stored.storageWritten) {
          // No receipt in storage means no comment and no rate slot used (2.28.0).
          return {
            kind: 'response',
            response: storageUnavailableResponse(candidateKey, 'write', stored.persistError ?? 'unknown error', {
              receipt,
              summary: summarizeReceipt(receipt),
              rateLimit: rateLimitStatus(rateWindow, at),
            }),
          };
        }
        try {
          await deps.store.set(rateKey, decision.window);
        } catch (error) {
          // The receipt is stored; a missed rate stamp only loosens the limit once.
          log('warn', { event: 'rate_write_failed', issueKey: candidateKey, receiptId: receipt.receiptId, error: errorText(error) });
        }
        const rateAfterWrite = rateLimitStatus(decision.window, at);
        return { kind: 'stored', ...stored, rateAfterWrite };
      });

      if (!outcome.ok) {
        log('warn', { event: 'issue_busy', issueKey: candidateKey, receiptId: receipt.receiptId, extra: { waitedMs: outcome.waitedMs } });
        return busyResponse(candidateKey, outcome.waitedMs);
      }
      if (outcome.value.kind === 'response') {
        return outcome.value.response;
      }

      const persisted = outcome.value;
      storageWritten = persisted.storageWritten;
      persistError = persisted.persistError;
      const latest = persisted.receipts[persisted.receipts.length - 1] ?? receipt;
      const commented = await commentReceipt(candidateKey, latest);
      commentWritten = commented.commentWritten;
      if (commented.error) {
        persistError = [persistError, commented.error].filter(Boolean).join('; ');
      }
      if (storageWritten) {
        const stored = latest;
        log('info', { event: 'receipt_recorded', issueKey: candidateKey, receiptId: stored.receiptId });
        const rotated = rotationMessage(candidateKey, persisted.rotation);
        const base = receiptMessage(stored, {
          commentWritten,
          storageWritten,
          persistError: persistError ?? null,
        });
        return {
          ok: stored.result === 'accepted' && !persistError,
          receipt: stored,
          summary: summarizeReceipt(stored),
          fixHints: summarizeReceipt(stored).fixHints,
          message: rotated ? `${base}\n${rotated}` : base,
          commentWritten,
          storageWritten,
          deduplicated,
          persistError: persistError ?? null,
          rateLimit: persisted.rateAfterWrite,
          rotatedOut: persisted.rotation.rotatedOut,
          rotatedPending: persisted.rotation.rotatedPending,
          rotationMessage: rotated ?? null,
          storage: trailUsage(persisted.receipts, deps.maxTrailBytes),
        };
      }
    } else {
      keyProblem = issueKeyProblem(payload, 'the receipt was not stored or commented on an issue');
      persistError = keyProblem.message;
    }

    const message = receiptMessage(receipt, {
      commentWritten,
      storageWritten,
      persistError: persistError ?? null,
    });

    return {
      ok: receipt.result === 'accepted' && !persistError,
      receipt,
      summary: summarizeReceipt(receipt),
      fixHints: summarizeReceipt(receipt).fixHints,
      message,
      commentWritten,
      storageWritten,
      deduplicated,
      persistError: persistError ?? null,
      ...(keyProblem ? { code: keyProblem.code, ...(keyProblem.received !== undefined ? { received: keyProblem.received } : {}) } : {}),
    };
  }

  async function listReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const issueKey = issueKeyFromPayload(payload);
    if (!issueKey || !isIssueKey(issueKey)) {
      return issueKeyError(payload, 'no receipts were listed', { receipts: [], summaries: [], count: 0, pendingCount: 0 });
    }
    const parsed = filterFromPayload(payload);
    if (!parsed.ok) {
      return filterErrorResponse(parsed, { issueKey, receipts: [], summaries: [], count: 0, pendingCount: 0 });
    }
    const filter = parsed.filter;
    let trail: Receipt[];
    try {
      trail = await loadReceipts(issueKey);
    } catch (error) {
      return readFailed('issue', issueKey, 'list-receipts', error, { receipts: [], summaries: [], count: 0, pendingCount: 0 });
    }
    const receipts = filterReceipts(newestFirst(trail), filter);
    const summaries = receipts.map(summarizeReceipt);
    const rateLimit = await readRateLimit(issueKey);
    return {
      ok: true,
      issueKey,
      storage: { ...trailUsage(trail, deps.maxTrailBytes), stored: trail.length, maxReceipts: MAX_RECEIPTS_PER_ISSUE },
      rateLimit,
      rateLimitMessage: rateLimit ? rateLimitMessage(issueKey, rateLimit) : null,
      receipts,
      summaries,
      count: receipts.length,
      pendingCount: summaries.filter((item) => item.reviewStatus === 'pending').length,
      stats: receiptStats(receipts),
      filter,
    };
  }

  async function decideReceipt(options: {
    issueKey: string;
    receiptId: string;
    status: 'approved' | 'declined';
    decidedBy?: string;
    note?: string;
    hasProjectPermission?: boolean;
    permissionLookup?: PermissionLookup;
  }): Promise<Record<string, unknown>> {
    const { issueKey, receiptId, status, decidedBy, note } = options;
    if (!isIssueKey(issueKey)) {
      return { ok: false, errors: ['A valid Jira issue key is required, for example PROJ-123.'] };
    }
    const projectKey = projectKeyFromIssueKey(issueKey);
    let policy: RiskPolicy;
    try {
      policy = await loadPolicy(projectKey);
    } catch (error) {
      rethrowPlatform(error);
      const detail = errorText(error);
      log('error', { event: 'storage_read_failed', issueKey, receiptId, error: detail });
      return storageUnavailableResponse(issueKey, 'read', detail, { receiptId });
    }
    const permission = canDecide(
      {
        accountId: decidedBy,
        hasProjectPermission: options.hasProjectPermission,
        permissionLookup: options.permissionLookup,
      },
      policy,
    );
    if (!permission.allowed) {
      const reason = permission.reason ?? 'You are not allowed to decide this receipt.';
      log('warn', { event: 'decision_denied', issueKey, receiptId, error: reason, extra: { code: permission.code } });
      return {
        ok: false,
        errors: [reason],
        code: permission.code,
        retryable: permission.retryable === true,
        storageWritten: false,
        commentWritten: false,
      };
    }

    type Decided = { ok: true; updated: Receipt; rotation: Rotation } | { ok: false; response: Record<string, unknown> };
    const outcome = await lockedIssue(issueKey, async (): Promise<Decided> => {
      let existing: Receipt[];
      try {
        existing = await loadReceipts(issueKey);
      } catch (error) {
        rethrowPlatform(error);
        const detail = errorText(error);
        log('error', { event: 'storage_read_failed', issueKey, receiptId, error: detail });
        return { ok: false, response: storageUnavailableResponse(issueKey, 'read', detail, { receiptId }) };
      }
      const current = existing.find((receipt) => receipt.receiptId === receiptId);
      if (!current) {
        const refs = pendingRefs(existing);
        const message = `No receipt ${receiptId} was found on ${issueKey}. Nothing was stored. ${pendingSentence(issueKey, refs)}`;
        return {
          ok: false,
          response: { ok: false, code: 'receipt_not_found', errors: [message], message, ...refs, storageWritten: false, commentWritten: false },
        };
      }
      const conflict = decisionConflict(current, status, issueKey);
      if (conflict) {
        log('info', { event: 'decision_conflict', issueKey, receiptId, extra: { code: conflict.code, currentStatus: conflict.currentStatus } });
        return {
          ok: false,
          response: {
            // Repeating the stored decision is idempotent success; anything else is refused.
            ok: conflict.code === 'already_decided',
            code: conflict.code,
            ...(conflict.code === 'already_decided' ? { alreadyDecided: true } : { errors: [conflict.message] }),
            message: conflict.message,
            issueKey,
            receiptId: conflict.receiptId,
            currentStatus: conflict.currentStatus,
            ...(conflict.decidedBy ? { decidedBy: conflict.decidedBy } : {}),
            ...(conflict.decidedAt ? { decidedAt: conflict.decidedAt } : {}),
            receipt: current,
            summary: summarizeReceipt(current),
            storageWritten: false,
            commentWritten: false,
          },
        };
      }
      let updated: Receipt;
      try {
        updated = applyReview(current, status, { decidedBy, note, now: nowIso });
      } catch (error) {
        return { ok: false, response: { ok: false, errors: [errorText(error)], storageWritten: false, commentWritten: false } };
      }
      try {
        // A review note grows the trail; keep it within the byte budget without dropping the decided receipt.
        const fit = fitTrail(replaceReceipt(existing, updated), { maxBytes: deps.maxTrailBytes, protectId: receiptId });
        if (fit.overBudget) {
          log('warn', { event: 'trail_over_budget', issueKey, receiptId, extra: { bytes: fit.bytes, maxBytes: fit.maxBytes } });
        }
        await writeReceipts(issueKey, fit.receipts);
        const rotation = rotationOf(fit.dropped);
        if (rotation.rotatedOut > 0) {
          log('info', { event: 'receipts_rotated', issueKey, receiptId, extra: { rotatedOut: rotation.rotatedOut, rotatedPending: rotation.rotatedPending } });
        }
        return { ok: true, updated, rotation };
      } catch (error) {
        // The decision was not saved, so no comment is posted and the receipt stays pending.
        const detail = errorText(error);
        log('error', { event: 'storage_write_failed', issueKey, receiptId, error: detail });
        return {
          ok: false,
          response: storageUnavailableResponse(issueKey, 'write', detail, {
            receiptId,
            currentStatus: reviewOf(current)?.status ?? null,
          }),
        };
      }
    });
    if (!outcome.ok) {
      log('warn', { event: 'issue_busy', issueKey, receiptId, extra: { waitedMs: outcome.waitedMs } });
      return busyResponse(issueKey, outcome.waitedMs);
    }
    if (!outcome.value.ok) {
      return outcome.value.response;
    }

    const updated = outcome.value.updated;
    let commentWritten = false;
    let persistError: string | undefined;
    try {
      const commented = await deps.postComment(issueKey, commentText(updated));
      commentWritten = commented.ok;
      if (!commented.ok) {
        persistError = commented.error;
      }
    } catch (error) {
      persistError = error instanceof Error ? error.message : String(error);
    }
    log('info', { event: 'receipt_decided', issueKey, receiptId, extra: { status } });
    const rotation = outcome.value.rotation;
    const rotated = rotationMessage(issueKey, rotation);
    const base = receiptMessage(updated, { commentWritten, storageWritten: true, persistError: persistError ?? null });
    return {
      ok: true,
      receipt: updated,
      summary: summarizeReceipt(updated),
      message: rotated ? `${base}\n${rotated}` : base,
      commentWritten,
      persistError: persistError ?? null,
      rotatedOut: rotation.rotatedOut,
      rotatedPending: rotation.rotatedPending,
      rotationMessage: rotated ?? null,
    };
  }

  async function decideFromPayload(payload: ActionPayload): Promise<Record<string, unknown>> {
    const nothing = { storageWritten: false, commentWritten: false };
    const issueKey = issueKeyFromPayload(payload);
    if (!issueKey || !isIssueKey(issueKey)) {
      return issueKeyError(payload, 'no decision was stored', nothing);
    }
    const status = parseDecision(payload.decision);
    const problems = [
      ...(status ? [] : [decisionProblem(payload.decision)]),
      ...[noteProblem(payload.note)].filter((problem) => problem !== undefined),
    ];
    const rawId = typeof payload.receiptId === 'string' ? payload.receiptId.trim() : '';
    // Read-only lookup so a missing, short, or wrong-case id can be resolved or answered with the pending list.
    let trail: Receipt[];
    let policy: RiskPolicy;
    try {
      trail = await loadReceipts(issueKey);
      policy = await loadPolicy(projectKeyFromIssueKey(issueKey));
    } catch (error) {
      rethrowPlatform(error);
      const detail = errorText(error);
      log('error', { event: 'storage_read_failed', issueKey, error: detail });
      return storageUnavailableResponse(issueKey, 'read', detail);
    }
    const refs = pendingRefs(trail);
    let receiptId = rawId;
    if (!normalizeReceiptId(rawId)) {
      problems.push({ code: 'missing_receipt_id', message: `No receipt id was sent. ${pendingSentence(issueKey, refs)}` });
    } else {
      const match = matchReceipt(trail, rawId);
      if (match.kind === 'found') {
        receiptId = match.receipt.receiptId;
      } else if (match.kind === 'ambiguous') {
        problems.push({
          code: 'ambiguous_receipt_id',
          message: `Receipt id "${rawId}" matches ${match.candidates.length} receipts on ${issueKey} (${match.candidates.join(', ')}). Send the full receipt id.`,
        });
      }
      // Not found falls through to decideReceipt, which answers receipt_not_found with the pending list.
    }
    if (problems.length > 0 || !status) {
      const errors = problems.map((problem) => problem.message);
      return {
        ok: false,
        code: problems[0]?.code ?? 'invalid_decision',
        codes: problems.map((problem) => problem.code),
        errors,
        message: `Nothing was stored. ${errors.join(' ')}`,
        issueKey,
        ...refs,
        ...nothing,
      };
    }
    const decidedBy = accountIdFrom(payload);
    const projectKey = projectKeyFromIssueKey(issueKey);
    const permissionLookup = decidedBy ? await lookupProjectPermission(policy, projectKey, issueKey) : undefined;
    const note = typeof payload.note === 'string' ? payload.note : undefined;
    return decideReceipt({ issueKey, receiptId, status, decidedBy, note, permissionLookup });
  }

  /**
   * Ask Jira (through deps) whether the caller administers the project, only when the
   * policy needs it. Never throws: failures become `unavailable` so decisions fail closed
   * with an honest message instead of "you lack the permission".
   */
  async function lookupProjectPermission(
    policy: RiskPolicy,
    projectKey: string | undefined,
    issueKey?: string,
  ): Promise<PermissionLookup | undefined> {
    if (policy.requirePermission !== 'ADMINISTER_PROJECTS') {
      return undefined;
    }
    if (!projectKey) {
      return { status: 'unavailable', detail: 'No project key was available for the permission lookup.' };
    }
    if (!deps.hasProjectPermission) {
      return { status: 'unavailable', detail: 'No Jira permission lookup is configured.' };
    }
    let lookup: PermissionLookup;
    try {
      lookup =
        normalizeLookup(await deps.hasProjectPermission(projectKey, 'ADMINISTER_PROJECTS')) ?? {
          status: 'unavailable',
          detail: 'The Jira permission lookup returned no usable answer.',
        };
    } catch (error) {
      rethrowPlatform(error);
      lookup = lookupFailed(error);
    }
    if (lookup.status === 'unavailable') {
      log('warn', {
        event: 'permission_check_failed',
        issueKey,
        projectKey,
        error: lookup.detail ?? 'unavailable',
        extra: lookup.httpStatus !== undefined ? { httpStatus: lookup.httpStatus } : undefined,
      });
    }
    return lookup;
  }

  /**
   * Read-only: can the caller approve or decline receipts on this issue or project right now?
   * Used by the issue panel to explain (before a click) why Approve/Decline are unavailable.
   * Never writes KVS, posts comments, or touches the rate limit.
   */
  async function decisionAccess(payload: ActionPayload): Promise<Record<string, unknown>> {
    const issueKey = issueKeyFromPayload(payload);
    const projectKey =
      issueKey && isIssueKey(issueKey) ? projectKeyFromIssueKey(issueKey) : projectKeyFromPayload(payload);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { ok: false, errors: ['A valid issue key or project key is required to check decision access.'] };
    }
    const accountId = accountIdFrom(payload);
    let policy: RiskPolicy;
    try {
      policy = await loadPolicy(projectKey);
    } catch (error) {
      const onIssue = Boolean(issueKey && isIssueKey(issueKey));
      return readFailed(onIssue ? 'issue' : 'project', onIssue ? issueKey! : projectKey, 'decision-access', error, { canDecide: false });
    }
    const permissionLookup = accountId ? await lookupProjectPermission(policy, projectKey, issueKey) : undefined;
    const decision = canDecide({ accountId, permissionLookup }, policy);
    const allowListSize = Array.isArray(policy.allowedAccountIds)
      ? policy.allowedAccountIds.filter((id) => typeof id === 'string' && id.trim()).length
      : 0;
    return {
      ok: true,
      projectKey,
      canDecide: decision.allowed,
      code: decision.code,
      retryable: decision.retryable === true,
      reason: decision.reason ?? null,
      message: decision.allowed
        ? 'You can approve or decline pending receipts here.'
        : `You cannot approve or decline receipts here. ${decision.reason ?? ''}`.trim(),
      reviewer: reviewerSummary(policy),
      ...reviewerFields(policy),
      requirePermission: policy.requirePermission ?? 'none',
      allowListSize,
      permissionCheck: permissionLookup?.status ?? 'not_needed',
    };
  }

  /** An explicit projectKey input with no explicit issueKey input asks for a project-wide check. */
  function projectVerifyKey(payload: ActionPayload): string | 'invalid' | undefined {
    const hasIssueInput = typeof payload.issueKey === 'string' ? payload.issueKey.trim() !== '' : payload.issueKey != null;
    if (hasIssueInput || payload.projectKey == null) {
      return undefined;
    }
    if (typeof payload.projectKey !== 'string' || !payload.projectKey.trim()) {
      return undefined;
    }
    const key = payload.projectKey.trim().toUpperCase();
    return isProjectKey(key) ? key : 'invalid';
  }

  async function verifyProjectReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const projectKey = projectKeyFromPayload(payload);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { ok: false, scope: 'project', errors: ['A valid Jira project key is required, for example PROJ.'] };
    }
    let report: Awaited<ReturnType<typeof verifyProjectChains>>;
    try {
      report = await verifyProjectChains(deps.store, projectKey, {
        cursor: typeof payload.cursor === 'string' ? payload.cursor : undefined,
        limits: deps.scanLimits,
      });
    } catch (error) {
      return readFailed('project', projectKey, 'verify-receipts', error, { scope: 'project' });
    }
    if (!report.ok) {
      log('warn', {
        event: 'project_chain_broken',
        projectKey,
        extra: { issuesBroken: report.issuesBroken, issuesChecked: report.issuesChecked },
      });
    }
    return { scope: 'project', ...report };
  }

  async function verifyReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const projectScope = projectVerifyKey(payload);
    if (projectScope === 'invalid') {
      return {
        ok: false,
        scope: 'project',
        errors: ['projectKey must be a Jira project key such as PROJ (letters, digits, underscore).'],
      };
    }
    if (projectScope) {
      return verifyProjectReceipts({ projectKey: projectScope, cursor: payload.cursor });
    }
    const issueKey = issueKeyFromPayload(payload);
    if (!issueKey || !isIssueKey(issueKey)) {
      const error = issueKeyError(payload, 'no chain was checked');
      const message = `${error.message as string} Or pass projectKey alone (for example PROJ) to check a whole project.`;
      return { ...error, errors: [message], message };
    }
    let receipts: Receipt[];
    try {
      receipts = await loadReceipts(issueKey);
    } catch (error) {
      return readFailed('issue', issueKey, 'verify-receipts', error, { scope: 'issue' });
    }
    const report = verifyChain(receipts);
    return {
      ok: report.ok,
      scope: 'issue',
      issueKey,
      report,
      message: report.ok
        ? report.unsealed > 0
          ? `Chain is consistent. ${report.unsealed} legacy receipt(s) are unsealed.`
          : report.truncated
            ? 'Chain is consistent for the receipts still stored (older receipts may have been rotated out).'
            : 'Hash chain verified. No tampering detected.'
        : `Hash chain verification failed with ${report.issues.filter((issue) => issue.kind !== 'unsealed').length} issue(s).`,
    };
  }

  async function exportReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const issueKey = issueKeyFromPayload(payload);
    if (!issueKey || !isIssueKey(issueKey)) {
      return issueKeyError(payload, 'nothing was exported');
    }
    const formatParse = parseExportFormat(payload.format);
    if (!formatParse.ok) {
      return formatErrorResponse(formatParse, { issueKey });
    }
    const format = formatParse.format;
    const parsed = filterFromPayload(payload);
    if (!parsed.ok) {
      return filterErrorResponse(parsed, { issueKey });
    }
    const filter = parsed.filter;
    let stored: Receipt[];
    try {
      stored = await loadReceipts(issueKey);
    } catch (error) {
      return readFailed('issue', issueKey, 'export-receipts', error, { format, count: 0 });
    }
    const receipts = filterReceipts(newestFirst(stored), filter);
    const filename = exportFilename(issueKey, format);
    const content = format === 'csv' ? exportReceiptsCsv(receipts) : exportReceiptsJson(receipts);
    const verifyCommand = format === 'json' ? offlineVerifyCommand(filename) : undefined;
    const message = verifyCommand
      ? `Exported ${receipts.length} receipt(s) for ${issueKey} as JSON. Verify offline with: ${verifyCommand}`
      : `Exported ${receipts.length} receipt(s) for ${issueKey} as CSV.`;
    return {
      ok: true,
      issueKey,
      format,
      filename,
      content,
      count: receipts.length,
      filter,
      message,
      ...(verifyCommand ? { verifyCommand } : {}),
    };
  }

  function formatErrorResponse(
    parsed: Extract<ExportFormatParse, { ok: false }>,
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      ok: false,
      code: parsed.code,
      errors: [parsed.message],
      message: parsed.message,
      received: parsed.received,
      allowedFormats: [...EXPORT_FORMATS],
      ...extra,
    };
  }

  async function scanProject(payload: ActionPayload, action: string) {
    const projectKey = projectKeyFromPayload(payload);
    if (!projectKey || !isProjectKey(projectKey)) {
      return { projectKey: undefined, scan: undefined, filter: undefined, filterError: undefined, readError: undefined } as const;
    }
    const parsed = filterFromPayload(payload);
    if (!parsed.ok) {
      return { projectKey, scan: undefined, filter: undefined, filterError: parsed, readError: undefined } as const;
    }
    const filter = parsed.filter;
    let scan: Awaited<ReturnType<typeof scanProjectReceipts>>;
    try {
      scan = await scanProjectReceipts(deps.store, projectKey, {
        filter,
        cursor: typeof payload.cursor === 'string' ? payload.cursor : undefined,
        limits: deps.scanLimits,
      });
    } catch (error) {
      const readError = readFailed('project', projectKey, action, error);
      return { projectKey, scan: undefined, filter, filterError: undefined, readError } as const;
    }
    if (scan.truncated) {
      log('info', {
        event: 'project_scan_truncated',
        projectKey,
        extra: { reasons: scan.truncatedReasons.join(','), issues: scan.issueKeys.length, matched: scan.matched },
      });
    }
    return { projectKey, scan, filter, filterError: undefined, readError: undefined } as const;
  }

  function projectTrend(receipts: Receipt[], filter: ReceiptFilter | undefined, partial: boolean) {
    const trend = receiptTrend(receipts, { now: now(), fromDate: filter?.fromDate, toDate: filter?.toDate });
    return {
      ...trend,
      partial,
      message: partial ? `${trend.message} Partial: counts cover only the issues scanned in this batch.` : trend.message,
    };
  }

  const MISSING_PROJECT_KEY = 'A valid Jira project key is required, for example PROJ.';

  async function listProjectReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const { projectKey, scan, filter, filterError, readError } = await scanProject(payload, 'list-project-receipts');
    if (filterError) {
      return filterErrorResponse(filterError, { projectKey, receipts: [], issueKeys: [], count: 0, truncated: false });
    }
    if (readError) {
      return { ...readError, receipts: [], summaries: [], issueKeys: [], count: 0, pendingCount: 0, truncated: false };
    }
    if (!projectKey || !scan) {
      return {
        ok: false,
        errors: [MISSING_PROJECT_KEY],
        receipts: [],
        issueKeys: [],
        count: 0,
        truncated: false,
      };
    }
    const summaries = scan.receipts.map(summarizeReceipt);
    return {
      ok: true,
      projectKey,
      issueKeys: scan.issueKeys,
      receipts: scan.receipts,
      summaries,
      count: scan.receipts.length,
      matched: scan.matched,
      stats: receiptStats(scan.receipts),
      trend: projectTrend(scan.receipts, filter, scan.truncated),
      pendingCount: summaries.filter((item) => item.reviewStatus === 'pending').length,
      truncated: scan.truncated,
      truncatedReasons: scan.truncatedReasons,
      nextCursor: scan.nextCursor ?? null,
      message: scan.message,
      filter,
    };
  }

  async function exportProjectReceipts(payload: ActionPayload): Promise<Record<string, unknown>> {
    const formatParse = parseExportFormat(payload.format);
    if (!formatParse.ok) {
      return formatErrorResponse(formatParse, {});
    }
    const format = formatParse.format;
    const { projectKey, scan, filter, filterError, readError } = await scanProject(payload, 'export-project-receipts');
    if (filterError) {
      return filterErrorResponse(filterError, { projectKey });
    }
    if (readError) {
      return { ...readError, format, count: 0 };
    }
    if (!projectKey || !scan) {
      return { ok: false, errors: [MISSING_PROJECT_KEY] };
    }
    const filename = exportFilename(projectKey, format);
    const content = format === 'csv' ? exportReceiptsCsv(scan.receipts) : exportReceiptsJson(scan.receipts);
    const verifyCommand = format === 'json' ? offlineVerifyCommand(filename) : undefined;
    const message = verifyCommand
      ? `${scan.message} Verify offline with: ${verifyCommand}`
      : scan.message;
    return {
      ok: true,
      projectKey,
      format,
      filename,
      content,
      count: scan.receipts.length,
      matched: scan.matched,
      issueCount: scan.issueKeys.length,
      truncated: scan.truncated,
      truncatedReasons: scan.truncatedReasons,
      nextCursor: scan.nextCursor ?? null,
      message,
      filter,
      ...(verifyCommand ? { verifyCommand } : {}),
    };
  }

  async function getPolicy(payload: ActionPayload): Promise<Record<string, unknown>> {
    const projectKey = projectKeyFromPayload(payload);
    try {
      const policy = await loadPolicy(projectKey);
      const source = await policySource(projectKey);
      return { ok: true, projectKey: projectKey ?? null, policy, source };
    } catch (error) {
      // No policy in the answer, so the pages keep Save off instead of filling the form with defaults.
      return settingsFailed('policy', 'read', projectKey ?? null, 'get-policy', error, { policy: null, source: null });
    }
  }

  /** Which stored policy applies: the project's, the default, or the built-in one. Throws on a KVS failure. */
  async function policySource(projectKey: string | undefined): Promise<'project' | 'default' | 'builtin'> {
    if (projectKey && (await deps.store.get(storageKeyForProjectPolicy(projectKey)))) {
      return 'project';
    }
    return (await deps.store.get(storageKeyForDefaultPolicy())) ? 'default' : 'builtin';
  }

  async function safeLookup(
    run: (() => Promise<boolean | PermissionLookup>) | undefined,
    missing: string,
  ): Promise<PermissionLookup> {
    if (!run) {
      return { status: 'unavailable', detail: missing };
    }
    try {
      return normalizeLookup(await run()) ?? { status: 'unavailable', detail: 'The Jira permission lookup returned no usable answer.' };
    } catch (error) {
      rethrowPlatform(error);
      return lookupFailed(error);
    }
  }

  /**
   * Can the caller change the default policy (Jira admin) or a project policy (project or Jira admin)?
   * The Jira admin check runs first so a Jira admin needs only one lookup. Read-only.
   */
  async function policyEditDecision(payload: ActionPayload, scope: PolicyScope, projectKey?: string) {
    const accountId = accountIdFrom(payload);
    if (!accountId) {
      return canEditPolicy({ accountId }, scope);
    }
    const globalLookup = await safeLookup(
      deps.hasGlobalPermission ? () => deps.hasGlobalPermission!('ADMINISTER') : undefined,
      'No Jira global permission lookup is configured.',
    );
    let projectLookup: PermissionLookup | undefined;
    if (scope === 'project' && globalLookup.status !== 'granted' && projectKey) {
      projectLookup = await safeLookup(
        deps.hasProjectPermission ? () => deps.hasProjectPermission!(projectKey, 'ADMINISTER_PROJECTS') : undefined,
        'No Jira project permission lookup is configured.',
      );
    }
    const decision = canEditPolicy({ accountId, globalLookup, projectLookup }, scope);
    if (decision.code === 'permission_unavailable') {
      log('warn', {
        event: 'policy_permission_check_failed',
        projectKey: projectKey ?? 'default',
        error: [globalLookup.detail, projectLookup?.detail].filter(Boolean).join(' ') || 'unavailable',
      });
    }
    return decision;
  }

  /** A projectKey was sent but is not a project key: never fall back to the default policy silently. */
  function invalidExplicitProjectKey(payload: ActionPayload): boolean {
    const raw = payload.projectKey;
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      return false;
    }
    const key = projectKeyFromPayload({ projectKey: raw });
    return !key || !isProjectKey(key);
  }

  /** Read-only: may the caller save the default policy, or this project's policy? Used to disable Save. */
  async function policyAccess(payload: ActionPayload): Promise<Record<string, unknown>> {
    const projectKey = projectKeyFromPayload(payload);
    if (invalidExplicitProjectKey(payload) || (projectKey && !isProjectKey(projectKey))) {
      return { ok: false, errors: ['A valid Jira project key is required to check policy access.'] };
    }
    const scope: PolicyScope = projectKey ? 'project' : 'default';
    const decision = await policyEditDecision(payload, scope, projectKey);
    return {
      ok: true,
      scope,
      projectKey: projectKey ?? null,
      canEdit: decision.allowed,
      code: decision.code,
      retryable: decision.retryable === true,
      reason: decision.reason ?? null,
      message: decision.allowed ? 'You can change this risk policy.' : decision.reason,
    };
  }

  async function savePolicy(payload: ActionPayload): Promise<Record<string, unknown>> {
    const drafted = policyFromInputs(payload);
    const checked = validateRiskPolicy({ ...DEFAULT_POLICY, ...drafted });
    if (!checked.ok) {
      return { ok: false, errors: checked.errors };
    }
    const projectKey = projectKeyFromPayload(payload);
    const key = projectKey ? storageKeyForProjectPolicy(projectKey) : storageKeyForDefaultPolicy();
    if (invalidExplicitProjectKey(payload) || (projectKey && !isProjectKey(projectKey))) {
      return { ok: false, errors: ['A valid Jira project key is required to save a project policy.'] };
    }
    const scope: PolicyScope = projectKey ? 'project' : 'default';
    const decision = await policyEditDecision(payload, scope, projectKey);
    if (!decision.allowed) {
      log('warn', { event: 'policy_save_denied', projectKey: projectKey ?? 'default', error: decision.code });
      return {
        ok: false,
        code: decision.code,
        retryable: decision.retryable === true,
        errors: [decision.reason ?? 'You cannot change this risk policy.'],
        message: decision.reason,
        stored: false,
        projectKey: projectKey ?? null,
      };
    }
    try {
      await deps.store.set(key, checked.value);
    } catch (error) {
      return settingsFailed('policy', 'write', projectKey ?? null, 'save-policy', error);
    }
    log('info', { event: 'policy_saved', projectKey: projectKey ?? 'default' });
    return { ok: true, policy: checked.value, projectKey: projectKey ?? null, source: projectKey ? 'project' : 'default' };
  }

  /**
   * Dry-run policy preview (ROADMAP P2.10). Reads the saved policy (or checks an unsaved draft),
   * reports which risk levels would be pending, and optionally runs a proposal through the same
   * schema check as record-change. Never writes storage, posts comments, or consumes the rate limit.
   */
  async function previewPolicy(payload: ActionPayload): Promise<Record<string, unknown>> {
    const oversized = payloadTooLarge(payload as Record<string, unknown>);
    if (oversized) {
      return { ok: false, dryRun: true, errors: [oversized] };
    }
    const projectKey = projectKeyFromPayload(payload);
    if (payload.projectKey !== undefined && payload.projectKey !== null && payload.projectKey !== '' && !isProjectKey(payload.projectKey)) {
      return { ok: false, dryRun: true, errors: ['A valid Jira project key is required for a project policy preview.'] };
    }

    const hasDraft = [payload.approvalFromRisk, payload.allowedAccountIds, payload.requirePermission].some(
      (value) => value !== undefined && value !== null,
    );
    let policy: RiskPolicy;
    let source: string;
    if (hasDraft) {
      const checked = validateRiskPolicy({ ...DEFAULT_POLICY, ...policyFromInputs(payload) });
      if (!checked.ok) {
        return { ok: false, dryRun: true, errors: checked.errors };
      }
      policy = checked.value;
      source = 'draft';
    } else {
      try {
        policy = await loadPolicy(projectKey);
        source = await policySource(projectKey);
      } catch (error) {
        return settingsFailed('policy', 'read', projectKey ?? null, 'preview-policy', error, {
          dryRun: true,
          commented: false,
        });
      }
    }

    const matrix = policyMatrix(policy);
    const wantsProposal = [payload.summary, payload.riskLevel, payload.confidence, payload.reasons].some(
      (value) => value !== undefined && value !== null && value !== '',
    );
    const proposal = wantsProposal ? previewProposal(payload, policy, { projectKey }) : null;
    return {
      ok: true,
      dryRun: true,
      stored: false,
      commented: false,
      projectKey: projectKey ?? null,
      policy,
      source,
      matrix,
      summary: matrixSummary(matrix),
      reviewers: reviewerSummary(policy),
      ...reviewerFields(policy),
      proposal,
      message: proposal ? proposal.message : `Dry run: ${matrixSummary(matrix)} Nothing was recorded.`,
    };
  }

  /**
   * Persisted last-used filters (ROADMAP P2.9), per user and per surface + project.
   * Key: `filters:<issue|project>:<PROJECT>:<accountId>`. Values are checked against
   * `schemas/receipt-filter.schema.json` on save and again on read.
   */
  function savedFilterTarget(payload: ActionPayload):
    | { ok: true; key: string; surface: FilterSurface; projectKey: string }
    | { ok: false; errors: string[] } {
    const accountId = accountIdFrom(payload);
    if (!accountId) {
      return { ok: false, errors: ['Saved filters need a signed-in Atlassian account.'] };
    }
    const surface = parseSurface(payload.surface);
    if (!surface) {
      return { ok: false, errors: ['Saved filters need a surface of issue or project.'] };
    }
    const issueKey = issueKeyFromPayload(payload);
    const projectKey =
      surface === 'issue'
        ? issueKey && isIssueKey(issueKey)
          ? projectKeyFromIssueKey(issueKey)
          : projectKeyFromPayload(payload)
        : projectKeyFromPayload(payload);
    const key = storageKeyForSavedFilters(accountId, surface, projectKey);
    if (!key || !projectKey) {
      return { ok: false, errors: ['Saved filters need a valid account id and Jira project or issue key.'] };
    }
    return { ok: true, key, surface, projectKey };
  }

  async function getSavedFilters(payload: ActionPayload): Promise<Record<string, unknown>> {
    const target = savedFilterTarget(payload);
    if (!target.ok) {
      return { ok: false, errors: target.errors, filter: null };
    }
    try {
      const filter = readSavedFilter(await deps.store.get(target.key));
      return { ok: true, surface: target.surface, projectKey: target.projectKey, filter, saved: filter !== null };
    } catch (error) {
      return settingsFailed('filters', 'read', target.projectKey, 'get-saved-filters', error, {
        surface: target.surface,
        filter: null,
        saved: false,
      });
    }
  }

  async function saveFilters(payload: ActionPayload): Promise<Record<string, unknown>> {
    const target = savedFilterTarget(payload);
    if (!target.ok) {
      return { ok: false, errors: target.errors };
    }
    const parsed = filterFromPayload(payload, { resolveSelf: false });
    if (!parsed.ok) {
      return filterErrorResponse(parsed);
    }
    let existing: ReturnType<typeof readSavedFilter>;
    try {
      existing = readSavedFilter(await deps.store.get(target.key));
    } catch (error) {
      return settingsFailed('filters', 'read', target.projectKey, 'save-filters', error, { surface: target.surface, written: false });
    }
    if (existing && sameFilter(existing, parsed.filter)) {
      return { ok: true, surface: target.surface, projectKey: target.projectKey, filter: existing, written: false };
    }
    try {
      await deps.store.set(target.key, parsed.filter);
    } catch (error) {
      return settingsFailed('filters', 'write', target.projectKey, 'save-filters', error, { surface: target.surface, written: false });
    }
    log('info', { event: 'filters_saved', projectKey: target.projectKey, extra: { surface: target.surface } });
    return { ok: true, surface: target.surface, projectKey: target.projectKey, filter: parsed.filter, written: true };
  }

  async function clearSavedFilters(payload: ActionPayload): Promise<Record<string, unknown>> {
    const target = savedFilterTarget(payload);
    if (!target.ok) {
      return { ok: false, errors: target.errors };
    }
    try {
      if (deps.store.delete) {
        await deps.store.delete(target.key);
      } else {
        await deps.store.set(target.key, {});
      }
    } catch (error) {
      return settingsFailed('filters', 'write', target.projectKey, 'clear-saved-filters', error, {
        surface: target.surface,
        cleared: false,
      });
    }
    return { ok: true, surface: target.surface, projectKey: target.projectKey, filter: null, cleared: true };
  }

  /** Panel helper: list, and when `remember` is true and the list succeeded, persist the filter. */
  async function withRemembered(
    payload: ActionPayload,
    listed: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (payload.remember !== true || listed.ok !== true) {
      return listed;
    }
    try {
      const saved = await saveFilters(payload);
      return { ...listed, filterSaved: saved.ok === true, filterSaveErrors: saved.ok ? undefined : saved.errors };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log('warn', { event: 'saved_filter_write_failed', error: detail });
      return { ...listed, filterSaved: false, filterSaveErrors: ['Saved filters could not be written.'] };
    }
  }

  return {
    recordChange,
    listReceipts,
    decideReceipt,
    decideFromPayload,
    decisionAccess,
    verifyReceipts,
    verifyProjectReceipts,
    exportReceipts,
    listProjectReceipts,
    exportProjectReceipts,
    getPolicy,
    savePolicy,
    policyAccess,
    previewPolicy,
    getSavedFilters,
    saveFilters,
    clearSavedFilters,
    withRemembered,
    loadReceipts,
    loadPolicy,
  };
}

export type AppActions = ReturnType<typeof createActions>;
