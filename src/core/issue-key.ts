import { ISSUE_KEY_PATTERN, PROJECT_KEY_PATTERN } from './constants';

/** Longest raw key text we try to normalize; anything longer is treated as not a key. */
const MAX_KEY_TEXT = 300;

/**
 * Shape loose Rovo text into a Jira issue key. Accepts wrong case (`eng-42`), surrounding quotes, brackets, or trailing punctuation (`"ENG-42".`), and a pasted
 * Jira link (`https://site.atlassian.net/browse/ENG-42`, `?selectedIssue=ENG-42`). Returns undefined
 * when the text is not one unambiguous key; a space is never turned into a hyphen ("ticket 12" is
 * not TICKET-12). Jira keys are upper-case, so upper-casing never changes
 * which issue is meant.
 */
export function normalizeIssueKey(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim();
  if (!text || text.length > MAX_KEY_TEXT) {
    return undefined;
  }
  const fromLink = /(?:\/browse\/|[?&]selectedIssue=)([A-Za-z][A-Za-z0-9_]+-[0-9]+)(?:[/?#&]|$)/.exec(text);
  const candidate = fromLink
    ? fromLink[1]
    : text.replace(/^[\s"'`([{<]+/, '').replace(/[\s"'`)\]}>.,;:!?]+$/, '');
  const upper = candidate.toUpperCase();
  return ISSUE_KEY_PATTERN.test(upper) ? upper : undefined;
}

/** Shape loose project key text (`eng`, ` "ENG" `) into a Jira project key, or undefined. */
export function normalizeProjectKey(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim().replace(/^["'`]+|["'`]+$/g, '').toUpperCase();
  return text.length <= 40 && PROJECT_KEY_PATTERN.test(text) ? text : undefined;
}

export type IssueContext = {
  issueKey?: unknown;
  projectKey?: unknown;
};

/**
 * Resolve a Jira issue key from a Rovo action payload or issue-panel context.
 * Rovo may supply issueKey as a string key (PROJ-123) or as a number plus projectKey.
 */
export function issueKeyFromPayload(payload: {
  issueKey?: unknown;
  context?: { jira?: IssueContext };
}): string | undefined {
  if (typeof payload.issueKey === 'string' && payload.issueKey.trim()) {
    const trimmed = payload.issueKey.trim();
    const normalized = normalizeIssueKey(trimmed);
    if (normalized) {
      return normalized;
    }
    const fromContext = issueKeyFromContext(payload.context?.jira);
    if (fromContext) {
      return fromContext;
    }
    return trimmed;
  }
  return issueKeyFromContext(payload.context?.jira);
}

export function issueKeyFromContext(jira: IssueContext | undefined): string | undefined {
  if (!jira) {
    return undefined;
  }
  const fromContext = jira.issueKey;
  if (typeof fromContext === 'string' && fromContext.trim()) {
    const trimmed = fromContext.trim();
    const normalized = normalizeIssueKey(trimmed);
    if (normalized) {
      return normalized;
    }
    const contextProject = normalizeProjectKey(jira.projectKey);
    if (/^[0-9]+$/.test(trimmed) && contextProject) {
      return `${contextProject}-${trimmed}`;
    }
  }
  const contextProject = normalizeProjectKey(jira.projectKey);
  if (typeof fromContext === 'number' && Number.isSafeInteger(fromContext) && fromContext > 0 && contextProject) {
    return `${contextProject}-${fromContext}`;
  }
  return undefined;
}

export function isIssueKey(value: unknown): value is string {
  return typeof value === 'string' && ISSUE_KEY_PATTERN.test(value);
}

export function projectKeyFromIssueKey(issueKey: string): string | undefined {
  if (!isIssueKey(issueKey)) {
    return undefined;
  }
  return issueKey.slice(0, issueKey.lastIndexOf('-'));
}

export function isProjectKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value);
}

export function projectKeyFromPayload(payload: {
  projectKey?: unknown;
  issueKey?: unknown;
  context?: IssueContext | { jira?: IssueContext; extension?: { project?: { key?: unknown } } };
}): string | undefined {
  const explicit = normalizeProjectKey(payload.projectKey);
  if (explicit) {
    return explicit;
  }
  const issueKey = normalizeIssueKey(payload.issueKey);
  if (issueKey) {
    return projectKeyFromIssueKey(issueKey);
  }
  const context = payload.context as { jira?: IssueContext; extension?: { project?: { key?: unknown } } } | undefined;
  return normalizeProjectKey(context?.jira?.projectKey) ?? normalizeProjectKey(context?.extension?.project?.key);
}

export type KeyProblem = {
  code: 'missing_issue_key' | 'invalid_issue_key';
  /** The raw text Rovo sent, control characters removed and shortened, for quoting back. */
  received?: string;
  message: string;
};

/** Printable, single-line, at most 60 characters: safe to quote in an error and a log. */
export function quoteInput(value: unknown): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : JSON.stringify(value) ?? '';
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > 60 ? `${clean.slice(0, 57)}...` : clean;
}

/**
 * Explain why no issue key could be used: nothing was sent (and none in context), or the text sent
 * is not a Jira key. The message tells the agent what to ask the user for instead of guessing.
 */
export function issueKeyProblem(payload: { issueKey?: unknown }, action: string): KeyProblem {
  const raw = payload.issueKey;
  const sent = typeof raw === 'string' ? raw.trim() !== '' : raw != null;
  if (!sent) {
    return {
      code: 'missing_issue_key',
      message:
        `No issue key was sent and no issue is open in the current Jira view, so ${action}. ` +
        'Ask the user which issue to use, for example PROJ-123.',
    };
  }
  const received = quoteInput(raw);
  return {
    code: 'invalid_issue_key',
    received,
    message:
      `"${received}" is not a Jira issue key, so ${action}. ` +
      'An issue key is a project key, a hyphen, and a number, for example PROJ-123. Ask the user for the key instead of guessing.',
  };
}
