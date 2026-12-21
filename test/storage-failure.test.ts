/**
 * Storage failures (2.28.0). Before 2.28.0, when the Forge KVS write of an issue's receipt trail
 * failed, record-change still posted a Jira comment saying "Review: pending — approve or decline
 * this in the Change Receipts issue panel" for a receipt that was never stored (so nobody could
 * ever decide it), used up a rate slot, and every retry added another orphan comment. A failed
 * KVS read threw a bare error with no code. An identical retry at the rate limit was told
 * "rate limited" instead of getting the existing receipt, although a duplicate writes nothing.
 *
 * Now: a failed read or write returns `code: storage_unavailable`, `retryable: true`,
 * `storageWritten: false`, `commentWritten: false`, posts no comment, and uses no rate slot;
 * decide-receipt does the same and the receipt stays pending; duplicates are answered before
 * the rate limit.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { createActions, storageUnavailableResponse } from '../src/app.js';
import { storageKeyForRate } from '../src/core/limits.js';
import { storageKeyForIssue } from '../src/core/receipt.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';
import { decisionOutcome } from '../src/frontend/shared.js';
import type { Receipt } from '../src/generated/types.js';

const ISSUE = 'ENG-9';
const REVIEWER = '712020:reviewer';
const proposal = { issueKey: ISSUE, summary: 'Rotate the signing key', riskLevel: 'high', confidence: 0.8, reasons: 'Key is old' };

type Faults = { failSet?: (key: string) => boolean; failGet?: (key: string) => boolean };

function setup(faults: Faults = {}) {
  const base = memoryStore();
  const store: KeyValueStore = {
    get: async (key) => {
      if (faults.failGet?.(key)) throw new Error('KVS read timed out');
      return base.get(key);
    },
    set: async (key, value) => {
      if (faults.failSet?.(key)) throw new Error('KVS write failed');
      return base.set(key, value);
    },
    delete: (key) => base.delete!(key),
    setIfAbsent: base.setIfAbsent ? (key, value, ttl) => base.setIfAbsent!(key, value, ttl) : undefined,
    queryPrefixPage: (prefix, page) => base.queryPrefixPage(prefix, page),
  };
  const comments: string[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-15T17:00:00Z'),
    log: (_level, entry) => logs.push(entry as Record<string, unknown>),
  });
  return { app, base, comments, logs, faults };
}

function assertNothingHappened(result: Record<string, unknown>, phase: 'read' | 'write') {
  assert.equal(result.ok, false);
  assert.equal(result.code, 'storage_unavailable');
  assert.equal(result.retryable, true);
  assert.equal(result.storagePhase, phase);
  assert.equal(result.storageWritten, false);
  assert.equal(result.commentWritten, false);
  assert.match(String(result.message), /Nothing was stored, no comment was posted, and nothing is waiting for review/);
  assert.equal(result.message, (result.errors as string[])[0]);
}

describe('record-change when the KVS write fails', () => {
  it('posts no comment, stores nothing, and returns storage_unavailable', async () => {
    const { app, base, comments, logs } = setup({ failSet: (key) => key.startsWith('receipts:') });
    const result = await app.recordChange(proposal);
    assertNothingHappened(result, 'write');
    assert.equal(comments.length, 0, 'no orphan "pending" comment for an unstored receipt');
    assert.equal(await base.get(storageKeyForIssue(ISSUE)), undefined);
    assert.match(String(result.message), /could not save the receipt trail for ENG-9 \(KVS write failed\)/);
    assert.doesNotMatch(String(result.message), /approve or decline/);
    assert.ok(logs.some((entry) => entry.event === 'storage_write_failed'));
  });

  it('uses no rate slot, so retries are not locked out by failures', async () => {
    const { app, base } = setup({ failSet: (key) => key.startsWith('receipts:') });
    for (let i = 0; i < 12; i += 1) {
      const result = await app.recordChange({ ...proposal, summary: `Attempt ${i}` });
      assert.equal(result.code, 'storage_unavailable');
      assert.equal(result.rateLimited, undefined);
    }
    assert.equal(await base.get(storageKeyForRate(ISSUE)), undefined);
  });

  it('a retry after the store recovers records exactly one receipt and one comment', async () => {
    const env = setup({ failSet: (key) => key.startsWith('receipts:') });
    await env.app.recordChange(proposal);
    env.faults.failSet = undefined;
    const retry = await env.app.recordChange(proposal);
    assert.equal(retry.ok, true);
    assert.equal(retry.storageWritten, true);
    assert.equal(retry.commentWritten, true);
    assert.equal(retry.deduplicated, false);
    assert.equal(env.comments.length, 1);
    assert.equal(((await env.base.get(storageKeyForIssue(ISSUE))) as Receipt[]).length, 1);
    assert.equal((retry.rateLimit as { used: number }).used, 1);
  });

  it('a failed rate-stamp write after a stored receipt still succeeds (receipt and comment kept)', async () => {
    const { app, comments, logs } = setup({ failSet: (key) => key.startsWith('rate:') });
    const result = await app.recordChange(proposal);
    assert.equal(result.ok, true);
    assert.equal(result.storageWritten, true);
    assert.equal(comments.length, 1);
    assert.ok(logs.some((entry) => entry.event === 'rate_write_failed'));
  });
});

describe('record-change when a KVS read fails', () => {
  for (const [label, prefix] of [
    ['receipt trail', 'receipts:'],
    ['rate window', 'rate:'],
    ['risk policy', 'policy:'],
  ] as const) {
    it(`${label} read failure → storage_unavailable, no throw, no comment`, async () => {
      const { app, comments } = setup({ failGet: (key) => key.startsWith(prefix) });
      const result = await app.recordChange(proposal);
      assertNothingHappened(result, 'read');
      assert.equal(comments.length, 0);
    });
  }
});

describe('duplicates are answered before the rate limit', () => {
  it('an identical retry at the limit returns the existing receipt, not rate limited', async () => {
    const { app, comments } = setup();
    const first = await app.recordChange(proposal);
    for (let i = 1; i < 10; i += 1) await app.recordChange({ ...proposal, summary: `Other ${i}` });
    const blocked = await app.recordChange({ ...proposal, summary: 'Eleventh' });
    assert.equal(blocked.rateLimited, true);
    const dup = await app.recordChange(proposal);
    assert.equal(dup.rateLimited, undefined);
    assert.equal(dup.deduplicated, true);
    assert.equal((dup.receipt as Receipt).receiptId, (first.receipt as Receipt).receiptId);
    assert.equal((dup.rateLimit as { limited: boolean }).limited, true);
    assert.equal(comments.length, 10);
  });
});

describe('decide-receipt storage failures', () => {
  async function pending(env: ReturnType<typeof setup>) {
    const recorded = await env.app.recordChange(proposal);
    return (recorded.receipt as Receipt).receiptId;
  }

  it('a failed write keeps the receipt pending and posts no comment', async () => {
    const env = setup();
    const receiptId = await pending(env);
    env.faults.failSet = (key) => key.startsWith('receipts:');
    const result = await env.app.decideFromPayload({ issueKey: ISSUE, receiptId, decision: 'approve', context: { accountId: REVIEWER } });
    assertNothingHappened(result, 'write');
    assert.equal(result.currentStatus, 'pending');
    assert.equal(env.comments.length, 1, 'only the original record comment');
    const stored = (await env.base.get(storageKeyForIssue(ISSUE))) as Receipt[];
    assert.equal(stored[0]?.review?.status, 'pending');
    env.faults.failSet = undefined;
    const retry = await env.app.decideFromPayload({ issueKey: ISSUE, receiptId, decision: 'approve', context: { accountId: REVIEWER } });
    assert.equal(retry.ok, true);
    assert.equal(env.comments.length, 2);
  });

  it('a failed read returns storage_unavailable instead of throwing', async () => {
    const env = setup();
    const receiptId = await pending(env);
    env.faults.failGet = (key) => key.startsWith('receipts:');
    const result = await env.app.decideFromPayload({ issueKey: ISSUE, receiptId, decision: 'approve', context: { accountId: REVIEWER } });
    assertNothingHappened(result, 'read');
  });

  it('the issue panel shows the message and does not re-check reviewer access', () => {
    const outcome = decisionOutcome(storageUnavailableResponse(ISSUE, 'write', 'KVS write failed'), 'fallback');
    assert.match(String(outcome.error), /Nothing was stored/);
    assert.equal(outcome.recheckAccess, false);
  });
});

describe('agent prompt', () => {
  it('tells Rovo that storage_unavailable means nothing was stored and not to loop', () => {
    const manifest = parse(readFileSync(join(import.meta.dirname, '..', 'manifest.yml'), 'utf8')) as {
      modules: { 'rovo:agent': Array<{ prompt: string }> };
    };
    const prompt = manifest.modules['rovo:agent'][0]!.prompt;
    assert.match(prompt, /If code is storage_unavailable[^\n]*nothing was stored, no comment was posted[^\n]*Do not retry in a loop/);
  });
});
