import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SCHEMA_VERSION } from '../src/core/constants.js';
import { appendReceipt, createReceipt, storageKeyForIssue } from '../src/core/receipt.js';
import { validateGuardianEvent, validateReceipt } from '../src/core/validate.js';

const now = () => '2026-11-30T22:00:00.000Z';
let seq = 0;
const ids = () => {
  seq += 1;
  return `id-${seq}`;
};

const validProposal = {
  issueKey: 'ENG-42',
  summary: 'Rotate the staging API token',
  description: 'Replace the shared token with a per-service credential.',
  riskLevel: 'high',
  confidence: 0.8,
  reasons: ['The token is shared'],
};

describe('createReceipt', () => {
  it('writes an accepted receipt with input, schema version, result, timestamp, and event', () => {
    seq = 0;
    const receipt = createReceipt(validProposal, { now, id: ids });
    assert.equal(receipt.result, 'accepted');
    assert.equal(receipt.schemaVersion, SCHEMA_VERSION);
    assert.equal(receipt.timestamp, '2026-11-30T22:00:00.000Z');
    assert.equal(receipt.receiptId, 'id-1');
    assert.deepEqual(receipt.input, validProposal);
    assert.equal(receipt.errors, undefined);

    const checkedReceipt = validateReceipt(receipt);
    assert.equal(checkedReceipt.ok, true);

    const eventCheck = validateGuardianEvent(receipt.event);
    assert.equal(eventCheck.ok, true);
    if (eventCheck.ok) {
      assert.equal(eventCheck.value.eventId, 'id-2');
      assert.equal(eventCheck.value.issueKey, 'ENG-42');
      assert.equal(eventCheck.value.riskLevel, 'high');
      assert.equal(eventCheck.value.confidence, 0.8);
      assert.deepEqual(eventCheck.value.reasons, ['The token is shared']);
      assert.equal(eventCheck.value.timestamp, receipt.timestamp);
    }
  });

  it('writes a rejected receipt with errors and no event when the proposal is invalid', () => {
    seq = 0;
    const receipt = createReceipt({ issueKey: 'bad', summary: '' }, { now, id: ids });
    assert.equal(receipt.result, 'rejected');
    assert.equal(receipt.schemaVersion, SCHEMA_VERSION);
    assert.equal(receipt.timestamp, '2026-11-30T22:00:00.000Z');
    assert.equal(receipt.receiptId, 'id-1');
    assert.ok(Array.isArray(receipt.errors) && receipt.errors.length > 0);
    assert.equal(receipt.event, undefined);
    assert.equal(validateReceipt(receipt).ok, true);
  });
});

describe('appendReceipt', () => {
  it('keeps only the newest receipts up to the limit', () => {
    const first = createReceipt(validProposal, { now, id: () => 'a' });
    const second = createReceipt(validProposal, { now, id: () => 'b' });
    const third = createReceipt(validProposal, { now, id: () => 'c' });
    const kept = appendReceipt([first, second], third, 2);
    assert.equal(kept.length, 2);
    assert.equal(kept[0]?.receiptId, 'b');
    assert.equal(kept[1]?.receiptId, 'c');
  });
});

describe('storageKeyForIssue', () => {
  it('namespaces receipts by issue key', () => {
    assert.equal(storageKeyForIssue('ENG-42'), 'receipts:ENG-42');
  });
});

