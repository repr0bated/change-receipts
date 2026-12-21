/**
 * Plain-language "how to fix" hints for a rejected proposal (2.33.0).
 *
 * Built only from the stored schema error strings (the `formatErrors` output in `validate.ts`, for example
 * `/confidence must be <= 1`) and, for a short echo of what was sent, the stored proposal input. Hints never
 * change a receipt, never re-validate, and never make an invalid proposal valid: they only explain the
 * errors the receipt already carries, so they also work for receipts recorded before 2.33.0.
 */

const MAX_HINTS = 8;
const MAX_ECHO = 40;

const FIELD_ORDER = ['issueKey', 'summary', 'description', 'riskLevel', 'confidence', 'reasons', 'extra', 'other'] as const;
type Field = (typeof FIELD_ORDER)[number];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A short, one-line, quote-safe echo of a caller value (no control characters, capped). */
export function echoValue(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== 'string') {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  if (!flat) {
    return null;
  }
  return flat.length > MAX_ECHO ? `${flat.slice(0, MAX_ECHO - 1)}…` : flat;
}

function sent(input: Record<string, unknown>, key: string): string {
  const echo = echoValue(input[key]);
  return echo === null ? '' : ` (you sent "${echo}")`;
}

function fieldOf(error: string): { field: Field; rest: string } {
  const match = /^\/([A-Za-z]+)(\/\d+)?\s+(.*)$/.exec(error.trim());
  if (match) {
    const name = match[1] as string;
    if ((FIELD_ORDER as readonly string[]).includes(name) && name !== 'extra' && name !== 'other') {
      return { field: name as Field, rest: `${match[2] ? 'item ' : ''}${match[3] ?? ''}` };
    }
    return { field: 'other', rest: match[3] ?? '' };
  }
  const root = /^\/?\s*(.*)$/.exec(error.trim());
  const rest = root?.[1] ?? '';
  const required = /must have required property '([A-Za-z]+)'/.exec(rest);
  if (required && (FIELD_ORDER as readonly string[]).includes(required[1] as string)) {
    return { field: required[1] as Field, rest: 'missing' };
  }
  if (/additional properties/.test(rest)) {
    return { field: 'extra', rest };
  }
  return { field: 'other', rest };
}

function hintFor(field: Field, rest: string, input: Record<string, unknown>): string | null {
  switch (field) {
    case 'issueKey':
      return rest === 'missing'
        ? 'Name the Jira issue (for example PROJ-123), or open the agent on the issue in view.'
        : `Use a Jira issue key such as PROJ-123${sent(input, 'issueKey')}.`;
    case 'summary':
      if (rest === 'missing' || /fewer than 1|must be string/.test(rest)) {
        return 'Add a short summary of the change, for example "Rotate the staging API token".';
      }
      return 'Shorten the summary to 500 characters or fewer.';
    case 'description':
      return 'Shorten the description to 4,000 characters or fewer, or leave it out.';
    case 'riskLevel':
      return `Use a risk level of low, medium, high, or critical${rest === 'missing' ? '' : sent(input, 'riskLevel')}.`;
    case 'confidence':
      return `Use a confidence from 0 to 1, for example 0.8 (a percent such as 80% also works)${
        rest === 'missing' ? '' : sent(input, 'confidence')
      }.`;
    case 'reasons':
      if (/more than 10/.test(rest)) {
        return 'Give at most 10 reasons.';
      }
      if (rest.startsWith('item ')) {
        return /more than/.test(rest)
          ? 'Keep each reason to 500 characters or fewer.'
          : 'Remove empty reasons; each reason needs some text.';
      }
      return 'Give at least one concrete reason; separate several reasons with semicolons.';
    case 'extra':
      return 'Send only issueKey, summary, description, riskLevel, confidence, and reasons.';
    default:
      return null;
  }
}

/**
 * Hints for a receipt's schema errors, one per field, in a stable field order, at most 8.
 * Returns [] for no errors. Unknown errors get one generic hint so the user is never left without a next step.
 */
export function fixHintsForErrors(errors: unknown, input?: unknown): string[] {
  const list = Array.isArray(errors) ? errors.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
  if (list.length === 0) {
    return [];
  }
  const record = asRecord(input);
  const byField = new Map<Field, string>();
  let unknown = false;
  for (const error of list) {
    const { field, rest } = fieldOf(error);
    if (byField.has(field)) {
      continue;
    }
    const hint = hintFor(field, rest, record);
    if (hint) {
      byField.set(field, hint);
    } else {
      unknown = true;
    }
  }
  const hints = FIELD_ORDER.filter((field) => byField.has(field)).map((field) => byField.get(field) as string);
  if (unknown || hints.length === 0) {
    hints.push('Fix the field named in each error above, then record the proposal again.');
  }
  return hints.slice(0, MAX_HINTS);
}
