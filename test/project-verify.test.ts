import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Receipt } from '../src/generated/types.js';
import { createActions } from '../src/app.js';
import { sealReceipt } from '../src/core/integrity.js';
import { verifyProjectChains } from '../src/core/project-verify.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';

function receipt(issueKey: string, index: number): Receipt {
  return {
    receiptId: `r-${issueKey}-${index}`,
    schemaVersion: 'change-proposal/v1',
    result: 'accepted',
    timestamp: `2026-12-05T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
    input: { issueKey, summary: `Change ${index}`, riskLevel: 'low', confidence: 0.5, reasons: ['r'] },
    event: { riskLevel: 'low', confidence: 0.5, reasons: ['r'] },
    // createReceipt always gives an accepted receipt a review; verify requires it since 2.29.0.
    review: { status: 'not_required' },
  } as Receipt;
}

function sealedChain(issueKey: string, count: number): Receipt[] {
  const chain: Receipt[] = [];
  let prev: string | undefined;
  for (let index = 1; index <= count; index += 1) {
    const sealed = sealReceipt(receipt(issueKey, index), prev);
    chain.push(sealed);
    prev = (sealed as Receipt & { integrity: { hash: string } }).integrity.hash;
  }
  return chain;
}

function seed(issues: number, perIssue = 2): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let issue = 1; issue <= issues; issue += 1) {
    out[`receipts:ENG-${issue}`] = sealedChain(`ENG-${issue}`, perIssue);
  }
  return out;
}

function tamper(store: Record<string, unknown>, key: string): void {
  const list = store[key] as Receipt[];
  list[0] = { ...list[0]!, input: { ...(list[0]!.input as object), summary: 'edited after the fact' } } as Receipt;
}

function countingWrites(store: KeyValueStore) {
  let writes = 0;
  const set = store.set.bind(store);
  store.set = async (key: string, value: unknown) => {
    writes += 1;
    return set(key, value);
  };
  return { store, writes: () => writes };
}

describe('verifyProjectChains', () => {
  it('verifies every issue in a complete scan and never writes', async () => {
    const { store, writes } = countingWrites(memoryStore(seed(4, 3)));
    const report = await verifyProjectChains(store, 'ENG');
    assert.equal(report.ok, true);
    assert.equal(report.issuesChecked, 4);
    assert.equal(report.issuesOk, 4);
    assert.equal(report.issuesBroken, 0);
    assert.equal(report.receiptsChecked, 12);
    assert.equal(report.sealed, 12);
    assert.equal(report.truncated, false);
    assert.equal(report.nextCursor, null);
    assert.match(report.message, /Checked 12 receipts across 4 issues in ENG\. All hash chains are consistent/);
    assert.equal(writes(), 0);
  });

  it('names the tampered issues and the first broken receipt', async () => {
    const data = seed(3);
    tamper(data, 'receipts:ENG-2');
    const report = await verifyProjectChains(memoryStore(data), 'ENG');
    assert.equal(report.ok, false);
    assert.equal(report.issuesBroken, 1);
    assert.equal(report.issuesOk, 2);
    assert.equal(report.broken.length, 1);
    assert.equal(report.broken[0]!.issueKey, 'ENG-2');
    assert.equal(report.broken[0]!.firstReceiptId, 'r-ENG-2-1');
    assert.ok(report.broken[0]!.kinds.includes('broken_hash'));
    assert.match(report.message, /failed on 1 issue: ENG-2\./);
  });

  it('caps the listed failures but still counts all of them', async () => {
    const data = seed(5);
    for (let issue = 1; issue <= 5; issue += 1) tamper(data, `receipts:ENG-${issue}`);
    const report = await verifyProjectChains(memoryStore(data), 'ENG', { maxListed: 2 });
    assert.equal(report.issuesBroken, 5);
    assert.equal(report.broken.length, 2);
    assert.equal(report.brokenListTruncated, true);
    assert.match(report.message, /and 3 more/);
  });

  it('reports unsealed legacy receipts and rotated history without failing', async () => {
    const rotated = sealedChain('ENG-2', 3).slice(1);
    const data = { 'receipts:ENG-1': [receipt('ENG-1', 1)], 'receipts:ENG-2': rotated };
    const report = await verifyProjectChains(memoryStore(data), 'ENG');
    assert.equal(report.ok, true);
    assert.equal(report.unsealed, 1);
    assert.deepEqual(report.unsealedIssueKeys, ['ENG-1']);
    assert.equal(report.issuesWithRotatedHistory, 1);
    assert.match(report.message, /1 legacy receipt is unsealed/);
    assert.match(report.message, /rotated out/);
  });

  it('stops at the issue cap, flags partial, and resumes with nextCursor without gaps', async () => {
    const data = seed(7);
    tamper(data, 'receipts:ENG-6');
    const store = memoryStore(data);
    const seen: number[] = [];
    const brokenKeys: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    do {
      const report = await verifyProjectChains(store, 'ENG', { cursor, limits: { maxIssues: 3, pageSize: 2 } });
      calls += 1;
      seen.push(report.issuesChecked);
      brokenKeys.push(...report.broken.map((item) => item.issueKey));
      if (report.nextCursor) {
        assert.equal(report.truncated, true);
        assert.deepEqual(report.truncatedReasons, ['issues']);
        assert.match(report.message, /Partial: more issues exist.*returned cursor/);
      } else {
        assert.equal(report.truncated, false);
      }
      cursor = report.nextCursor ?? undefined;
    } while (cursor && calls < 10);
    assert.deepEqual(seen, [3, 3, 1]);
    assert.deepEqual(brokenKeys, ['ENG-6']);
  });

  it('ignores the display receipt cap: every scanned receipt is verified', async () => {
    const report = await verifyProjectChains(memoryStore(seed(3, 4)), 'ENG', { limits: { maxReceipts: 2 } });
    assert.equal(report.receiptsChecked, 12);
    assert.equal(report.truncated, false);
    assert.deepEqual(report.truncatedReasons, []);
  });

  it('handles a project with no receipts and other projects sharing a prefix', async () => {
    const data = { 'receipts:ENGX-1': sealedChain('ENGX-1', 1) };
    const report = await verifyProjectChains(memoryStore(data), 'ENG');
    assert.equal(report.ok, true);
    assert.equal(report.issuesChecked, 0);
    assert.match(report.message, /No stored receipts found for ENG/);
  });
});

describe('verify-receipts action, project scope', () => {
  function app(data: Record<string, unknown>) {
    return createActions({
      store: memoryStore(data),
      postComment: async () => ({ ok: true }),
      now: () => 1_000_000,
      log: () => undefined,
      scanLimits: { maxIssues: 2, pageSize: 2 },
    });
  }

  it('checks the whole project when only projectKey is sent, even with an issue in context', async () => {
    const data = seed(3);
    tamper(data, 'receipts:ENG-1');
    const result = await app(data).verifyReceipts({
      projectKey: 'eng',
      context: { jira: { issueKey: 'ENG-3', projectKey: 'ENG' } },
    });
    assert.equal(result.scope, 'project');
    assert.equal(result.projectKey, 'ENG');
    assert.equal(result.ok, false);
    assert.equal(result.issuesChecked, 2);
    assert.equal(result.truncated, true);
    assert.equal(typeof result.nextCursor, 'string');
    const next = await app(data).verifyReceipts({ projectKey: 'ENG', cursor: result.nextCursor });
    assert.equal(next.ok, true);
    assert.equal(next.issuesChecked, 1);
    assert.equal(next.nextCursor, null);
  });

  it('keeps issue scope when issueKey is sent, and when neither key is sent it uses the issue in view', async () => {
    const data = seed(2);
    const withBoth = await app(data).verifyReceipts({ issueKey: 'ENG-1', projectKey: 'ENG' });
    assert.equal(withBoth.scope, 'issue');
    assert.equal(withBoth.issueKey, 'ENG-1');
    const fromContext = await app(data).verifyReceipts({ context: { jira: { issueKey: 'ENG-2' } } });
    assert.equal(fromContext.scope, 'issue');
    assert.equal(fromContext.issueKey, 'ENG-2');
    assert.equal(fromContext.ok, true);
  });

  it('rejects a malformed projectKey with a clear error instead of guessing', async () => {
    const result = await app(seed(1)).verifyReceipts({ projectKey: 'not a key!' });
    assert.equal(result.ok, false);
    assert.equal(result.scope, 'project');
    assert.match(String((result.errors as string[])[0]), /projectKey must be a Jira project key/);
    const none = await app(seed(1)).verifyReceipts({});
    assert.match(String((none.errors as string[])[0]), /or pass projectKey alone/i);
  });

  it('works end to end on receipts recorded through record-change', async () => {
    const store = memoryStore();
    const actions = createActions({ store, postComment: async () => ({ ok: true }), now: () => 1_000_000, log: () => undefined });
    for (const key of ['OPS-1', 'OPS-2']) {
      await actions.recordChange({ issueKey: key, summary: `Change on ${key}`, riskLevel: 'low', confidence: 0.9, reasons: 'ok' });
      await actions.recordChange({ issueKey: key, summary: `Second on ${key}`, riskLevel: 'high', confidence: 0.7, reasons: 'risky' });
    }
    const result = await actions.verifyProjectReceipts({ projectKey: 'OPS' });
    assert.equal(result.ok, true);
    assert.equal(result.issuesChecked, 2);
    assert.equal(result.receiptsChecked, 4);
    assert.equal(result.sealed, 4);
  });
});
