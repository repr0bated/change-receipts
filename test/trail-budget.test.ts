import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { MAX_RECEIPTS_PER_ISSUE, MAX_TRAIL_BYTES } from '../src/core/constants.js';
import { verifyChain } from '../src/core/integrity.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';
import { fitTrail, jsonBytes, rotationMessage, rotationOf, trailUsage } from '../src/core/trail-budget.js';
import type { Receipt } from '../src/generated/types.js';

function fakeReceipt(id: string, padding: number, status?: string): Receipt {
  return {
    receiptId: id,
    schemaVersion: 'change-proposal/v1',
    timestamp: '2026-12-07T11:00:00.000Z',
    result: 'accepted',
    input: { pad: 'x'.repeat(padding) },
    ...(status ? { review: { status } } : {}),
  } as unknown as Receipt;
}

function setup(store: KeyValueStore, options: { maxTrailBytes?: number; logs?: string[] } = {}) {
  let clock = 1_000_000;
  const comments: string[] = [];
  const app = createActions({
    store,
    postComment: async (_key, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    // Step past the rate window each call so the budget, not the rate limit, is what is tested.
    now: () => (clock += 11 * 60 * 1000),
    maxTrailBytes: options.maxTrailBytes,
    log: (_level, entry) => options.logs?.push(entry.event),
  });
  return { app, comments };
}

function bigProposal(n: number, riskLevel = 'low') {
  return {
    issueKey: 'ENG-9',
    summary: `Change ${n}`,
    description: `${n} `.padEnd(3000, 'd'),
    riskLevel,
    confidence: 0.6,
    reasons: `reason ${n}`,
  };
}

describe('fitTrail', () => {
  it('leaves a trail under budget untouched and measures it exactly', () => {
    const trail = [fakeReceipt('a', 10), fakeReceipt('b', 10)];
    const fit = fitTrail(trail, { maxBytes: 10_000 });
    assert.equal(fit.receipts, trail);
    assert.equal(fit.dropped.length, 0);
    assert.equal(fit.bytes, jsonBytes(trail));
    assert.equal(fit.overBudget, false);
  });

  it('drops the oldest receipts until the trail fits', () => {
    const trail = ['a', 'b', 'c', 'd'].map((id) => fakeReceipt(id, 1000));
    const one = jsonBytes(trail[0]);
    const fit = fitTrail(trail, { maxBytes: one * 2 + 3 });
    assert.deepEqual(fit.receipts.map((r) => r.receiptId), ['c', 'd']);
    assert.deepEqual(fit.dropped.map((r) => r.receiptId), ['a', 'b']);
    assert.equal(fit.bytes, jsonBytes(fit.receipts));
    assert.ok(fit.bytes <= fit.maxBytes);
  });

  it('counts UTF-8 bytes, not characters', () => {
    const ascii = fakeReceipt('a', 0);
    (ascii.input as Record<string, unknown>).pad = 'é'.repeat(500);
    assert.equal(jsonBytes(ascii), JSON.stringify(ascii).length + 500);
  });

  it('always keeps the newest receipt, even when it alone is over budget', () => {
    const trail = [fakeReceipt('a', 100), fakeReceipt('b', 5000)];
    const fit = fitTrail(trail, { maxBytes: 1000 });
    assert.deepEqual(fit.receipts.map((r) => r.receiptId), ['b']);
    assert.equal(fit.overBudget, true);
  });

  it('never drops the protected receipt or anything after it', () => {
    const trail = ['a', 'b', 'c'].map((id) => fakeReceipt(id, 1000));
    const fit = fitTrail(trail, { maxBytes: 500, protectId: 'b' });
    assert.deepEqual(fit.receipts.map((r) => r.receiptId), ['b', 'c']);
    assert.equal(fit.overBudget, true);
  });

  it('default budget stays under the Forge KVS value limits', () => {
    assert.ok(MAX_TRAIL_BYTES <= 128_000 && MAX_TRAIL_BYTES <= 240 * 1024);
  });
});

describe('rotation reporting', () => {
  it('counts pending receipts that left storage and explains it', () => {
    const rotation = rotationOf([fakeReceipt('a', 1, 'pending'), fakeReceipt('b', 1, 'approved')]);
    assert.deepEqual(rotation, { rotatedOut: 2, rotatedPending: 1, rotatedIds: ['a', 'b'] });
    const message = rotationMessage('ENG-9', rotation)!;
    assert.match(message, /2 older receipts were rotated out/);
    assert.match(message, /Jira comments remain/);
    assert.match(message, /1 of them was still pending/);
    assert.equal(rotationMessage('ENG-9', rotationOf([])), undefined);
  });

  it('reports usage as a percent of the budget', () => {
    assert.deepEqual(trailUsage([], 1000), { bytes: 0, maxBytes: 1000, percent: 0 });
    const usage = trailUsage([fakeReceipt('a', 400)], 1000);
    assert.equal(usage.bytes, jsonBytes([fakeReceipt('a', 400)]));
    assert.equal(usage.percent, Math.round(usage.bytes / 10));
  });
});

describe('record-change within the per-issue byte budget', () => {
  it('without the budget, a verbose trail would outgrow one KVS value (control)', async () => {
    const store = memoryStore();
    const { app } = setup(store, { maxTrailBytes: Number.MAX_SAFE_INTEGER });
    for (let n = 1; n <= MAX_RECEIPTS_PER_ISSUE; n += 1) {
      await app.recordChange(bigProposal(n));
    }
    assert.ok(jsonBytes(await store.get('receipts:ENG-9')) > 240 * 1024, 'would exceed the 240 KiB KVS value limit');
  });

  it('keeps the stored trail under the default budget, with an intact (truncated) chain', async () => {
    const store = memoryStore();
    const logs: string[] = [];
    const { app, comments } = setup(store, { logs });
    let last: Record<string, unknown> = {};
    for (let n = 1; n <= MAX_RECEIPTS_PER_ISSUE; n += 1) {
      last = await app.recordChange(bigProposal(n));
      assert.equal(last.storageWritten, true);
      assert.ok(jsonBytes(await store.get('receipts:ENG-9')) <= MAX_TRAIL_BYTES);
    }
    const stored = (await store.get('receipts:ENG-9')) as Receipt[];
    assert.ok(stored.length < MAX_RECEIPTS_PER_ISSUE);
    assert.equal(stored.at(-1)?.receiptId, (last.receipt as Receipt).receiptId, 'newest receipt kept');
    const report = verifyChain(stored);
    assert.equal(report.ok, true, JSON.stringify(report.issues));
    assert.equal(report.truncated, true);
    assert.equal(last.rotatedOut, 1);
    assert.match(String(last.message), /rotated out of this app's storage for ENG-9/);
    assert.equal(comments.length, MAX_RECEIPTS_PER_ISSUE, 'every receipt still got its Jira comment');
    assert.ok(logs.includes('receipts_rotated'));
    const listed = await app.listReceipts({ issueKey: 'ENG-9' });
    const storage = listed.storage as { stored: number; percent: number; maxReceipts: number };
    assert.equal(storage.stored, stored.length);
    assert.equal(storage.maxReceipts, MAX_RECEIPTS_PER_ISSUE);
    assert.ok(storage.percent <= 100);
  });

  it('reports pending receipts that rotated out', async () => {
    const store = memoryStore();
    const { app } = setup(store, { maxTrailBytes: 9000 });
    const first = await app.recordChange(bigProposal(1, 'high'));
    assert.equal(first.rotatedOut, 0);
    const second = await app.recordChange(bigProposal(2, 'low'));
    assert.equal(second.rotatedOut, 1);
    assert.equal(second.rotatedPending, 1);
    assert.match(String(second.rotationMessage), /still pending and can no longer be decided/);
  });

  it('reports nothing rotated on a small trail', async () => {
    const store = memoryStore();
    const { app } = setup(store);
    const result = await app.recordChange(bigProposal(1));
    assert.equal(result.rotatedOut, 0);
    assert.equal(result.rotationMessage, null);
  });

  it('count cap rotation is reported too', async () => {
    const store = memoryStore();
    const { app } = setup(store, { maxTrailBytes: Number.MAX_SAFE_INTEGER });
    let last: Record<string, unknown> = {};
    for (let n = 1; n <= MAX_RECEIPTS_PER_ISSUE + 1; n += 1) {
      last = await app.recordChange({ ...bigProposal(n), description: undefined });
    }
    assert.equal(last.rotatedOut, 1);
    assert.equal(((await store.get('receipts:ENG-9')) as Receipt[]).length, MAX_RECEIPTS_PER_ISSUE);
  });
});

describe('decide-receipt within the byte budget', () => {
  it('trims older receipts after a long review note but keeps the decided receipt', async () => {
    const store = memoryStore();
    const { app: recorder } = setup(store);
    const ids: string[] = [];
    for (let n = 1; n <= 3; n += 1) {
      const result = await recorder.recordChange(bigProposal(n, 'high'));
      ids.push((result.receipt as Receipt).receiptId);
    }
    const before = (await store.get('receipts:ENG-9')) as Receipt[];
    // A budget just above the current trail, so the review note forces a trim.
    const budget = jsonBytes(before) + 100;
    const { app } = setup(store, { maxTrailBytes: budget });
    const decided = await app.decideReceipt({
      issueKey: 'ENG-9',
      receiptId: ids[2]!,
      status: 'approved',
      decidedBy: 'acct-1',
      note: 'n'.repeat(500),
    });
    assert.equal(decided.ok, true, JSON.stringify(decided.errors));
    const after = (await store.get('receipts:ENG-9')) as Receipt[];
    assert.ok(after.length < before.length, 'something rotated');
    assert.ok(jsonBytes(after) <= budget);
    assert.ok(after.some((r) => r.receiptId === ids[2]), 'decided receipt kept');
    assert.equal(Number(decided.rotatedOut), before.length - after.length);
    assert.equal(verifyChain(after).ok, true);
  });
});
