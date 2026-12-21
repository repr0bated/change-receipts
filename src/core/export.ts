import type { Receipt } from '../generated/types';
import { reviewOf } from './review';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** A plain decimal number is data, not a formula, even with a leading sign. */
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/**
 * Characters that make Excel, LibreOffice, or Google Sheets read a cell as a formula
 * (OWASP "CSV injection"): = + - @, tab, carriage return, and their full-width forms.
 */
const FORMULA_TRIGGER = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

/**
 * Neutralize spreadsheet formulas in an exported CSV cell. Receipt text (summary, reasons,
 * schema errors that quote input) comes from Rovo or a user, so a summary like
 * `=HYPERLINK("https://evil.example","open")` must not run when an auditor opens the export.
 * A leading apostrophe makes the cell literal text. Plain numbers are left alone.
 * Only the CSV view changes: stored receipts, hashes, and the JSON export keep the exact input.
 */
export function neutralizeCsvFormula(text: string): string {
  if (text === '' || PLAIN_NUMBER.test(text)) {
    return text;
  }
  return FORMULA_TRIGGER.test(text) ? `'${text}` : text;
}

export function csvEscape(value: unknown): string {
  const text = neutralizeCsvFormula(value === undefined || value === null ? '' : String(value));
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export type ExportRow = {
  receiptId: string;
  issueKey: string;
  timestamp: string;
  result: string;
  riskLevel: string;
  confidence: string;
  summary: string;
  reasons: string;
  reviewStatus: string;
  decidedBy: string;
  decidedAt: string;
  reviewNote: string;
  errors: string;
  hash: string;
};

export function receiptToRow(receipt: Receipt): ExportRow {
  const input = asRecord(receipt.input);
  const event = asRecord(receipt.event);
  const review = reviewOf(receipt);
  const reasons = Array.isArray(event.reasons)
    ? event.reasons
    : Array.isArray(input.reasons)
      ? input.reasons
      : [];
  const integrity = asRecord((receipt as Receipt & { integrity?: unknown }).integrity);
  return {
    receiptId: receipt.receiptId,
    issueKey: typeof input.issueKey === 'string' ? input.issueKey : '',
    timestamp: receipt.timestamp,
    result: receipt.result,
    riskLevel:
      typeof event.riskLevel === 'string'
        ? event.riskLevel
        : typeof input.riskLevel === 'string'
          ? input.riskLevel
          : '',
    confidence:
      typeof event.confidence === 'number'
        ? String(event.confidence)
        : typeof input.confidence === 'number'
          ? String(input.confidence)
          : '',
    summary: typeof input.summary === 'string' ? input.summary : '',
    reasons: reasons.filter((item) => typeof item === 'string').join('; '),
    reviewStatus: review?.status ?? '',
    decidedBy: review?.decidedBy ?? '',
    decidedAt: review?.decidedAt ?? '',
    reviewNote: review?.note ?? '',
    errors: Array.isArray(receipt.errors) ? receipt.errors.join('; ') : '',
    hash: typeof integrity.hash === 'string' ? integrity.hash : '',
  };
}

export function exportReceiptsJson(receipts: Receipt[]): string {
  return `${JSON.stringify(receipts, null, 2)}\n`;
}

const CSV_HEADERS: (keyof ExportRow)[] = [
  'receiptId',
  'issueKey',
  'timestamp',
  'result',
  'riskLevel',
  'confidence',
  'summary',
  'reasons',
  'reviewStatus',
  'decidedBy',
  'decidedAt',
  'reviewNote',
  'errors',
  'hash',
];

export function exportReceiptsCsv(receipts: Receipt[]): string {
  const lines = [CSV_HEADERS.join(',')];
  for (const receipt of receipts) {
    const row = receiptToRow(receipt);
    lines.push(CSV_HEADERS.map((header) => csvEscape(row[header])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function exportFilename(issueOrProject: string, format: 'json' | 'csv'): string {
  const safe = issueOrProject.replace(/[^A-Z0-9_-]/gi, '_');
  return `change-receipts-${safe}.${format}`;
}

/** Shell-safe CLI command to verify a downloaded JSON export offline. */
export function offlineVerifyCommand(filename: string): string {
  const safe = filename.trim().replace(/[^A-Za-z0-9._-]/g, '_').replace(/^-+/, '') || 'export.json';
  return `npm run verify:export -- ${safe}`;
}

/** Export formats accepted by export-receipts and the panel export buttons. */
export const EXPORT_FORMATS = ['json', 'csv'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export type ExportFormatParse =
  | { ok: true; format: ExportFormat }
  | { ok: false; code: 'invalid_format'; received: string; message: string };

const FORMAT_ALIASES: Record<string, ExportFormat> = {
  json: 'json',
  'application/json': 'json',
  csv: 'csv',
  'text/csv': 'csv',
};

/**
 * Shape the optional `format` input. Missing or blank means json (the documented default).
 * Light coercion only (trim, case, a leading dot, the two MIME types). Anything else is refused
 * so an agent never hands back JSON while saying it is the XML or PDF the user asked for.
 */
export function parseExportFormat(value: unknown): ExportFormatParse {
  if (value === undefined || value === null) {
    return { ok: true, format: 'json' };
  }
  const text = typeof value === 'string' ? value : String(value);
  const cleaned = text.trim().toLowerCase().replace(/^\./, '');
  if (cleaned === '') {
    return { ok: true, format: 'json' };
  }
  const format = FORMAT_ALIASES[cleaned];
  if (format) {
    return { ok: true, format };
  }
  const received = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40);
  return {
    ok: false,
    code: 'invalid_format',
    received,
    message: `Export format "${received}" is not supported; nothing was exported. Use json or csv.`,
  };
}
