import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Receipt } from '../src/generated/types.js';
import { createActions } from '../src/app.js';
import { readSavedFilter, storageKeyForSavedFilters } from '../src/core/saved-filters.js';
import {
  filterPayloadFromRequest,
  savedFilterPayloadFromRequest,
  surfaceFromRequest,
} from '../src/core/panel-request.js';
import { memoryStore } from '../src/core/storage.js';

function receipt(issueKey: string, id: string, timestamp: string, risk = 'high'): Receipt {
  return {
    receiptId: id,
    schemaVersion: 'change-proposal/v1',
    result: 'accepted',
    timestamp,
    input: { issueKey, summary: `Change ${id}`, riskLevel: risk, confidence: 0.5, reasons: ['r'] },
    event: { riskLevel: risk, confidence: 0.5, reasons: ['r'] },
  } as unknown as Receipt;
}

function setup() {
  const store = memoryStore({
    'receipts:ENG-1': [
      receipt('ENG-1', 'r1', '2026-11-28T10:00:00.000Z'),
      receipt('ENG-1', 'r2', '2026-12-01T10:00:00.000Z', 'low'),
      receipt('ENG-1', 'r3', '2026-12-04T10:00:00.000Z'),
    ],
    'receipts:ENG-2': [receipt('ENG-2', 'r4', '2026-12-02T10:00:00.000Z')],
  });
  let writes = 0;
  const originalSet = store.set.bind(store);
  store.set = async (key: string, value: unknown) => {
    if (key.startsWith('filters:')) {
      writes += 1;
    }
    return originalSet(key, value);
  };
  const app = createActions({ store, postComment: async () => ({ ok: true }), now: () => 1_000_000 });
  return { app, store, writes: () => writes };
}

const alice = { context: { accountId: '557058:alice' } };
const bob = { context: { accountId: '557058:bob' } };

describe('storageKeyForSavedFilters', () => {
  it('keys by surface, project, and account id', () => {
    assert.equal(storageKeyForSavedFilters('557058:abc-1', 'issue', 'ENG'), 'filters:issue:ENG:557058:abc-1');
    assert.equal(storageKeyForSavedFilters('abc', 'project', 'OPS'), 'filters:project:OPS:abc');
  });

  it('refuses missing or unsafe parts', () => {
    assert.equal(storageKeyForSavedFilters(undefined, 'issue', 'ENG'), undefined);
    assert.equal(storageKeyForSavedFilters('a b', 'issue', 'ENG'), undefined);
    assert.equal(storageKeyForSavedFilters('a/../b', 'issue', 'ENG'), undefined);
    assert.equal(storageKeyForSavedFilters('abc', undefined, 'ENG'), undefined);
    assert.equal(storageKeyForSavedFilters('abc', 'project', 'eng'), undefined);
    assert.equal(storageKeyForSavedFilters('x'.repeat(129), 'project', 'ENG'), undefined);
  });
});

describe('readSavedFilter', () => {
  it('re-validates stored filters and ignores corrupt values', () => {
    assert.deepEqual(readSavedFilter({ riskLevel: 'low', fromDate: '2026-12-01' }), { riskLevel: 'low', fromDate: '2026-12-01' });
    assert.equal(readSavedFilter({ riskLevel: 'extreme' }), null);
    assert.equal(readSavedFilter({ fromDate: '2026-12-09', toDate: '2026-12-01' }), null);
    assert.equal(readSavedFilter({ riskLevel: 'low', evil: true }), null);
    assert.equal(readSavedFilter('low'), null);
    assert.equal(readSavedFilter([]), null);
  });
});

