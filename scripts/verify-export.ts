import { readFileSync } from 'node:fs';
import { formatExportReport, parseExportContent, verifyExport } from '../src/core/export-verify';

const USAGE = [
  'Usage: npm run verify:export -- [--json] [<export.json> | -]',
  '',
  'Verify a Change Receipts JSON export offline without Jira or Forge.',
  'Reads stdin when no file (or "-") is given.',
  '',
  'Options:',
  '  --json       Print the full verification report as JSON',
  '  -h, --help   Show this help message',
  '',
  'Exit codes: 0 verified, 1 verification failed, 2 usage or unreadable file.',
  '',
].join('\n');

/**
 * Verify a Change Receipts JSON export offline:
 *   npm run verify:export -- change-receipts-ENG-42.json
 *   npm run verify:export -- --json change-receipts-ENG.json
 *   cat export.json | npm run verify:export
 * Exit codes: 0 verified, 1 verification failed, 2 usage, unreadable, or unsupported file.
 */
export function runVerifyExport(args: string[], readStdin: () => string): { code: number; out: string } {
  let json = false;
  const files: string[] = [];
  let stopFlags = false;
  for (const arg of args) {
    if (!stopFlags && arg === '--') {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && (arg === '--help' || arg === '-h')) {
      return { code: 0, out: USAGE };
    }
    if (!stopFlags && arg === '--json') {
      json = true;
      continue;
    }
    if (!stopFlags && arg.startsWith('-') && arg !== '-') {
      return { code: 2, out: `Unknown option: ${arg}\n${USAGE}` };
    }
    files.push(arg);
  }
  if (files.length > 1) {
    return { code: 2, out: USAGE };
  }
  let text: string;
  try {
    text = files.length === 1 && files[0] !== '-' ? readFileSync(files[0], 'utf8') : readStdin();
  } catch (error) {
    return { code: 2, out: 'Cannot read ' + files[0] + ': ' + (error as Error).message + '\n' };
  }
  const parsed = parseExportContent(text);
  if (!parsed.ok) {
    return { code: 2, out: json ? JSON.stringify(parsed, null, 2) + '\n' : parsed.message + '\n' };
  }
  const report = verifyExport(parsed.receipts);
  return {
    code: report.ok ? 0 : 1,
    out: json ? JSON.stringify(report, null, 2) + '\n' : formatExportReport(report),
  };
}

const isMain = process.argv[1] && /verify-export\.ts$/.test(process.argv[1]);
if (isMain) {
  const result = runVerifyExport(process.argv.slice(2), () => readFileSync(0, 'utf8'));
  process.stdout.write(result.out);
  process.exitCode = result.code;
}
