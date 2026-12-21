import type { Receipt } from '../generated/types';
import {
  MAX_PROJECT_ISSUES,
  MAX_PROJECT_QUERY_PAGES,
  MAX_PROJECT_RECEIPTS,
  PROJECT_QUERY_PAGE_SIZE,
} from './constants';
import { filterReceipts, type ReceiptFilter } from './filter';
import { isIssueKey } from './issue-key';
import { storagePrefixForProject } from './receipt';
import { newestFirst } from './review';
import type { KeyValueStore } from './storage';

export type TruncationReason = 'issues' | 'receipts' | 'pages';

export type ProjectScanLimits = {
  maxIssues: number;
  maxReceipts: number;
  maxPages: number;
  pageSize: number;
};

export const DEFAULT_SCAN_LIMITS: ProjectScanLimits = {
  maxIssues: MAX_PROJECT_ISSUES,
  maxReceipts: MAX_PROJECT_RECEIPTS,
  maxPages: MAX_PROJECT_QUERY_PAGES,
  pageSize: PROJECT_QUERY_PAGE_SIZE,
};

export type ProjectScan = {
  issueKeys: string[];
  /** Receipts that match the filter, newest first, capped at maxReceipts. */
  receipts: Receipt[];
  /** All matching receipts scanned in this call (before the receipt cap). */
  matched: number;
  /** Stored receipts scanned in this call (before filtering). */
  scanned: number;
  pages: number;
  truncated: boolean;
  truncatedReasons: TruncationReason[];
  /** Pass back as `cursor` to continue with the next batch of issues. */
  nextCursor?: string;
  message: string;
};

function clampLimits(limits: Partial<ProjectScanLimits> | undefined): ProjectScanLimits {
  const merged = { ...DEFAULT_SCAN_LIMITS, ...(limits ?? {}) };
  const whole = (value: number, fallback: number) =>
    Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  return {
    maxIssues: whole(merged.maxIssues, DEFAULT_SCAN_LIMITS.maxIssues),
    maxReceipts: whole(merged.maxReceipts, DEFAULT_SCAN_LIMITS.maxReceipts),
    maxPages: whole(merged.maxPages, DEFAULT_SCAN_LIMITS.maxPages),
    // Forge KVS query pages are at most 100 entries.
    pageSize: Math.min(100, whole(merged.pageSize, DEFAULT_SCAN_LIMITS.pageSize)),
  };
}

export function sanitizeCursor(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 2000 ? trimmed : undefined;
}

export function truncationMessage(
  projectKey: string,
  scan: Pick<ProjectScan, 'issueKeys' | 'receipts' | 'matched' | 'truncatedReasons' | 'nextCursor'>,
  limits: ProjectScanLimits,
): string {
  const issues = scan.issueKeys.length;
  const base = `Scanned ${issues} issue${issues === 1 ? '' : 's'} with receipts in ${projectKey}; ${scan.matched} matching receipt${scan.matched === 1 ? '' : 's'}.`;
  if (scan.truncatedReasons.length === 0) {
    return `${base} Complete: no more stored issues.`;
  }
  const parts: string[] = [];
  if (scan.truncatedReasons.includes('issues') || scan.truncatedReasons.includes('pages')) {
    const why = scan.truncatedReasons.includes('issues')
      ? `the ${limits.maxIssues}-issue cap per call`
      : `the ${limits.maxPages}-page storage query cap`;
    parts.push(
      `Truncated: more issues exist beyond ${why}.${scan.nextCursor ? ' Call again with the returned cursor to continue.' : ''}`,
    );
  }
  if (scan.truncatedReasons.includes('receipts')) {
    parts.push(`Showing the newest ${scan.receipts.length} of ${scan.matched} matching receipts (cap ${limits.maxReceipts}).`);
  }
  return `${base} ${parts.join(' ')}`;
}

/**
 * Walks `receipts:PROJECT-` keys with the KVS query cursor, one page at a time, with hard caps on
 * issues, pages, and returned receipts. Page sizes never exceed the remaining issue budget, so the
 * returned `nextCursor` resumes exactly after the last issue included here.
 */
export async function scanProjectReceipts(
  store: KeyValueStore,
  projectKey: string,
  options: {
    filter?: ReceiptFilter;
    cursor?: string;
    limits?: Partial<ProjectScanLimits>;
    /** Called once per scanned issue with its stored receipts in stored (oldest-first) order. Read-only. */
    onIssue?: (issueKey: string, stored: Receipt[]) => void;
  } = {},
): Promise<ProjectScan> {
  const limits = clampLimits(options.limits);
  const prefix = storagePrefixForProject(projectKey);
  const issueKeys: string[] = [];
  const collected: Receipt[] = [];
  const reasons = new Set<TruncationReason>();
  let cursor = sanitizeCursor(options.cursor);
  let nextCursor: string | undefined;
  let pages = 0;
  let exhausted = false;

  while (!exhausted) {
    const remaining = limits.maxIssues - issueKeys.length;
    if (remaining <= 0) {
      reasons.add('issues');
      nextCursor = cursor;
      break;
    }
    if (pages >= limits.maxPages) {
      reasons.add('pages');
      nextCursor = cursor;
      break;
    }
    const page = await store.queryPrefixPage(prefix, { limit: Math.min(limits.pageSize, remaining), cursor });
    pages += 1;
    for (const pair of page.results) {
      const key = pair.key.startsWith('receipts:') ? pair.key.slice('receipts:'.length) : pair.key;
      if (!isIssueKey(key)) {
        continue;
      }
      issueKeys.push(key);
      const stored = Array.isArray(pair.value) ? (pair.value as Receipt[]) : [];
      collected.push(...stored);
      options.onIssue?.(key, stored);
    }
    if (page.nextCursor && page.results.length > 0) {
      cursor = page.nextCursor;
    } else {
      exhausted = true;
    }
  }

  const matching = filterReceipts(newestFirst(collected), options.filter ?? {});
  const receipts = matching.slice(0, limits.maxReceipts);
  if (matching.length > receipts.length) {
    reasons.add('receipts');
  }
  const truncatedReasons = [...reasons];
  const scan = {
    issueKeys,
    receipts,
    matched: matching.length,
    scanned: collected.length,
    pages,
    truncated: truncatedReasons.length > 0,
    truncatedReasons,
    nextCursor: exhausted ? undefined : nextCursor,
  };
  return { ...scan, message: truncationMessage(projectKey, scan, limits) };
}
