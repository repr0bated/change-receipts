import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isKeyConflict } from '../src/actions.js';
import { createActions } from '../src/app.js';
import { verifyChain } from '../src/core/integrity.js';
import { storageKeyForIssueLock, withIssueLock } from '../src/core/issue-lock.js';
import type { Receipt } from '../src/generated/types.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';

/** A memory store whose reads and writes yield, so parallel calls really interleave. */
function slowStore(seed: Record<string, unknown> = {}) {
  const inner = memoryStore(seed);
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const store: KeyValueStore & { raw: typeof inner } = {
    raw: inner,
    async get(key) {
      await tick();
      return inner.get(key);
    },
    async set(key, value) {
      await tick();
      await tick();
      return inner.set(key, value);
    },
    async delete(key) {
      await tick();
      return inner.delete!(key);
    },
    async setIfAbsent(key, value) {
      await tick();
      return inner.setIfAbsent!(key, value);
    },
    queryPrefixPage: (prefix, page) => inner.queryPrefixPage(prefix, page),
  };
  return store;
}

/** The same store without setIfAbsent: the pre-2.9.0 unlocked behaviour. */
function unlocked(store: KeyValueStore): KeyValueStore {
  return { get: store.get, set: store.set, delete: store.delete, queryPrefixPage: store.queryPrefixPage };
}

const fastSleep = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

function setup(store: KeyValueStore, comments: string[] = []) {
  return createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => 1_000_000,
    lock: { sleep: fastSleep, backoffMs: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
    log: () => {},
  });
}

function proposal(n: number, riskLevel = 'low') {
  return { issueKey: 'ENG-7', summary: `Change number ${n}`, riskLevel, confidence: 0.7, reasons: `reason ${n}` };
}

