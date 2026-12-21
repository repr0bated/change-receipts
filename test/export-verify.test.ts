import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { appendReceipt, createReceipt } from '../src/core/receipt.js';
import { applyReview, newestFirst, replaceReceipt } from '../src/core/review.js';
import { createActions } from '../src/app.js';
import { memoryStore } from '../src/core/storage.js';
import { exportReceiptsCsv, exportReceiptsJson } from '../src/core/export.js';
import { formatExportReport, parseExportContent, verifyExport } from '../src/core/export-verify.js';
import { runVerifyExport } from '../scripts/verify-export.js';
import { hashBody } from '../src/core/integrity.js';
import type { Receipt } from '../src/generated/types.js';

let counter = 0;
const id = () => 'id-' + ++counter;
const now = () => '2026-12-17T12:00:00.000Z';

function trail(issueKey: string, n: number, risk = 'high'): Receipt[] {
  let list: Receipt[] = [];
  for (let i = 0; i < n; i += 1) {
    const receipt = createReceipt(
      { issueKey, summary: 'Change ' + i + ' on ' + issueKey, riskLevel: risk, confidence: 0.8, reasons: ['reason ' + i] },
      { now, id },
    );
    list = appendReceipt(list, receipt, 50);
  }
  return list;
}

const roundTrip = (receipts: Receipt[]) => {
  const parsed = parseExportContent(exportReceiptsJson(receipts));
  assert.equal(parsed.ok, true);
  return verifyExport((parsed as { receipts: unknown[] }).receipts);
};

