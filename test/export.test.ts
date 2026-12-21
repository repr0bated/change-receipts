import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exportFilename, exportReceiptsCsv, exportReceiptsJson, offlineVerifyCommand, receiptToRow } from '../src/core/export.js';
import { appendReceipt, createReceipt } from '../src/core/receipt.js';

const now = () => '2026-12-05T08:00:00.000Z';
const receipt = appendReceipt(
  [],
  createReceipt(
    {
      issueKey: 'ENG-42',
      summary: 'Rotate, then "quote" the token',
      riskLevel: 'high',
      confidence: 0.8,
      reasons: ['The token is shared'],
    },
    { now, id: () => 'exp-1' },
  ),
  50,
)[0];

describe('exportReceiptsJson', () => {
  it('serializes receipts as pretty JSON', () => {
    const json = exportReceiptsJson([receipt]);
    const parsed = JSON.parse(json);
    assert.equal(parsed[0].receiptId, 'exp-1');
    assert.equal(parsed[0].integrity.hash.length, 64);
  });
});

describe('exportReceiptsCsv', () => {
  it('escapes commas and quotes in summary', () => {
    const csv = exportReceiptsCsv([receipt]);
    assert.match(csv, /^receiptId,issueKey,timestamp,result,riskLevel/);
    assert.match(csv, /"Rotate, then ""quote"" the token"/);
    assert.match(csv, /ENG-42/);
    assert.equal(receiptToRow(receipt).riskLevel, 'high');
    assert.equal(receiptToRow(receipt).reviewNote, '');
  });

  it('includes reviewNote column in CSV export and escapes commas and quotes', () => {
    const decided = {
      ...receipt,
      review: {
        status: 'approved' as const,
        decidedBy: 'acct-reviewer',
        decidedAt: '2026-12-05T09:00:00.000Z',
        note: 'Verified rollback, "ready" for deploy',
      },
    };
    const row = receiptToRow(decided);
    assert.equal(row.reviewNote, 'Verified rollback, "ready" for deploy');
    const csv = exportReceiptsCsv([decided]);
    const header = csv.split('\n')[0];
    assert.match(header, /,decidedBy,decidedAt,reviewNote,errors,hash$/);
    assert.match(csv, /"Verified rollback, ""ready"" for deploy"/);
  });
});

describe('exportFilename', () => {
  it('builds a safe filename', () => {
    assert.equal(exportFilename('ENG-42', 'csv'), 'change-receipts-ENG-42.csv');
  });
});

describe('offlineVerifyCommand', () => {
  it('builds the offline verify command for an export filename', () => {
    assert.equal(
      offlineVerifyCommand(exportFilename('ENG-42', 'json')),
      'npm run verify:export -- change-receipts-ENG-42.json',
    );
    assert.equal(
      offlineVerifyCommand(exportFilename('ENG', 'json')),
      'npm run verify:export -- change-receipts-ENG.json',
    );
  });

  it('sanitizes shell-unsafe characters, leading dashes, and blank input', () => {
    assert.equal(
      offlineVerifyCommand('bad; rm -rf / $(x).json'),
      'npm run verify:export -- bad__rm_-rf_____x_.json',
    );
    assert.equal(offlineVerifyCommand('--flag.json'), 'npm run verify:export -- flag.json');
    assert.equal(offlineVerifyCommand('   '), 'npm run verify:export -- export.json');
  });
});
