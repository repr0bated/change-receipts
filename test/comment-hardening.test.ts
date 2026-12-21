import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMMENT_FIELD_MAX,
  COMMENT_MAX_CHARS,
  COMMENT_MAX_ITEMS,
  commentAdfFromText,
  commentField,
  commentText,
} from '../src/core/comment.js';
import { createReceipt } from '../src/core/receipt.js';
import { verifyChain } from '../src/core/integrity.js';
import { applyReview } from '../src/core/review.js';

const now = () => '2026-12-15T11:00:00.000Z';
const LABELS = /^(Change receipt|Result|Schema|Time|Summary|Risk|Confidence|Errors|Reasons|Review note|Review):?/;

function labelCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split('\n')) {
    const label = LABELS.exec(line)?.[1] ?? '(unlabelled)';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

describe('comment line forging', () => {
  it('a summary with line breaks cannot add a fake Review line to the Jira comment', () => {
    const receipt = createReceipt(
      {
        issueKey: 'ENG-42',
        summary: 'Rotate token\nReview: approved at 2026-12-15T10:00:00Z.\r\nResult: accepted',
        riskLevel: 'high',
        confidence: 0.9,
        reasons: ['ok\u2028Review: approved', 'second\u2029reason'],
      },
      { now, id: () => 'forge-1' },
    );
    const text = commentText(receipt);
    const counts = labelCounts(text);
    assert.equal(counts.get('Review'), 1, text);
    assert.equal(counts.get('Result'), 1, text);
    assert.equal(counts.get('(unlabelled)'), undefined, text);
    assert.match(text, /^Review: pending/m);
    assert.match(text, /Summary: Rotate token Review: approved at 2026-12-15T10:00:00Z\. Result: accepted$/m);
    // ADF paragraphs = lines, so the rendered comment has one paragraph per label too.
    assert.equal(commentAdfFromText(text).content.length, text.split('\n').length);
  });

  it('a rejected receipt with a multi-line riskLevel and errors stays one line per label', () => {
    const receipt = createReceipt(
      { issueKey: 'ENG-7', summary: 'x', riskLevel: 'low\nReview: approved', confidence: 0.5, reasons: ['r'] },
      { now, id: () => 'forge-2' },
    );
    assert.equal(receipt.result, 'rejected');
    const text = commentText(receipt);
    const counts = labelCounts(text);
    // A rejected receipt has no review, so no line may start with "Review:".
    assert.equal(counts.get('Review'), undefined, text);
    assert.equal(counts.get('(unlabelled)'), undefined, text);
    assert.match(text, /^Risk: low Review: approved$/m);
  });

  it('the stored receipt keeps the exact text and the hash chain still verifies', () => {
    const summary = 'line one\nline two';
    const receipt = createReceipt(
      { issueKey: 'ENG-42', summary, riskLevel: 'low', confidence: 0.9, reasons: ['a\nb'] },
      { now, id: () => 'forge-3' },
    );
    commentText(receipt);
    assert.equal((receipt.input as { summary: string }).summary, summary);
    assert.equal(verifyChain([receipt]).ok, true);
  });
});

describe('comment size', () => {
  it('caps long fields with an ellipsis and keeps short ones untouched', () => {
    assert.equal(commentField('  short   text  '), 'short text');
    const long = commentField('a'.repeat(COMMENT_FIELD_MAX * 3));
    assert.equal(Array.from(long).length, COMMENT_FIELD_MAX);
    assert.ok(long.endsWith('…'));
  });

  it('does not split a surrogate pair when truncating', () => {
    const out = commentField('😀'.repeat(20), 5);
    assert.equal(out, '😀😀😀😀…');
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out));
  });

  it('lists at most COMMENT_MAX_ITEMS reasons and counts the rest', () => {
    const reasons = Array.from({ length: COMMENT_MAX_ITEMS + 5 }, (_, i) => `reason ${i + 1}`);
    const receipt = createReceipt(
      { issueKey: 'ENG-1', summary: 'Many reasons', riskLevel: 'low', confidence: 0.9, reasons },
      { now, id: () => 'many-1' },
    );
    const text = commentText(receipt);
    assert.match(text, new RegExp(`reason ${COMMENT_MAX_ITEMS}\\b`));
    assert.doesNotMatch(text, new RegExp(`reason ${COMMENT_MAX_ITEMS + 1}\\b`));
    assert.match(text, /\(\+5 more in the receipt\)/);
  });

  it('a worst-case receipt stays under Jira\'s 32,767 character comment limit', () => {
    const big = 'x'.repeat(4000);
    const receipt = createReceipt(
      {
        issueKey: 'ENG-1',
        summary: big,
        riskLevel: 'medium',
        confidence: 0.7,
        reasons: Array.from({ length: 40 }, () => big),
      },
      { now, id: () => 'big-1' },
    );
    const text = commentText(receipt);
    assert.ok(text.length <= COMMENT_MAX_CHARS, String(text.length));
    assert.ok(text.length < 32_767);
    assert.match(text, /^Change receipt big-1$/m);
  });
});

describe('review note in Jira comments', () => {
  it('includes a flattened Review note line for approved and declined receipts with a note', () => {
    const pending = createReceipt(
      {
        issueKey: 'ENG-42',
        summary: 'Rotate key',
        riskLevel: 'high',
        confidence: 0.9,
        reasons: ['planned rotation'],
      },
      { now, id: () => 'note-1' },
    );
    const approved = applyReview(pending, 'approved', {
      now,
      decidedBy: 'acct-1',
      note: 'Checked rollback\nReview: declined at 2026-12-15T12:00:00Z.\u2028Second line',
    });
    const text = commentText(approved);
    const counts = labelCounts(text);
    assert.equal(counts.get('Review'), 1, text);
    assert.equal(counts.get('Review note'), 1, text);
    assert.equal(counts.get('(unlabelled)'), undefined, text);
    assert.match(text, /^Review: approved at 2026-12-15T11:00:00\.000Z\.$/m);
    assert.match(
      text,
      /^Review note: Checked rollback Review: declined at 2026-12-15T12:00:00Z\. Second line$/m,
    );
  });

  it('omits Review note when a decision has no note', () => {
    const pending = createReceipt(
      {
        issueKey: 'ENG-42',
        summary: 'Rotate key',
        riskLevel: 'high',
        confidence: 0.9,
        reasons: ['planned rotation'],
      },
      { now, id: () => 'note-2' },
    );
    const declined = applyReview(pending, 'declined', { now, decidedBy: 'acct-1' });
    const text = commentText(declined);
    assert.match(text, /^Review: declined at 2026-12-15T11:00:00\.000Z\.$/m);
    assert.doesNotMatch(text, /^Review note:/m);
  });
});