describe('date filters in actions', () => {
  it('list-receipts and export-receipts honour fromDate/toDate', async () => {
    const { app } = setup();
    const listed = await app.listReceipts({ issueKey: 'ENG-1', fromDate: '2026-12-01', toDate: '2026-12-03' });
    assert.equal(listed.ok, true);
    assert.deepEqual((listed.receipts as Receipt[]).map((r) => r.receiptId), ['r2']);
    assert.deepEqual(listed.filter, { fromDate: '2026-12-01', toDate: '2026-12-03' });
    const exported = await app.exportReceipts({ issueKey: 'ENG-1', format: 'csv', fromDate: '2026-12-01' });
    assert.equal(exported.count, 2);
    assert.doesNotMatch(String(exported.content), /r1/);
  });

  it('rejects an inverted range without reading as if unfiltered', async () => {
    const { app } = setup();
    const listed = await app.listReceipts({ issueKey: 'ENG-1', fromDate: '2026-12-05', toDate: '2026-12-01' });
    assert.equal(listed.ok, false);
    assert.equal(listed.count, 0);
    assert.deepEqual(listed.filterErrors, ['fromDate (2026-12-05) is after toDate (2026-12-01). Swap them or widen the range.']);
    assert.match(String(listed.message), /^The filter was not applied/);
    const exported = await app.exportReceipts({ issueKey: 'ENG-1', toDate: '2026-02-30' });
    assert.equal(exported.ok, false);
    assert.equal(exported.content, undefined);
  });

  it('list-project-receipts and the project export honour dates, reviewer, and reject bad dates', async () => {
    const { app } = setup();
    const listed = await app.listProjectReceipts({ projectKey: 'ENG', fromDate: '2026-12-02', toDate: '2026-12-04' });
    assert.equal(listed.ok, true);
    assert.deepEqual((listed.receipts as Receipt[]).map((r) => r.receiptId).sort(), ['r3', 'r4']);
    const exported = await app.exportProjectReceipts({ projectKey: 'ENG', format: 'json', toDate: '2026-11-30' });
    assert.equal(exported.count, 1);
    assert.deepEqual(exported.filter, { toDate: '2026-11-30' });
    const none = await app.listProjectReceipts({ projectKey: 'ENG', decidedBy: 'nobody' });
    assert.equal(none.count, 0);
    const bad = await app.listProjectReceipts({ projectKey: 'ENG', fromDate: '01/12/2026' });
    assert.equal(bad.ok, false);
    assert.match(String((bad.errors as string[])[0]), /fromDate "01\/12\/2026" is not a valid date/);
    const badExport = await app.exportProjectReceipts({ projectKey: 'ENG', fromDate: '2026-12-09', toDate: '2026-12-01' });
    assert.equal(badExport.ok, false);
  });
});

