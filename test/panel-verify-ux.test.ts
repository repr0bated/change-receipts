/**
 * Issue panel "Verify hash chain" result hardening (2.43.0).
 *
 * Before 2.43.0, runVerify in src/frontend/index.jsx cleared an earlier hash-chain banner when the
 * server refused the check (ok: false without a report, e.g. storage_unavailable), but a thrown
 * invoke (timeout, network) only set actionError. An earlier "Hash chain verified. No tampering
 * detected." banner stayed on screen under the "Action failed" banner, so the panel showed a
 * passing integrity result for a check that did not run. The button also had no in-flight guard,
 * and a decision stored afterwards (which reseals the review) left the old result on screen.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLatestGate } from '../src/frontend/shared.js';

const source = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');

function blockOf(text: string, header: string, closing: string): string {
  const start = text.indexOf(header);
  assert.ok(start >= 0, 'block ' + header + ' exists');
  const end = text.indexOf(closing, start);
  assert.ok(end > start, 'block ' + header + ' closes');
  return text.slice(start, end);
}

const runVerify = blockOf(source, 'const runVerify = async () => {', '\n  };');
const decide = blockOf(source, 'const decide = async (receiptId, action) => {', '\n  };');

describe('issue panel verify: a failed check never leaves an earlier hash-chain result on screen', () => {
  it('clears verifyDoc when verifyReceipts refuses the check (kept from 2.30.0)', () => {
    const refusedAt = runVerify.indexOf('if (!response?.ok && !response?.report) {');
    const elseAt = runVerify.indexOf('} else {', refusedAt);
    assert.ok(refusedAt > 0 && elseAt > refusedAt);
    assert.ok(runVerify.slice(refusedAt, elseAt).includes('setVerifyDoc(null);'));
  });

  it('clears verifyDoc when the verify invoke throws', () => {
    const catchAt = runVerify.indexOf('} catch (caught) {');
    const finallyAt = runVerify.indexOf('} finally {', catchAt);
    assert.ok(catchAt > 0 && finallyAt > catchAt);
    const catchBranch = runVerify.slice(catchAt, finallyAt);
    assert.ok(catchBranch.includes('setVerifyDoc(null);'), 'thrown verify clears the stale hash-chain result');
    assert.ok(catchBranch.includes('setActionError('), 'thrown verify still reports the failure');
  });

  it('a successful check still shows its result', () => {
    assert.ok(runVerify.includes('setVerifyDoc(response);'));
    assert.match(source, /\{verifyDoc\?\.message \? \(/);
  });
});

describe('issue panel verify: in-flight guard and latest-request gate', () => {
  it('ignores a second click while a check is running and disables the button', () => {
    assert.ok(runVerify.includes('if (!issueKey || verifyingRef.current || verifying) {'));
    assert.match(source, /<Button appearance="subtle" onClick=\{runVerify\} isDisabled=\{verifying\}>/);
    assert.match(source, /\{verifying \? <Spinner size="small" label=\{t\('ui\.project\.verifying'\)\} \/> : null\}/);
  });

  it('guards the response, the catch, and the finally with the verify gate', () => {
    assert.match(source, /const verifyGate = useRef\(null\);/);
    assert.ok(runVerify.includes('const token = verifyGate.current.begin();'));
    const guards = runVerify.match(/verifyGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guards.length, 3, 'response, catch, and finally check the gate');
  });

  it('a superseded check cannot overwrite the newer state (gate semantics)', async () => {
    const gate = createLatestGate();
    let shown: string | null = 'old result';
    const older = gate.begin();
    // A stored decision invalidates the in-flight check.
    gate.begin();
    shown = null;
    await Promise.resolve().then(() => {
      if (gate.isCurrent(older)) shown = 'late verify result';
    });
    assert.equal(shown, null);
  });
});

describe('issue panel verify: the result is dropped after a stored decision', () => {
  it('a stored decision invalidates an in-flight check and clears the shown result', () => {
    const guardAt = decide.indexOf('if (response?.ok && !response.alreadyDecided) {');
    assert.ok(guardAt > 0, 'only a newly stored decision invalidates the result');
    const branch = decide.slice(guardAt, decide.indexOf('}', guardAt));
    assert.ok(branch.includes('verifyGate.current.begin();'));
    assert.ok(branch.includes('setVerifyDoc(null);'));
    assert.ok(branch.includes('setVerifying(false);'), 'an invalidated check does not leave the button disabled');
    assert.ok(guardAt < decide.indexOf('await load(issueKey, appliedRef.current, false);'));
  });
});
