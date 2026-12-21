export const SCHEMA_VERSION = 'change-proposal/v1';
export const POLICY_SCHEMA_VERSION = 'risk-policy/v1';
export const MAX_RECEIPTS_PER_ISSUE = 50;
export const MAX_PROJECT_ISSUES = 100;
export const MAX_PROJECT_RECEIPTS = 500;
export const MAX_PROJECT_QUERY_PAGES = 10;
export const PROJECT_QUERY_PAGE_SIZE = 50;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const RATE_LIMIT_MAX_RECORDS = 10;
export const GENESIS_HASH = '0'.repeat(64);
export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]+-[0-9]+$/;
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]+$/;
/** Most failing issues listed by a project-wide chain check; the counts still cover every issue scanned. */
export const MAX_VERIFY_BROKEN_LISTED = 25;
/**
 * Byte budget for one issue's stored receipt trail (UTF-8 JSON). Forge KVS caps a single value at
 * 240 KiB raw (128 KB on the older storage platform); half of the larger limit leaves headroom for a
 * later review note and stays under the old limit too. Oldest receipts rotate out past this budget.
 */
export const MAX_TRAIL_BYTES = 120_000;
