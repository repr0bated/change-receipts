import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLatestGate, responseError } from '../src/frontend/shared.js';

const source = readFileSync(new URL('../src/frontend/policy-preview.jsx', import.meta.url), 'utf8');

function blockOf(text: string, header: string, closing = '\n  };'): string {
  const start = text.indexOf(header);
  assert.ok(start >= 0, 'block ' + header + ' exists');
  const end = text.indexOf(closing, start);
  assert.ok(end > start, 'block ' + header + ' closes');
  return text.slice(start, end);
}

describe('policy-preview.jsx: matrix preview failure, retry, and latest-gate guard', () => {
  const loadPreview = blockOf(source, 'const loadPreview = useCallback(', '\n  }, [');

  it('imports createLatestGate and responseError from ./shared', () => {
    assert.match(source, /import \{[^}]*createLatestGate[^}]*responseError[^}]*\} from '\.\/shared';/);
  });

  it('uses a latest-request gate for matrix preview and invalidates it on cleanup', () => {
    assert.match(source, /const previewGate = useRef\(null\);/);
    assert.ok(loadPreview.includes('const token = previewGate.current.begin();'));
    const guardMatches = loadPreview.match(/previewGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guardMatches.length, 3, 'guards then, catch, and finally with previewGate');
    const effect = blockOf(source, 'useEffect(() => {\n    loadPreview();', '\n  }, [loadPreview]);');
    assert.ok(effect.includes('previewGate.current.begin();'), 'effect cleanup invalidates in-flight preview');
  });

  it('clears stale preview matrix on BOTH refused responses and thrown invoke errors', () => {
    const elseAt = loadPreview.indexOf('} else {');
    const catchAt = loadPreview.indexOf('.catch(');
    assert.ok(elseAt > 0 && catchAt > elseAt);
    const refusedBranch = loadPreview.slice(elseAt, catchAt);
    const catchBranch = loadPreview.slice(catchAt);
    assert.ok(refusedBranch.includes('setPreview(null);'), 'refused response clears stale preview');
    assert.ok(catchBranch.includes('setPreview(null);'), 'thrown error clears stale preview');
  });

  it('preserves structured server error messages via responseError', () => {
    assert.ok(loadPreview.includes("responseError(response, tRef.current('ui.preview.previewFailed'))"));
    assert.equal(
      responseError({ ok: false, code: 'storage_unavailable', message: 'Storage unavailable.' }, 'Fallback'),
      'Storage unavailable.',
    );
    assert.equal(
      responseError({ ok: false, errors: ['Bad threshold.'] }, 'Fallback'),
      'Bad threshold.',
    );
    assert.equal(responseError({ ok: false }, 'Fallback'), 'Fallback');
  });

  it('offers a Try again button in the preview error banner wired to loadPreview', () => {
    assert.match(
      source,
      /\{previewError \? \(\s*<SectionMessage appearance="error" title=\{t\('ui\.preview\.errorTitle'\)\}>\s*<Text>\{previewError\}<\/Text>\s*<Button appearance="default" onClick=\{loadPreview\} isDisabled=\{previewLoading\}>\s*\{t\('ui\.common\.retryLoad'\)\}\s*<\/Button>/,
    );
  });
});

describe('policy-preview.jsx: dry-run stale verdict clearing and in-flight race guard', () => {
  const check = blockOf(source, 'const check = async () => {');

  it('invalidates any in-flight check and clears dryRun whenever policy or proposal inputs change', () => {
    assert.match(source, /const dryRunGate = useRef\(null\);/);
    const resetEffectMatch = source.match(
      /useEffect\(\(\) => \{\s*dryRunGate\.current\.begin\(\);\s*checkingRef\.current = false;\s*setDryRun\(null\);\s*setChecking\(false\);\s*return \(\) => \{\s*dryRunGate\.current\.begin\(\);\s*checkingRef\.current = false;\s*\};\s*\}, \[([^\]]+)\]\);/,
    );
    assert.ok(resetEffectMatch, 'dry-run reset effect exists');
    const deps = resetEffectMatch[1].split(',').map((d) => d.trim());
    for (const dep of [
      'projectKey',
      'approvalFromRisk',
      'allowedAccountIds',
      'requirePermission',
      'summary',
      'riskLevel',
      'confidence',
      'reasons',
    ]) {
      assert.ok(deps.includes(dep), 'dry-run reset effect depends on ' + dep);
    }
  });

  it('guards dry-run success, catch, and finally with dryRunGate so superseded checks cannot overwrite state', () => {
    assert.ok(check.includes('const token = dryRunGate.current.begin();'));
    const guardMatches = check.match(/dryRunGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guardMatches.length, 3, 'guards try response, catch, and finally with dryRunGate');
  });

  it('uses responseError for refused dry-run responses so structured messages are not dropped', () => {
    assert.ok(check.includes("responseError(response, tRef.current('ui.preview.dryRunFailed'))"));
  });

  it('latest gate semantics: editing inputs invalidates an in-flight token before it settles', () => {
    const gate = createLatestGate();
    const inFlight = gate.begin();
    assert.equal(gate.isCurrent(inFlight), true);
    gate.begin();
    assert.equal(gate.isCurrent(inFlight), false);
    const nextCheck = gate.begin();
    assert.equal(gate.isCurrent(inFlight), false);
    assert.equal(gate.isCurrent(nextCheck), true);
  });
});