describe('per-issue write lock', () => {
  it('keeps every receipt and an intact chain when records run in parallel', async () => {
    const store = slowStore();
    const comments: string[] = [];
    const app = setup(store, comments);
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => app.recordChange(proposal(n))));
    assert.ok(results.every((result) => result.ok === true && result.storageWritten === true));
    const stored = (await store.raw.get('receipts:ENG-7')) as Receipt[];
    assert.equal(stored.length, 5);
    assert.equal(new Set(stored.map((r) => r.receiptId)).size, 5);
    const report = verifyChain(stored);
    assert.equal(report.ok, true, JSON.stringify(report.issues));
    assert.equal(comments.length, 5);
    assert.equal(await store.raw.get(storageKeyForIssueLock('ENG-7')), undefined, 'lock released');
    const rate = (await store.raw.get('rate:record:ENG-7')) as { timestamps: number[] };
    assert.equal(rate.timestamps.length, 5, 'every write consumed exactly one rate slot');
  });

  it('demonstrates the lost update the lock prevents (store without setIfAbsent)', async () => {
    const store = slowStore();
    const app = setup(unlocked(store));
    await Promise.all([1, 2, 3].map((n) => app.recordChange(proposal(n))));
    const stored = (await store.raw.get('receipts:ENG-7')) as Receipt[];
    assert.ok(stored.length < 3, `expected a lost update without the lock, got ${stored.length}`);
  });

  it('does not lose a decision when a record runs at the same time', async () => {
    const store = slowStore();
    const app = setup(store);
    const pending = await app.recordChange(proposal(1, 'high'));
    const receiptId = (pending.receipt as Receipt).receiptId;
    const [decided, recorded] = await Promise.all([
      app.decideReceipt({ issueKey: 'ENG-7', receiptId, status: 'approved', decidedBy: 'acc-1' }),
      app.recordChange(proposal(2)),
    ]);
    assert.equal(decided.ok, true);
    assert.equal(recorded.ok, true);
    const stored = (await store.raw.get('receipts:ENG-7')) as Receipt[];
    assert.equal(stored.length, 2);
    const first = stored.find((r) => r.receiptId === receiptId) as Receipt & { review?: { status?: string } };
    assert.equal(first.review?.status, 'approved');
    assert.equal(verifyChain(stored).ok, true);
  });

  it('returns issue_busy and stores nothing while a live lock is held', async () => {
    const store = memoryStore({
      [storageKeyForIssueLock('ENG-7')]: { holder: 'someone', acquiredAt: 1_000_000, expiresAt: 1_000_000 + 15_000 },
    });
    const comments: string[] = [];
    const app = createActions({
      store,
      postComment: async (_k, text) => {
        comments.push(text);
        return { ok: true };
      },
      now: () => 1_000_000,
      lock: { sleep: async () => {}, backoffMs: [5, 5] },
      log: () => {},
    });
    const result = await app.recordChange(proposal(1));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'issue_busy');
    assert.equal(result.retryable, true);
    assert.equal(result.storageWritten, false);
    assert.equal(result.commentWritten, false);
    assert.equal(result.waitedMs, 10);
    assert.match(String(result.message), /nothing was stored/);
    assert.equal(await store.get('receipts:ENG-7'), undefined);
    assert.equal(await store.get('rate:record:ENG-7'), undefined, 'rate slot not consumed');
    assert.equal(comments.length, 0);
    const held = (await store.get(storageKeyForIssueLock('ENG-7'))) as { holder: string };
    assert.equal(held.holder, 'someone', 'a busy caller never deletes a live lock');

    const decide = await app.decideReceipt({ issueKey: 'ENG-7', receiptId: 'x', status: 'approved', decidedBy: 'acc' });
    assert.equal(decide.code, 'issue_busy');
  });

  it('takes over an expired or corrupt lease (crashed holder, unswept TTL key)', async () => {
    for (const stale of [{ holder: 'old', acquiredAt: 1, expiresAt: 999_999 }, 'garbage']) {
      const store = memoryStore({ [storageKeyForIssueLock('ENG-7')]: stale });
      const app = setup(store);
      const result = await app.recordChange(proposal(1));
      assert.equal(result.ok, true);
      assert.equal(((await store.get('receipts:ENG-7')) as Receipt[]).length, 1);
      assert.equal(await store.get(storageKeyForIssueLock('ENG-7')), undefined);
    }
  });

  it('releases the lock when the work throws, and leaves a taken-over lock alone', async () => {
    const store = memoryStore();
    const key = storageKeyForIssueLock('ENG-7');
    await assert.rejects(
      withIssueLock(store, 'ENG-7', async () => {
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(await store.get(key), undefined);

    const outcome = await withIssueLock(store, 'ENG-7', async () => {
      await store.set(key, { holder: 'thief', acquiredAt: 0, expiresAt: Number.MAX_SAFE_INTEGER });
      return 'done';
    });
    assert.equal(outcome.ok, true);
    assert.deepEqual(await store.get(key), { holder: 'thief', acquiredAt: 0, expiresAt: Number.MAX_SAFE_INTEGER });
  });

  it('falls back to an unlocked write when the lock call itself errors', async () => {
    const base = memoryStore();
    const degraded: string[] = [];
    const store: KeyValueStore = {
      ...base,
      get: base.get,
      set: base.set,
      delete: base.delete,
      queryPrefixPage: base.queryPrefixPage,
      setIfAbsent: async () => {
        throw new Error('keyPolicy not supported');
      },
    };
    const outcome = await withIssueLock(store, 'ENG-7', async () => 42, { onDegraded: (e) => degraded.push(e) });
    assert.deepEqual(outcome, { ok: true, value: 42, locked: false, waitedMs: 0, tookOver: false });
    assert.deepEqual(degraded, ['keyPolicy not supported']);
  });

  it('keeps receipts on other issues independent and the lock key outside the receipts prefix', async () => {
    const store = slowStore();
    const app = setup(store);
    const [a, b] = await Promise.all([
      app.recordChange({ ...proposal(1), issueKey: 'ENG-1' }),
      app.recordChange({ ...proposal(1), issueKey: 'ENG-2' }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.ok(!storageKeyForIssueLock('ENG-1').startsWith('receipts:'));
  });

  it('recognises the Forge KVS conflict error shape', () => {
    assert.equal(isKeyConflict({ code: 'KEY_CONFLICT' }), true);
    assert.equal(isKeyConflict({ code: 'OTHER', responseDetails: { status: 409 } }), true);
    assert.equal(isKeyConflict({ code: 'RATE_LIMIT', responseDetails: { status: 429 } }), false);
    assert.equal(isKeyConflict(new Error('x')), false);
    assert.equal(isKeyConflict(undefined), false);
  });
});
