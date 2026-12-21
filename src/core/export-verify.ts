import type { Receipt } from '../generated/types';
import { GENESIS_HASH } from './constants';
import { hashBody, integrityOf, reviewSealProblem } from './integrity';
import { validateReceipt } from './validate';

/**
 * Offline verification of a JSON export (2.36.0).
 *
 * An auditor who downloads "Export JSON" from the issue panel, the project page, or
 * export-receipts can check it outside Jira, without trusting this app or Forge storage:
 * every sealed receipt's body hash and review seal are recomputed from the file alone, and
 * links between receipts are rebuilt from prevHash -> hash, so the file's order (newest first,
 * filtered, or mixed across issues on a project export) does not matter.
 *
 * What it proves and what it does not: editing, reordering, or removing a receipt in the
 * middle of an exported trail breaks a seal or a link. A filtered or rotated export has gaps;
 * gaps are reported as a partial trail, not as tampering. The chain has no secret key, so it
 * detects edits to receipts that are linked to later ones; it is not a signature.
 */

export type ExportProblemKind =
  | 'not_a_receipt'
  | 'schema'
  | 'broken_hash'
  | 'broken_review'
  | 'fork'
  | 'duplicate';

export type ExportProblem = {
  receiptId: string;
  issueKey: string;
  kind: ExportProblemKind;
  detail: string;
};

export type ExportTrail = {
  issueKey: string;
  receipts: number;
  sealed: number;
  unsealed: number;
  /** Receipts whose prevHash matches another receipt's hash in this file. */
  linked: number;
  /** Connected runs of sealed receipts. 1 means one unbroken run. */
  segments: number;
  /** The oldest sealed receipt in the file starts at the genesis hash. */
  startsAtGenesis: boolean;
  /** One run from genesis with no fork: the whole stored trail is in the file. */
  complete: boolean;
};

export type ExportVerifyReport = {
  ok: boolean;
  checked: number;
  sealed: number;
  unsealed: number;
  invalid: number;
  partial: boolean;
  trails: ExportTrail[];
  problems: ExportProblem[];
  message: string;
};

export type ExportParse =
  | { ok: true; receipts: unknown[] }
  | { ok: false; code: 'csv_not_verifiable' | 'invalid_json' | 'unrecognized_shape'; message: string };

const UNKNOWN_ISSUE = '(no issue key)';
const MAX_PROBLEMS = 200;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Accept what a user is likely to have saved: the downloaded .json file (an array of receipts),
 * a whole export-receipts response ({ content: "..." }), or { receipts: [...] }.
 * CSV is refused with a reason: it carries the hash but not the hashed body.
 */
export function parseExportContent(text: string): ExportParse {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (/^"?receiptId"?\s*,/.test(trimmed)) {
    return {
      ok: false,
      code: 'csv_not_verifiable',
      message:
        'This is a CSV export. CSV is a readable view and carries only each hash, not the hashed body. Export JSON and verify that file.',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, code: 'invalid_json', message: 'The file is not valid JSON. Export JSON from Change Receipts and verify that file.' };
  }
  return shapeOf(parsed, 0);
}

function shapeOf(parsed: unknown, depth: number): ExportParse {
  if (Array.isArray(parsed)) {
    return { ok: true, receipts: parsed };
  }
  const record = asRecord(parsed);
  if (record && depth === 0) {
    if (typeof record.content === 'string') {
      if (record.format === 'csv') {
        return parseExportContent(record.content);
      }
      try {
        return shapeOf(JSON.parse(record.content), 1);
      } catch {
        return parseExportContent(record.content);
      }
    }
    if (Array.isArray(record.receipts)) {
      return { ok: true, receipts: record.receipts };
    }
  }
  return {
    ok: false,
    code: 'unrecognized_shape',
    message: 'Expected a JSON array of receipts (the Export JSON file) or an export-receipts response with content.',
  };
}

function issueKeyOf(receipt: Record<string, unknown>): string {
  const input = asRecord(receipt.input);
  return input && typeof input.issueKey === 'string' && input.issueKey.trim() !== ''
    ? input.issueKey
    : UNKNOWN_ISSUE;
}

function receiptIdOf(value: unknown, index: number): string {
  const record = asRecord(value);
  return record && typeof record.receiptId === 'string' && record.receiptId !== ''
    ? record.receiptId.slice(0, 120)
    : '#' + (index + 1);
}

