import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commentAdfFromText, commentText, sanitizeAdfText } from '../src/core/comment.js';
import { createReceipt } from '../src/core/receipt.js';

const now = () => '2026-11-30T22:00:00.000Z';

describe('commentText', () => {
  it('includes receipt id, result, schema, time, summary, risk, confidence, and reasons', () => {
    const receipt = createReceipt(
      {
        issueKey: 'ENG-42',
        summary: 'Rotate the staging API token',
        riskLevel: 'high',
        confidence: 0.8,
        reasons: ['The token is shared', 'Staging is reachable from the laptop network'],
      },
      { now, id: () => 'id-1' },
    );
    const text = commentText(receipt);
    assert.match(text, /Change receipt id-1/);
    assert.match(text, /Result: accepted/);
    assert.match(text, /Schema: change-proposal\/v1/);
    assert.match(text, /Time: 2026-11-30T22:00:00.000Z/);
    assert.match(text, /Summary: Rotate the staging API token/);
    assert.match(text, /Risk: high/);
    assert.match(text, /Confidence: 0.8/);
    assert.match(text, /Reasons: The token is shared; Staging is reachable from the laptop network/);
    assert.match(text, /Review: pending/);
  });

  it('includes schema errors on a rejected receipt', () => {
    const receipt = createReceipt({ issueKey: 'bad', summary: '' }, { now, id: () => 'id-9' });
    const text = commentText(receipt);
    assert.match(text, /Result: rejected/);
    assert.match(text, /Errors:/);
  });
});

describe('commentAdfFromText', () => {
  it('turns each non-empty line into a paragraph and drops blank lines', () => {
    const adf = commentAdfFromText('Line one\n\nLine two');
    assert.equal(adf.type, 'doc');
    assert.equal(adf.version, 1);
    assert.equal(adf.content.length, 2);
  });
});

describe('sanitizeAdfText', () => {
  it('strips control characters and keeps ordinary Unicode text', () => {
    assert.equal(sanitizeAdfText('Safe\u0000 text'), 'Safe text');
    assert.equal(sanitizeAdfText('Résumé'), 'Résumé');
    const adf = commentAdfFromText('Keep\u0007 this');
    assert.equal((adf.content[0] as { content: { text: string }[] }).content[0].text, 'Keep this');
  });
});