describe('offline export verification', () => {
  it('verifies a full issue export in newest-first order as one complete trail', () => {
    let stored = trail('ENG-1', 4);
    stored = replaceReceipt(stored, applyReview(stored[1], 'approved', { now, decidedBy: 'acct-1', note: 'ok' }));
    const report = roundTrip(newestFirst(stored));
    assert.equal(report.ok, true);
    assert.equal(report.partial, false);
    assert.deepEqual(report.problems, []);
    assert.equal(report.trails.length, 1);
    assert.equal(report.trails[0].complete, true);
    assert.equal(report.trails[0].linked, 3);
    assert.equal(report.trails[0].segments, 1);
  });

  it('includes a rejected receipt in the chain', () => {
    let stored = trail('ENG-2', 1);
    stored = appendReceipt(stored, createReceipt({ issueKey: 'ENG-2', summary: 'bad', riskLevel: 'high', confidence: 4, reasons: [] }, { now, id }), 50);
    assert.equal(stored[1].result, 'rejected');
    const report = roundTrip(stored);
    assert.equal(report.ok, true);
    assert.equal(report.trails[0].complete, true);
  });

  it('treats a filtered export as partial, not tampered', () => {
    const stored = trail('ENG-3', 5);
    const report = roundTrip([stored[4], stored[2], stored[0]]);
    assert.equal(report.ok, true);
    assert.equal(report.partial, true);
    assert.equal(report.trails[0].segments, 3);
    assert.equal(report.trails[0].startsAtGenesis, true);
    assert.equal(report.trails[0].complete, false);
    assert.match(report.message, /partial trail/);
  });

  it('treats a rotated trail (oldest receipts gone) as partial', () => {
    const stored = trail('ENG-4', 4).slice(2);
    const report = roundTrip(stored);
    assert.equal(report.ok, true);
    assert.equal(report.trails[0].startsAtGenesis, false);
    assert.equal(report.trails[0].segments, 1);
    assert.equal(report.partial, true);
  });

  it('separates a project export into one trail per issue', () => {
    const mixed = [...trail('ENG-5', 2), ...trail('ENG-6', 3)].reverse();
    const report = roundTrip(mixed);
    assert.equal(report.ok, true);
    assert.deepEqual(report.trails.map((t) => [t.issueKey, t.receipts, t.complete]), [['ENG-5', 2, true], ['ENG-6', 3, true]]);
  });

  it('catches an edited summary', () => {
    const stored = trail('ENG-7', 3);
    const edited = JSON.parse(exportReceiptsJson(stored));
    edited[1].input.summary = 'Something harmless';
    const report = verifyExport(edited);
    assert.equal(report.ok, false);
    assert.deepEqual(report.problems.map((p) => [p.kind, p.receiptId]), [['broken_hash', stored[1].receiptId]]);
  });

  it('catches an edited risk level even when the hash is recomputed, through the next link', () => {
    const stored = trail('ENG-8', 3);
    const edited = JSON.parse(exportReceiptsJson(stored));
    edited[0].event.riskLevel = 'low';
    edited[0].input.riskLevel = 'low';
    // forger recomputes receipt 0's own hash so its seal looks valid
        edited[0].integrity.hash = hashBody(edited[0], edited[0].integrity.prevHash);
    edited[0].integrity.reviewHash = undefined;
    delete edited[0].integrity.reviewHash;
    const report = verifyExport(edited);
    assert.equal(report.ok, false);
    // its review seal no longer matches, and receipt 1 no longer links to it
    assert.ok(report.problems.some((p) => p.kind === 'broken_review'));
    assert.equal(report.trails[0].segments, 2);
  });

  it('catches a forged approval and a stripped review', () => {
    const stored = trail('ENG-9', 2);
    const edited = JSON.parse(exportReceiptsJson(stored));
    edited[0].review = { status: 'approved', decidedBy: 'mallory', decidedAt: now() };
    delete edited[1].review;
    const report = verifyExport(edited);
    assert.equal(report.ok, false);
    assert.deepEqual(report.problems.map((p) => p.kind).sort(), ['broken_review', 'broken_review']);
  });

  it('catches a fork and a duplicated receipt', () => {
    const stored = trail('ENG-10', 2);
    const other = trail('ENG-10', 1);
    const report = verifyExport(JSON.parse(exportReceiptsJson([...stored, other[0], stored[1]])));
    assert.equal(report.ok, false);
    const kinds = report.problems.map((p) => p.kind).sort();
    assert.deepEqual(kinds, ['duplicate', 'fork']);
  });

  it('reports entries that are not receipts or fail the schema', () => {
    const stored = trail('ENG-11', 1);
    const report = verifyExport([42, { hello: 'world' }, { ...stored[0], extra: true }, stored[0]].map((x) => JSON.parse(JSON.stringify(x))));
    assert.equal(report.ok, false);
    assert.equal(report.invalid, 3);
    assert.deepEqual(report.problems.map((p) => p.kind), ['not_a_receipt', 'not_a_receipt', 'schema']);
  });

  it('says so when nothing can be verified', () => {
    assert.equal(verifyExport([]).ok, false);
    assert.match(verifyExport([]).message, /no receipts/);
    const unsealed = JSON.parse(exportReceiptsJson(trail('ENG-12', 1)));
    delete unsealed[0].integrity;
    const report = verifyExport(unsealed);
    assert.equal(report.ok, false);
    assert.equal(report.unsealed, 1);
    assert.match(report.message, /No sealed receipts/);
  });

  it('parses the file, a whole action response, and refuses CSV and junk', () => {
    const stored = trail('ENG-13', 2);
    const json = exportReceiptsJson(stored);
    assert.equal(parseExportContent('\uFEFF' + json).ok, true);
    const response = parseExportContent(JSON.stringify({ ok: true, format: 'json', content: json }));
    assert.equal(response.ok, true);
    assert.equal((response as { receipts: unknown[] }).receipts.length, 2);
    assert.equal(parseExportContent(JSON.stringify({ receipts: stored })).ok, true);
    const csv = parseExportContent(exportReceiptsCsv(stored));
    assert.equal(csv.ok, false);
    assert.equal((csv as { code: string }).code, 'csv_not_verifiable');
    const csvResponse = parseExportContent(JSON.stringify({ format: 'csv', content: exportReceiptsCsv(stored) }));
    assert.equal((csvResponse as { code: string }).code, 'csv_not_verifiable');
    assert.equal((parseExportContent('{not json') as { code: string }).code, 'invalid_json');
    assert.equal((parseExportContent('{"a":1}') as { code: string }).code, 'unrecognized_shape');
    assert.equal((parseExportContent('"text"') as { code: string }).code, 'unrecognized_shape');
  });

  it('caps the problem list but counts every problem', () => {
    const report = verifyExport(Array.from({ length: 250 }, () => 1));
    assert.equal(report.problems.length, 200);
    assert.match(report.message, /250 problem/);
  });

  it('formats a readable report', () => {
    const text = formatExportReport(roundTrip(trail('ENG-14', 2)));
    assert.match(text, /^OK\n/);
    assert.match(text, /ENG-14: 2 receipt\(s\), complete trail from genesis/);
    const edited = JSON.parse(exportReceiptsJson(trail('ENG-15', 1)));
    edited[0].input.summary = 'x';
    assert.match(formatExportReport(verifyExport(edited)), /^FAILED[\s\S]*\[broken_hash\] ENG-15/);
  });
});

