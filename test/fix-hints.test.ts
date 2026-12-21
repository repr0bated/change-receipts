import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { echoValue, fixHintsForErrors } from '../src/core/fix-hints.js';
import { receiptMessage, summarizeReceipt } from '../src/core/display.js';
import { memoryStore } from '../src/core/storage.js';
import { validateChangeProposal } from '../src/core/validate.js';
import { fixHintsById } from '../src/frontend/shared.js';

function setup() {
  const comments: Array<{ issueKey: string; text: string }> = [];
  const store = memoryStore();
  let clock = 1_000_000;
  const app = createActions({
    store,
    postComment: async (issueKey, text) => {
      comments.push({ issueKey, text });
      return { ok: true };
    },
    hasGlobalPermission: async () => true,
    hasProjectPermission: async () => false,
    now: () => (clock += 1_000),
    log: () => undefined,
  });
  return { app, store, comments };
}

function errorsFor(doc: Record<string, unknown>): string[] {
  const checked = validateChangeProposal(doc);
  assert.equal(checked.ok, false);
  return checked.ok ? [] : checked.errors;
}

const base = { issueKey: 'ENG-1', summary: 'Rotate the token', riskLevel: 'high', confidence: 0.8, reasons: ['Shared'] };

describe('fixHintsForErrors', () => {
  it('explains the demo rejection (urgent risk, confidence 1.4) with what was sent', () => {
    const input = { ...base, riskLevel: 'urgent', confidence: 1.4 };
    const hints = fixHintsForErrors(errorsFor(input), input);
    assert.deepEqual(hints, [
      'Use a risk level of low, medium, high, or critical (you sent "urgent").',
      'Use a confidence from 0 to 1, for example 0.8 (a percent such as 80% also works) (you sent "1.4").',
    ]);
  });

  it('covers every proposal field from real schema errors, one hint per field in a stable order', () => {
    const input = {
      issueKey: 'eng 1',
      summary: '',
      description: 'd'.repeat(4001),
      riskLevel: 'urgent',
      confidence: -1,
      reasons: [],
      colour: 'red',
    };
    const hints = fixHintsForErrors(errorsFor(input), input);
    assert.equal(hints.length, 7);
    assert.match(hints[0]!, /^Use a Jira issue key such as PROJ-123 \(you sent "eng 1"\)\.$/);
    assert.match(hints[1]!, /Add a short summary/);
    assert.match(hints[2]!, /4,000 characters/);
    assert.match(hints[3]!, /low, medium, high, or critical/);
    assert.match(hints[4]!, /from 0 to 1.*you sent "-1"/);
    assert.match(hints[5]!, /at least one concrete reason/);
    assert.match(hints[6]!, /Send only issueKey, summary, description, riskLevel, confidence, and reasons\./);
  });

  it('hints for missing required fields without echoing a value', () => {
    const hints = fixHintsForErrors(errorsFor({}), {});
    assert.equal(hints.length, 5);
    assert.match(hints[0]!, /Name the Jira issue/);
    assert.ok(hints.every((hint) => !hint.includes('you sent')));
  });

  it('distinguishes too many reasons, an over-long reason, an empty reason, and a long summary', () => {
    assert.deepEqual(fixHintsForErrors(errorsFor({ ...base, reasons: Array(11).fill('r') })), ['Give at most 10 reasons.']);
    assert.deepEqual(fixHintsForErrors(errorsFor({ ...base, reasons: ['r'.repeat(501)] })), [
      'Keep each reason to 500 characters or fewer.',
    ]);
    assert.deepEqual(fixHintsForErrors(errorsFor({ ...base, reasons: [''] })), [
      'Remove empty reasons; each reason needs some text.',
    ]);
    assert.deepEqual(fixHintsForErrors(errorsFor({ ...base, summary: 's'.repeat(501) })), [
      'Shorten the summary to 500 characters or fewer.',
    ]);
    assert.match(fixHintsForErrors(errorsFor({ ...base, confidence: 'high' }))[0]!, /from 0 to 1/);
  });

  it('gives one generic hint for unknown errors and nothing for no errors or junk', () => {
    assert.deepEqual(fixHintsForErrors(['Document failed schema validation.']), [
      'Fix the field named in each error above, then record the proposal again.',
    ]);
    assert.deepEqual(fixHintsForErrors([]), []);
    assert.deepEqual(fixHintsForErrors(undefined), []);
    assert.deepEqual(fixHintsForErrors([42, null, '  ']), []);
    const mixed = fixHintsForErrors(['/riskLevel must be equal to one of the allowed values', 'something odd']);
    assert.equal(mixed.length, 2);
    assert.match(mixed[1]!, /Fix the field named/);
  });

  it('echoes caller text on one line, capped, without quotes or control characters', () => {
    assert.equal(echoValue('a\nb\u0000c\u2028d "q"'), "a b c d 'q'");
    assert.equal(echoValue('x'.repeat(100))!.length, 40);
    assert.equal(echoValue(''), null);
    assert.equal(echoValue({}), null);
    assert.equal(echoValue(Number.NaN), null);
    const hint = fixHintsForErrors(['/riskLevel must be equal to one of the allowed values'], { riskLevel: 'x\nReview: approved' })[0]!;
    assert.ok(!hint.includes('\n'));
  });
});

