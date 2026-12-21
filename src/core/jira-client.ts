import type { CommentResult } from '../app';
import { commentAdfFromText } from './comment';
import { interpretMyPermissions, lookupFailed, type PermissionLookup } from './permissions';
import type { AppEvent, LogLevel } from './telemetry';

/** Maximum characters kept from a Jira HTTP error body or exception message. */
export const JIRA_ERROR_DETAIL_MAX = 300;

export type JiraResponseLike = {
  status: number;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
};

export type CommentRequestFn = (
  useApp: boolean,
  body: string,
  headers: Record<string, string>,
) => Promise<Pick<JiraResponseLike, 'status' | 'text'>>;

export type PermissionRequestFn = () => Promise<Pick<JiraResponseLike, 'status' | 'json'>>;

export type PermissionLookupOptions = {
  /** Errors the Forge platform must see (for example NeedsAuthenticationError). Rethrown, not swallowed. */
  isPlatformError?: (error: unknown) => boolean;
  log?: (level: LogLevel, event: AppEvent) => void;
};

/**
 * Strip ASCII control characters, collapse whitespace/line breaks onto one line, and cap length.
 * Keeps proxy HTML pages (502/503) and multi-line Jira error payloads from bloating persistError or logs.
 */
export function sanitizeErrorDetail(value: unknown, max = JIRA_ERROR_DETAIL_MAX): string {
  const raw = value instanceof Error ? value.message : typeof value === 'string' ? value : String(value ?? '');
  const clean = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\s\u0085\u2028\u2029]+/gu, ' ')
    .trim();
  if (clean.length <= max) {
    return clean;
  }
  return `${Array.from(clean).slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}

/**
 * Post a receipt comment as the calling user, falling back to the app identity only when the user call
 * fails (throws, including user-consent errors) or is refused with 401/403.
 * Never throws; always returns a structured CommentResult with a bounded error message.
 */
export async function postIssueComment(request: CommentRequestFn, text: string): Promise<CommentResult> {
  const body = JSON.stringify({ body: commentAdfFromText(text) });
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  let response: Pick<JiraResponseLike, 'status' | 'text'>;
  try {
    response = await request(false, body, headers);
  } catch (error) {
    try {
      response = await request(true, body, headers);
    } catch (appError) {
      const detail = [sanitizeErrorDetail(error, 140), sanitizeErrorDetail(appError, 140)]
        .filter((item) => item.length > 0)
        .join('; ');
      return { ok: false, error: detail ? `Jira comment failed: ${detail}` : 'Jira comment failed.' };
    }
  }

  if (response.status === 401 || response.status === 403) {
    try {
      response = await request(true, body, headers);
    } catch (appError) {
      const detail = sanitizeErrorDetail(appError);
      return {
        ok: false,
        error: detail ? `Jira comment fallback failed: ${detail}` : 'Jira comment fallback failed.',
      };
    }
  }

  if (response.status !== 201) {
    let rawDetail = '';
    try {
      rawDetail = await response.text();
    } catch {
      rawDetail = '';
    }
    const detail = sanitizeErrorDetail(rawDetail);
    return {
      ok: false,
      error: detail ? `Jira comment failed (${response.status}): ${detail}` : `Jira comment failed (${response.status})`,
    };
  }

  return { ok: true };
}

/**
 * Run a Jira /rest/api/3/mypermissions lookup as the calling user.
 * Platform consent errors (NeedsAuthenticationError) are rethrown so Forge can prompt the user;
 * all other failures return a fail-closed PermissionLookup with status 'unavailable' and log a warning.
 */
export async function runPermissionLookup(
  request: PermissionRequestFn,
  permission: string,
  scope: string,
  options: PermissionLookupOptions = {},
): Promise<PermissionLookup> {
  let lookup: PermissionLookup;
  try {
    const response = await request();
    let body: unknown = null;
    if (response.status === 200) {
      try {
        body = await response.json();
      } catch {
        body = null;
      }
    }
    lookup = interpretMyPermissions(response.status, body, permission);
  } catch (error) {
    if (options.isPlatformError?.(error)) {
      throw error;
    }
    lookup = lookupFailed(error);
  }
  if (lookup.status === 'unavailable') {
    options.log?.('warn', {
      event: 'permission_lookup_failed',
      projectKey: scope,
      error: sanitizeErrorDetail(lookup.detail ?? 'unavailable'),
    });
  }
  return lookup;
}