describe('verify:export command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cr-verify-'));
  const good = join(dir, 'good.json');
  writeFileSync(good, exportReceiptsJson(trail('ENG-20', 2)));

  it('exits 0 for a verified file and 1 for an edited one', () => {
    assert.equal(runVerifyExport([good], () => '').code, 0);
    const bad = join(dir, 'bad.json');
    const edited = JSON.parse(readFileSync(good, 'utf8'));
    edited[0].timestamp = '2020-01-01T00:00:00.000Z';
    writeFileSync(bad, JSON.stringify(edited));
    const result = runVerifyExport([bad], () => '');
    assert.equal(result.code, 1);
    assert.match(result.out, /FAILED/);
  });

  it('prints JSON with --json, reads stdin, and exits 2 on unreadable input', () => {
    const json = runVerifyExport(['--json', good], () => '');
    assert.equal(JSON.parse(json.out).ok, true);
    assert.equal(runVerifyExport([], () => readFileSync(good, 'utf8')).code, 0);
    assert.equal(runVerifyExport([join(dir, 'missing.json')], () => '').code, 2);
    assert.equal(runVerifyExport(['a', 'b'], () => '').code, 2);
    const csv = runVerifyExport(['-'], () => 'receiptId,issueKey\n');
    assert.equal(csv.code, 2);
    assert.match(csv.out, /CSV/);
  });

  it('is wired as an npm script', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.equal(pkg.scripts['verify:export'], 'node --import tsx scripts/verify-export.ts');
  });
});

describe('verify:export CLI flags', () => {
  it('prints usage and exits 0 for --help and -h', () => {
    for (const args of [['--help'], ['-h'], ['--json', '--help']]) {
      const result = runVerifyExport(args, () => {
        throw new Error('should not read stdin');
      });
      assert.equal(result.code, 0);
      assert.match(result.out, /Usage: npm run verify:export/);
      assert.match(result.out, /--json/);
      assert.match(result.out, /-h, --help/);
    }
  });

  it('exits 2 with usage on unknown flags', () => {
    for (const flag of ['--unknown', '-x']) {
      const result = runVerifyExport([flag, 'file.json'], () => '');
      assert.equal(result.code, 2);
      assert.match(result.out, new RegExp(`Unknown option: ${flag}`));
      assert.match(result.out, /Usage: npm run verify:export/);
    }
  });
});

describe('exportReceipts and exportProjectReceipts verifyCommand integration', () => {
  it('returns verifyCommand on JSON exports, omits it on CSV, and round-trips through parseExportContent + verifyExport', async () => {
    let clock = Date.UTC(2026, 11, 17, 18, 0, 0);
    const app = createActions({
      store: memoryStore(),
      postComment: async () => ({ ok: true }),
      hasProjectPermission: async () => true,
      now: () => (clock += 1_000),
      log: () => undefined,
    });
    await app.recordChange({
      issueKey: 'AUD-1',
      summary: 'Rotate webhook signing key',
      riskLevel: 'high',
      confidence: 0.9,
      reasons: 'Quarterly rotation',
    });
    await app.recordChange({
      issueKey: 'AUD-2',
      summary: 'Tighten ingress rule',
      riskLevel: 'medium',
      confidence: 0.85,
      reasons: 'Least privilege',
    });

    const issueJson = await app.exportReceipts({ issueKey: 'AUD-1', format: 'json' });
    assert.equal(issueJson.ok, true);
    assert.equal(issueJson.verifyCommand, 'npm run verify:export -- change-receipts-AUD-1.json');
    assert.match(String(issueJson.message), /npm run verify:export -- change-receipts-AUD-1.json/);
    const parsedIssue = parseExportContent(JSON.stringify(issueJson));
    assert.equal(parsedIssue.ok, true);
    const issueReport = verifyExport((parsedIssue as { receipts: unknown[] }).receipts);
    assert.equal(issueReport.ok, true);
    assert.equal(issueReport.trails[0].complete, true);

    const issueCsv = await app.exportReceipts({ issueKey: 'AUD-1', format: 'csv' });
    assert.equal(issueCsv.ok, true);
    assert.equal('verifyCommand' in issueCsv, false);
    assert.doesNotMatch(String(issueCsv.message), /verify:export/);

    const projJson = await app.exportProjectReceipts({ projectKey: 'AUD', format: 'json' });
    assert.equal(projJson.ok, true);
    assert.equal(projJson.verifyCommand, 'npm run verify:export -- change-receipts-AUD.json');
    assert.match(String(projJson.message), /npm run verify:export -- change-receipts-AUD.json/);
    const parsedProj = parseExportContent(JSON.stringify(projJson));
    assert.equal(parsedProj.ok, true);
    const projReport = verifyExport((parsedProj as { receipts: unknown[] }).receipts);
    assert.equal(projReport.ok, true);
    assert.equal(projReport.trails.length, 2);
    assert.ok(projReport.trails.every((t) => t.complete));

    const projCsv = await app.exportProjectReceipts({ projectKey: 'AUD', format: 'csv' });
    assert.equal(projCsv.ok, true);
    assert.equal('verifyCommand' in projCsv, false);
    assert.doesNotMatch(String(projCsv.message), /verify:export/);
  });
});