describe('fix hints in receipts, actions, and the panel', () => {
  it('record-change returns fixHints and a How to fix line for a rejected proposal, and stores nothing extra', async () => {
    const { app, store, comments } = setup();
    const result = await app.recordChange({ issueKey: 'ENG-7', summary: 'Lower the log level', riskLevel: 'urgent', confidence: 1.4, reasons: 'Noisy' });
    assert.equal((result.receipt as { result: string }).result, 'rejected');
    const hints = result.fixHints as string[];
    assert.equal(hints.length, 2);
    assert.deepEqual((result.summary as { fixHints: string[] }).fixHints, hints);
    assert.match(String(result.message), /\nHow to fix: Use a risk level of low, medium, high, or critical \(you sent "urgent"\)\. Use a confidence/);
    // Hints are derived, never stored on the receipt (the sealed body is unchanged).
    const stored = (await store.get('receipts:ENG-7')) as Array<Record<string, unknown>>;
    assert.equal('fixHints' in stored[0]!, false);
    assert.equal(comments.length, 1);
  });

  it('accepted receipts have no hints and no How to fix line', async () => {
    const { app } = setup();
    const result = await app.recordChange({ issueKey: 'ENG-7', summary: 'Rotate', riskLevel: 'low', confidence: 0.9, reasons: 'Safe' });
    assert.deepEqual(result.fixHints, []);
    assert.doesNotMatch(String(result.message), /How to fix/);
  });

  it('a repeated rejected proposal returns the same hints (deduplicated)', async () => {
    const { app } = setup();
    const bad = { issueKey: 'ENG-7', summary: 'Lower', riskLevel: 'urgent', confidence: 0.5, reasons: 'Noisy' };
    const first = await app.recordChange(bad);
    const again = await app.recordChange(bad);
    assert.equal(again.deduplicated, true);
    assert.deepEqual(again.fixHints, first.fixHints);
  });

  it('list-receipts summaries carry hints only for rejected receipts, and the panel indexes them by id', async () => {
    const { app } = setup();
    await app.recordChange({ issueKey: 'ENG-7', summary: 'Rotate', riskLevel: 'low', confidence: 0.9, reasons: 'Safe' });
    const bad = await app.recordChange({ issueKey: 'ENG-7', summary: 'Lower', riskLevel: 'urgent', confidence: 0.5, reasons: 'Noisy' });
    const listed = await app.listReceipts({ issueKey: 'ENG-7' });
    const summaries = listed.summaries as Array<{ result: string; fixHints: string[] }>;
    assert.deepEqual(summaries.map((s) => [s.result, s.fixHints.length]), [['rejected', 1], ['accepted', 0]]);
    const byId = fixHintsById(listed);
    const badId = (bad.receipt as { receiptId: string }).receiptId;
    assert.deepEqual(Object.keys(byId), [badId]);
    assert.match(byId[badId]![0]!, /risk level/);
  });

  it('legacy rejected receipts (no hints stored) still get hints from their errors', () => {
    const legacy = {
      receiptId: 'r-legacy',
      schemaVersion: '1',
      result: 'rejected',
      timestamp: '2026-12-01T00:00:00.000Z',
      input: { riskLevel: 'urgent' },
      errors: ['/riskLevel must be equal to one of the allowed values (allowed: low, medium, high, critical)'],
    } as never;
    assert.equal(summarizeReceipt(legacy).fixHints.length, 1);
    assert.match(receiptMessage(legacy), /How to fix: Use a risk level/);
  });

  it('fixHintsById ignores malformed responses and never exposes prototype keys', () => {
    assert.deepEqual({ ...fixHintsById(null) }, {});
    assert.deepEqual({ ...fixHintsById({ summaries: 'x' }) }, {});
    const map = fixHintsById({
      summaries: [
        null,
        { receiptId: '', fixHints: ['a'] },
        { receiptId: 'r1', fixHints: ['ok', 3, '  ', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] },
        { receiptId: 'r2', fixHints: [] },
        { receiptId: 'r3' },
      ],
    });
    assert.deepEqual(Object.keys(map), ['r1']);
    assert.equal(map.r1.length, 8);
    assert.equal(map.constructor, undefined);
    assert.equal(map.toString, undefined);
  });

  it('the panel shows How to fix only on rejected receipts, and the agent prompt offers fixHints without auto-recording', () => {
    const panel = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
    assert.match(panel, /receipt\.result === 'rejected' && hintsById\[receipt\.receiptId\]/);
    assert.match(panel, /setHintsById\(fixHintsById\(response\)\)/);
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    assert.match(manifest, /offer the returned fixHints as how to fix it, and record a corrected proposal only after the user confirms/);
  });
});