describe('persisted last-used filters', () => {
  it('saves, reads, and clears per user and per surface', async () => {
    const { app } = setup();
    const empty = await app.getSavedFilters({ ...alice, surface: 'issue', issueKey: 'ENG-1' });
    assert.deepEqual({ ok: empty.ok, filter: empty.filter }, { ok: true, filter: null });

    const saved = await app.saveFilters({ ...alice, surface: 'issue', issueKey: 'ENG-1', riskLevel: 'High', fromDate: '2026-12-01' });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.filter, { riskLevel: 'high', fromDate: '2026-12-01' });

    // Same project, different issue: the issue panel shares one saved filter per project.
    const other = await app.getSavedFilters({ ...alice, surface: 'issue', issueKey: 'ENG-2' });
    assert.deepEqual(other.filter, { riskLevel: 'high', fromDate: '2026-12-01' });
    // Different user and different surface are isolated.
    assert.equal((await app.getSavedFilters({ ...bob, surface: 'issue', issueKey: 'ENG-1' })).filter, null);
    assert.equal((await app.getSavedFilters({ ...alice, surface: 'project', projectKey: 'ENG' })).filter, null);

    const cleared = await app.clearSavedFilters({ ...alice, surface: 'issue', issueKey: 'ENG-1' });
    assert.equal(cleared.ok, true);
    assert.equal((await app.getSavedFilters({ ...alice, surface: 'issue', issueKey: 'ENG-1' })).filter, null);
  });

  it('refuses to save invalid filters or without an account', async () => {
    const { app, writes } = setup();
    const bad = await app.saveFilters({ ...alice, surface: 'project', projectKey: 'ENG', fromDate: '2026-12-09', toDate: '2026-12-01' });
    assert.equal(bad.ok, false);
    const anon = await app.saveFilters({ surface: 'project', projectKey: 'ENG', riskLevel: 'low' });
    assert.equal(anon.ok, false);
    assert.match(String((anon.errors as string[])[0]), /signed-in Atlassian account/);
    const noSurface = await app.saveFilters({ ...alice, projectKey: 'ENG', riskLevel: 'low' });
    assert.equal(noSurface.ok, false);
    assert.equal(writes(), 0);
  });

  it('skips the KVS write when the filter did not change', async () => {
    const { app, writes } = setup();
    await app.saveFilters({ ...alice, surface: 'project', projectKey: 'ENG', result: 'accepted' });
    const again = await app.saveFilters({ ...alice, surface: 'project', projectKey: 'ENG', result: 'ACCEPTED ' });
    assert.equal(again.written, false);
    assert.equal(writes(), 1);
  });

  it('withRemembered persists only when asked and only after a successful list', async () => {
    const { app, writes } = setup();
    const payload = { ...alice, surface: 'issue', issueKey: 'ENG-1', riskLevel: 'low' };
    const listed = await app.listReceipts(payload);
    assert.equal((await app.withRemembered(payload, listed)).filterSaved, undefined);
    assert.equal(writes(), 0);
    const remembered = await app.withRemembered({ ...payload, remember: true }, listed);
    assert.equal(remembered.filterSaved, true);
    assert.equal(writes(), 1);
    const failed = await app.listReceipts({ ...payload, fromDate: 'nope' });
    const notSaved = await app.withRemembered({ ...payload, fromDate: 'nope', remember: true }, failed);
    assert.equal(notSaved.ok, false);
    assert.equal(writes(), 1);
  });

  it('a corrupt stored filter reads as no saved filter', async () => {
    const { app, store } = setup();
    await store.set('filters:project:ENG:557058:alice', { riskLevel: 'nonsense' });
    const read = await app.getSavedFilters({ ...alice, surface: 'project', projectKey: 'ENG' });
    assert.equal(read.ok, true);
    assert.equal(read.filter, null);
  });
});

describe('panel request helpers for filters', () => {
  it('forwards date fields to list and export resolvers', () => {
    const forwarded = filterPayloadFromRequest({ payload: { fromDate: '2026-12-01', toDate: '2026-12-02', decidedBy: 'acc' } });
    assert.equal(forwarded.fromDate, '2026-12-01');
    assert.equal(forwarded.toDate, '2026-12-02');
    assert.equal(forwarded.decidedBy, 'acc');
  });

  it('takes the account id from the resolver context, never the client payload', () => {
    const payload = savedFilterPayloadFromRequest(
      {
        payload: { remember: true, riskLevel: 'low', context: { accountId: 'spoofed' } } as never,
        context: { accountId: 'real-account', extension: { issue: { key: 'ENG-9' } } },
      },
      'issue',
    );
    assert.equal(payload.context.accountId, 'real-account');
    assert.equal(payload.issueKey, 'ENG-9');
    assert.equal(payload.remember, true);
    assert.equal(payload.surface, 'issue');
    assert.equal(
      savedFilterPayloadFromRequest({ payload: { remember: 'yes' } }, 'project').remember,
      false,
    );
  });

  it('infers the surface from the payload or the extension context', () => {
    assert.equal(surfaceFromRequest({ payload: { surface: 'project' } }), 'project');
    assert.equal(surfaceFromRequest({ context: { extension: { issue: { key: 'ENG-1' } } } }), 'issue');
    assert.equal(surfaceFromRequest({ context: { extension: { project: { key: 'ENG' } } } }), 'project');
    assert.equal(surfaceFromRequest({ payload: { surface: 'admin' } }), undefined);
  });
});
