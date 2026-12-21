import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Receipt } from '../src/generated/types.js';
import { exportReceiptsCsv } from '../src/core/export.js';
import { sanitizeCursor, scanProjectReceipts } from '../src/core/project-scan.js';
import { memoryStore } from '../src/core/storage.js';

function receipt(issueKey: string, index: number, overrides: Partial<Receipt> = {}): Receipt {
  const minute = String(index % 60).padStart(2, '0');
  const hour = String(Math.floor(index / 60) % 24).padStart(2, '0');
  return {
    receiptId: `r-${issueKey}-${index}`,
    schemaVersion: 'change-proposal/v1',
    result: 'accepted',
    timestamp: `2026-12-05T${hour}:${minute}:00.000Z`,
    input: { issueKey, summary: `Change ${index} on ${issueKey}`, riskLevel: index % 2 ? 'low' : 'high', confidence: 0.5, reasons: ['r'] },
    event: { riskLevel: index % 2 ? 'low' : 'high', confidence: 0.5, reasons: ['r'] },
    ...overrides,
  } as Receipt;
}

function seedProject(issues: number, perIssue = 1, extra: Record<string, unknown> = {}) {
  const seed: Record<string, unknown> = { ...extra };
  let counter = 0;
  for (let issue = 1; issue <= issues; issue += 1) {
    const key = `ENG-${issue}`;
    seed[`receipts:${key}`] = Array.from({ length: perIssue }, () => receipt(key, (counter += 1)));
  }
  return seed;
}

describe('memoryStore.queryPrefixPage', () => {
  it('pages by key order with an exclusive cursor and stops at the end', async () => {
    const store = memoryStore({ 'receipts:A-1': 1, 'receipts:A-2': 2, 'receipts:A-3': 3, 'receipts:B-1': 4 });
    const first = await store.queryPrefixPage('receipts:A-', { limit: 2 });
    assert.deepEqual(first.results.map((pair) => pair.key), ['receipts:A-1', 'receipts:A-2']);
    assert.equal(first.nextCursor, 'receipts:A-2');
    const second = await store.queryPrefixPage('receipts:A-', { limit: 2, cursor: first.nextCursor });
    assert.deepEqual(second.results.map((pair) => pair.key), ['receipts:A-3']);
    assert.equal(second.nextCursor, undefined);
  });
});

describe('scanProjectReceipts', () => {
  it('walks every page with the cursor and reports a complete scan', async () => {
    const store = memoryStore(seedProject(7, 2));
    const scan = await scanProjectReceipts(store, 'ENG', { limits: { pageSize: 3 } });
    assert.equal(scan.issueKeys.length, 7);
    assert.equal(scan.receipts.length, 14);
    assert.equal(scan.pages, 3);
    assert.equal(scan.truncated, false);
    assert.deepEqual(scan.truncatedReasons, []);
    assert.equal(scan.nextCursor, undefined);
    assert.match(scan.message, /Complete/);
    assert.ok(scan.receipts[0]!.timestamp >= scan.receipts[1]!.timestamp, 'newest first');
  });

  it('does not read other projects that share a key prefix', async () => {
    const store = memoryStore({ ...seedProject(2), 'receipts:ENGX-1': [receipt('ENGX-1', 1)] });
    const scan = await scanProjectReceipts(store, 'ENG');
    assert.deepEqual(scan.issueKeys.sort(), ['ENG-1', 'ENG-2']);
  });

  it('stops at the issue cap, flags truncation, and resumes exactly with nextCursor', async () => {
    const store = memoryStore(seedProject(12));
    const limits = { maxIssues: 5, pageSize: 4 };
    const seen: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    do {
      const scan = await scanProjectReceipts(store, 'ENG', { cursor, limits });
      calls += 1;
      seen.push(...scan.issueKeys);
      assert.ok(scan.issueKeys.length <= 5);
      if (scan.nextCursor) {
        assert.equal(scan.truncated, true);
        assert.deepEqual(scan.truncatedReasons, ['issues']);
        assert.match(scan.message, /5-issue cap/);
        assert.match(scan.message, /returned cursor/);
      }
      cursor = scan.nextCursor;
    } while (cursor && calls < 10);
    assert.equal(calls, 3);
    assert.equal(new Set(seen).size, 12, 'no issue skipped or repeated across batches');
  });

  it('caps returned receipts newest first and says how many matched', async () => {
    const store = memoryStore(seedProject(3, 4));
    const scan = await scanProjectReceipts(store, 'ENG', { limits: { maxReceipts: 5 } });
    assert.equal(scan.receipts.length, 5);
    assert.equal(scan.matched, 12);
    assert.equal(scan.truncated, true);
    assert.deepEqual(scan.truncatedReasons, ['receipts']);
    assert.equal(scan.nextCursor, undefined);
    assert.match(scan.message, /newest 5 of 12/);
    const newest = [...scan.receipts].map((item) => item.timestamp);
    assert.deepEqual(newest, [...newest].sort().reverse());
  });

  it('enforces a hard page cap even when pages hold no issue keys', async () => {
    const junk: Record<string, unknown> = {};
    for (let index = 0; index < 30; index += 1) {
      junk[`receipts:ENG-x${String(index).padStart(2, '0')}`] = [];
    }
    const store = memoryStore(junk);
    const scan = await scanProjectReceipts(store, 'ENG', { limits: { maxPages: 2, pageSize: 5 } });
    assert.equal(store.queryCalls, 2);
    assert.equal(scan.truncated, true);
    assert.deepEqual(scan.truncatedReasons, ['pages']);
    assert.ok(scan.nextCursor);
  });

  it('applies filters before the receipt cap', async () => {
    const store = memoryStore(seedProject(4, 3));
    const scan = await scanProjectReceipts(store, 'ENG', { filter: { riskLevel: 'high' }, limits: { maxReceipts: 100 } });
    assert.ok(scan.receipts.length > 0);
    assert.ok(scan.receipts.every((item) => (item.event as { riskLevel: string }).riskLevel === 'high'));
    assert.equal(scan.matched, scan.receipts.length);
    assert.equal(scan.scanned, 12);
  });

  it('clamps bad limits and ignores junk cursors', async () => {
    assert.equal(sanitizeCursor('   '), undefined);
    assert.equal(sanitizeCursor(42), undefined);
    assert.equal(sanitizeCursor('x'.repeat(2001)), undefined);
    const store = memoryStore(seedProject(3));
    const scan = await scanProjectReceipts(store, 'ENG', { limits: { pageSize: 0, maxIssues: Number.NaN } });
    assert.equal(scan.issueKeys.length, 3);
    assert.equal(scan.truncated, false);
  });

  it('feeds the shared CSV exporter with one row per scanned receipt', async () => {
    const store = memoryStore(seedProject(3, 2));
    const scan = await scanProjectReceipts(store, 'ENG');
    const lines = exportReceiptsCsv(scan.receipts).trim().split('\n');
    assert.equal(lines.length, 1 + 6);
    assert.match(lines[0]!, /^receiptId,issueKey,/);
  });
});
