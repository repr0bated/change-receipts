/**
 * Policy form error, race, and stale-banner hardening (2.44.0).
 *
 * Before 2.44.0, the Configure page (src/frontend/admin.jsx) and project page
 * (src/frontend/project.jsx) had three subtle policy-form gaps:
 * 1. policyFormFromResponse and both save() handlers read only response.errors, dropping
 *    structured server message fields (e.g. storage_unavailable, context_mismatch) when errors
 *    was absent or empty, and save() could throw if errors was non-array.
 * 2. loadPolicy had no latest-request gate, so overlapping getPolicy calls (StrictMode mount,
 *    context update, retry) could land out of order or overwrite a newly saved policy.
 * 3. Editing any policy field left the earlier "Policy saved" banner (and save error) on screen.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLatestGate, policyFormFromResponse, responseError } from '../src/frontend/shared.js';

const readFrontend = (name: string) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');

function blockOf(text: string, header: string, closing: string): string {
  const start = text.indexOf(header);
  assert.ok(start >= 0, 'block ' + header + ' exists');
  const end = text.indexOf(closing, start);
  assert.ok(end > start, 'block ' + header + ' closes');
  return text.slice(start, end);
}

describe('policyFormFromResponse: preserves structured message and handles malformed errors', () => {
  it('uses response.message when errors is absent or empty', () => {
    const withMessage = policyFormFromResponse({
      ok: false,
      code: 'storage_unavailable',
      message: 'Forge storage is temporarily unavailable.',
    });
    assert.equal(withMessage.ok, false);
    if (!withMessage.ok) {
      assert.equal(withMessage.error, 'Forge storage is temporarily unavailable.');
    }

    const emptyErrors = policyFormFromResponse({
      ok: false,
      errors: ['   '],
      message: 'Project key does not match the open project.',
    });
    assert.equal(emptyErrors.ok, false);
    if (!emptyErrors.ok) {
      assert.equal(emptyErrors.error, 'Project key does not match the open project.');
    }
  });

  it('prefers non-empty errors over message and returns null for blank failures', () => {
    const both = policyFormFromResponse({ ok: false, errors: ['Bad risk level'], message: 'Fallback message' });
    assert.equal(both.ok, false);
    if (!both.ok) {
      assert.equal(both.error, 'Bad risk level');
    }

    const blank = policyFormFromResponse({ ok: false, errors: [], message: '   ' });
    assert.equal(blank.ok, false);
    if (!blank.ok) {
      assert.equal(blank.error, null);
    }

    const nonArrayErrors = policyFormFromResponse({ ok: false, errors: 'oops', message: 'Structured reason' });
    assert.equal(nonArrayErrors.ok, false);
    if (!nonArrayErrors.ok) {
      assert.equal(nonArrayErrors.error, 'Structured reason');
    }
  });

  it('responseError handles savePolicy refusals with message only or non-array errors', () => {
    assert.equal(
      responseError({ ok: false, code: 'storage_unavailable', message: 'Storage unavailable.' }, 'Could not save policy.'),
      'Storage unavailable.',
    );
    assert.equal(
      responseError({ ok: false, errors: 'not-an-array', message: 'Permission check failed.' }, 'Could not save policy.'),
      'Permission check failed.',
    );
    assert.equal(responseError({ ok: false }, 'Could not save policy.'), 'Could not save policy.');
  });
});

describe('policy load gate: superseded reads cannot overwrite newer reads or a saved policy', () => {
  it('an older getPolicy response arriving after a newer load or save is ignored', async () => {
    const gate = createLatestGate();
    let shown = 'builtin';
    const first = gate.begin();
    const second = gate.begin();
    if (gate.isCurrent(second)) {
      shown = 'fresh-read';
    }
    // Simulate a save invalidating any in-flight read.
    gate.begin();
    shown = 'saved-policy';
    await Promise.resolve().then(() => {
      if (gate.isCurrent(first)) shown = 'stale-first';
      if (gate.isCurrent(second)) shown = 'stale-second';
    });
    assert.equal(shown, 'saved-policy');
  });
});

for (const cfg of [
  {
    file: 'admin.jsx',
    savedSetter: 'setMessage(null);',
    errorSetter: 'setError(null);',
    saveErrorSetter: 'setError(responseError(',
    expectedGateChecks: 3, // .then, .catch, .finally
  },
  {
    file: 'project.jsx',
    savedSetter: 'setPolicySavedMessage(null);',
    errorSetter: 'setPolicyError(null);',
    saveErrorSetter: 'setPolicyError(responseError(',
    expectedGateChecks: 2, // .then, .catch
  },
] as const) {
  describe(cfg.file + ': policy form race, error, and stale-banner guards', () => {
    const source = readFrontend(cfg.file);
    const loadPolicy = blockOf(source, 'const loadPolicy = useCallback(', '}, []);');
    const save = blockOf(source, 'const save = async () => {', '\n  };');

    it('guards loadPolicy with a latest-request gate and invalidates it on save', () => {
      assert.match(source, /const policyGate = useRef\(null\);/);
      assert.ok(loadPolicy.includes('const token = policyGate.current.begin();'));
      const checks = loadPolicy.match(/policyGate\.current\.isCurrent\(token\)/g) ?? [];
      assert.equal(checks.length, cfg.expectedGateChecks);
      assert.ok(save.includes('policyGate.current.begin();'), 'successful save invalidates any in-flight getPolicy');
    });

    it('uses responseError on savePolicy failure instead of raw response.errors.join', () => {
      assert.ok(save.includes(cfg.saveErrorSetter));
      assert.ok(!save.includes('response?.errors.join'), 'no unguarded .join on response.errors');
    });

    it('clears the saved banner and save error whenever any policy field is edited', () => {
      for (const updater of ['updateApprovalFromRisk', 'updateRequirePermission', 'updateAllowedAccountIds']) {
        const block = blockOf(source, 'const ' + updater + ' = ', '\n  };');
        assert.ok(block.includes(cfg.savedSetter), updater + ' clears saved banner');
        assert.ok(block.includes(cfg.errorSetter), updater + ' clears save error');
        assert.ok(source.includes(updater + '('), updater + ' is wired to the UI');
      }
      assert.ok(!source.includes('onClick={() => setApprovalFromRisk('));
      assert.ok(!source.includes('onClick={() => setRequirePermission('));
      assert.ok(!source.includes('onChange={(event) => setAllowedAccountIds('));
    });
  });
}
