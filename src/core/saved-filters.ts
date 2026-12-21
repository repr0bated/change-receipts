import type { ReceiptFilter } from '../generated/types';
import { compactFilter, parseFilterInput } from './filter';
import { isProjectKey } from './issue-key';

/** Where a filter was last used. The issue panel shares one saved filter per project. */
export type FilterSurface = 'issue' | 'project';

export const SAVED_FILTER_PREFIX = 'filters:';

/** Forge KVS keys allow letters, digits, and `:._-#` plus spaces; keep account ids inside that set. */
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;

export function parseSurface(value: unknown): FilterSurface | undefined {
  return value === 'issue' || value === 'project' ? value : undefined;
}

/**
 * KVS key for a user's last-used filters on one surface of one project:
 * `filters:issue:PROJ:<accountId>` or `filters:project:PROJ:<accountId>`.
 * Never collides with `receipts:`, `policy:`, or `rate:` keys. Returns undefined for
 * anything that is not a plausible account id or project key.
 */
export function storageKeyForSavedFilters(
  accountId: string | undefined,
  surface: FilterSurface | undefined,
  projectKey: string | undefined,
): string | undefined {
  if (!accountId || !ACCOUNT_ID_PATTERN.test(accountId) || !surface || !projectKey || !isProjectKey(projectKey)) {
    return undefined;
  }
  return `${SAVED_FILTER_PREFIX}${surface}:${projectKey}:${accountId}`;
}

/**
 * Re-check a stored filter on read. Anything that no longer passes the schema and date checks
 * (corrupt value, older shape) is treated as "no saved filter" rather than applied.
 */
export function readSavedFilter(stored: unknown): ReceiptFilter | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return null;
  }
  const raw = stored as Record<string, unknown>;
  const allowed = new Set(['riskLevel', 'result', 'reviewStatus', 'decidedBy', 'query', 'fromDate', 'toDate']);
  if (Object.keys(raw).some((key) => !allowed.has(key))) {
    return null;
  }
  const parsed = parseFilterInput(raw);
  return parsed.ok ? compactFilter(parsed.filter) : null;
}