export function verifyExport(items: unknown[]): ExportVerifyReport {
  const problems: ExportProblem[] = [];
  let problemCount = 0;
  const push = (problem: ExportProblem) => {
    problemCount += 1;
    if (problems.length < MAX_PROBLEMS) {
      problems.push(problem);
    }
  };
  const groups = new Map<string, Receipt[]>();
  let invalid = 0;

  items.forEach((item, index) => {
    const record = asRecord(item);
    const receiptId = receiptIdOf(item, index);
    if (!record || typeof record.receiptId !== 'string' || record.receiptId === '') {
      invalid += 1;
      push({ receiptId, issueKey: UNKNOWN_ISSUE, kind: 'not_a_receipt', detail: 'Entry is not a receipt object with a receiptId.' });
      return;
    }
    const issueKey = issueKeyOf(record);
    const valid = validateReceipt(record);
    if (!valid.ok) {
      invalid += 1;
      push({ receiptId, issueKey, kind: 'schema', detail: 'Does not match receipt.schema.json: ' + valid.errors.slice(0, 3).join('; ') });
      return;
    }
    const list = groups.get(issueKey) ?? [];
    list.push(record as unknown as Receipt);
    groups.set(issueKey, list);
  });

  const trails: ExportTrail[] = [];
  let sealedTotal = 0;
  let unsealedTotal = 0;

  for (const [issueKey, receipts] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const byHash = new Map<string, Receipt>();
    const byPrev = new Map<string, Receipt[]>();
    let sealed = 0;
    let unsealed = 0;
    for (const receipt of receipts) {
      const integrity = integrityOf(receipt);
      if (!integrity) {
        unsealed += 1;
        continue;
      }
      const existing = byHash.get(integrity.hash);
      if (existing) {
        // The same sealed receipt listed twice (or two bodies claiming one hash).
        push({
          receiptId: receipt.receiptId,
          issueKey,
          kind: 'duplicate',
          detail: existing.receiptId === receipt.receiptId
            ? 'Receipt appears more than once in the file.'
            : 'Two receipts claim the same hash (' + existing.receiptId + ').',
        });
        continue;
      }
      sealed += 1;
      byHash.set(integrity.hash, receipt);
      if (integrity.hash !== hashBody(receipt, integrity.prevHash)) {
        push({ receiptId: receipt.receiptId, issueKey, kind: 'broken_hash', detail: 'hash does not match the immutable receipt body.' });
      }
      const reviewProblem = reviewSealProblem(receipt, integrity);
      if (reviewProblem) {
        push({ receiptId: receipt.receiptId, issueKey, kind: 'broken_review', detail: reviewProblem });
      }
      const siblings = byPrev.get(integrity.prevHash) ?? [];
      siblings.push(receipt);
      byPrev.set(integrity.prevHash, siblings);
    }

    let forked = false;
    for (const [prevHash, siblings] of byPrev) {
      if (siblings.length > 1) {
        forked = true;
        push({
          receiptId: siblings[1].receiptId,
          issueKey,
          kind: 'fork',
          detail: siblings.length + ' receipts claim the same previous receipt (' + (prevHash === GENESIS_HASH ? 'genesis' : prevHash.slice(0, 12)) + '); a trail has one successor per receipt.',
        });
      }
    }

    let linked = 0;
    let segments = 0;
    let startsAtGenesis = false;
    for (const receipt of byHash.values()) {
      const prevHash = integrityOf(receipt)!.prevHash;
      if (byHash.has(prevHash)) {
        linked += 1;
      } else {
        segments += 1;
        if (prevHash === GENESIS_HASH) {
          startsAtGenesis = true;
        }
      }
    }
    sealedTotal += sealed;
    unsealedTotal += unsealed;
    trails.push({
      issueKey,
      receipts: receipts.length,
      sealed,
      unsealed,
      linked,
      segments,
      startsAtGenesis,
      complete: sealed > 0 && segments === 1 && startsAtGenesis && !forked,
    });
  }

  const broken = problemCount > 0;
  const partial = trails.some((trail) => trail.sealed > 0 && !trail.complete) || unsealedTotal > 0;
  const brokenCount = problemCount;
  let message: string;
  if (items.length === 0) {
    message = 'The export has no receipts. Nothing to verify.';
  } else if (broken) {
    message = 'Verification failed: ' + brokenCount + ' problem(s) found. The file was edited, or is not a Change Receipts JSON export.';
  } else if (sealedTotal === 0) {
    message = 'No sealed receipts in the file; nothing could be verified.';
  } else if (partial) {
    message = 'Every sealed receipt matches its seal. The file is a partial trail (filtered, rotated, or containing unsealed legacy receipts), so links were checked only where both receipts are present.';
  } else {
    message = 'Every receipt matches its seal and every trail links unbroken from its first receipt.';
  }
  return {
    ok: !broken && sealedTotal > 0,
    checked: items.length,
    sealed: sealedTotal,
    unsealed: unsealedTotal,
    invalid,
    partial,
    trails,
    problems,
    message,
  };
}

/** Plain-text report for the command line. */
export function formatExportReport(report: ExportVerifyReport): string {
  const lines = [report.ok ? 'OK' : 'FAILED', report.message, ''];
  lines.push('Receipts: ' + report.checked + ' (sealed ' + report.sealed + ', unsealed ' + report.unsealed + ', invalid ' + report.invalid + ')');
  for (const trail of report.trails) {
    const shape = trail.complete
      ? 'complete trail from genesis'
      : trail.sealed === 0
        ? 'no sealed receipts'
        : trail.segments + ' segment(s)' + (trail.startsAtGenesis ? ', starts at genesis' : ', oldest receipts not in file');
    lines.push('  ' + trail.issueKey + ': ' + trail.receipts + ' receipt(s), ' + shape);
  }
  if (report.problems.length > 0) {
    lines.push('', 'Problems:');
    for (const problem of report.problems) {
      lines.push('  [' + problem.kind + '] ' + problem.issueKey + ' ' + problem.receiptId + ': ' + problem.detail);
    }
  }
  return lines.join('\n') + '\n';
}
