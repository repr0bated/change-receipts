import type { RiskPolicy } from '../generated/types';
import { DEFAULT_POLICY } from './policy';

/** How many allow-listed reviewers the UI shows as people before summarising the rest as a count. */
export const REVIEWER_DISPLAY_CAP = 20;

export interface ReviewerPeople {
  /** Account ids to render as people (UI Kit `User`), in policy order, deduplicated. */
  accountIds: string[];
  /** How many more valid ids the policy lists beyond `accountIds`. */
  more: number;
}

/** True for a value the UI can hand to UI Kit `User`: a 1–128 char string with no whitespace. */
export function isDisplayableAccountId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && !/\s/.test(value);
}

/**
 * Allow-listed reviewers of the effective policy, for display only. Never used for the
 * permission decision itself (that stays in `canDecide`), so dropping a malformed id here
 * cannot grant or deny anything.
 */
export function reviewerPeople(policy?: RiskPolicy | null, cap = REVIEWER_DISPLAY_CAP): ReviewerPeople {
  const effective = policy ?? DEFAULT_POLICY;
  const seen = new Set<string>();
  const ids: string[] = [];
  const list: unknown[] = Array.isArray(effective.allowedAccountIds) ? effective.allowedAccountIds : [];
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : raw;
    if (!isDisplayableAccountId(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const limit = Math.max(0, Math.floor(cap));
  return { accountIds: ids.slice(0, limit), more: Math.max(0, ids.length - limit) };
}
