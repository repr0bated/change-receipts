import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';

const projectSrc = readFileSync(new URL('../src/frontend/project.jsx', import.meta.url), 'utf8');

function blockOf(src: string, header: string): string {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `block ${header} exists`);
  const end = src.indexOf('\n  };', start);
  assert.ok(end > start, `block ${header} closes`);
  return src.slice(start, end);
}

describe('project.jsx export and policy UX', () => {
  it('runExport reports failures in non-destructive actionError instead of wiping the page with setError', () => {
    const body = blockOf(projectSrc, 'const runExport = async');
    assert.ok(body.includes('setActionError(null)'), 'clears prior export error before starting');
    assert.ok(body.includes('setActionError(responseError('), 'uses setActionError on failed response');
    assert.ok(body.includes('setActionError(caught instanceof Error'), 'uses setActionError on thrown error');
    assert.ok(!body.includes('setError('), 'must not call full-page setError');
    assert.match(projectSrc, /\{actionError \? \(\s*<SectionMessage appearance="error" title=\{t\('ui\.common\.actionFailed'\)\}>/);
  });

  it('policy save separates error and success SectionMessages and re-syncs normalized policy fields', () => {
    const body = blockOf(projectSrc, 'const save = async');
    assert.ok(body.includes('setPolicySavedMessage(null)'));
    assert.ok(body.includes('setPolicyError(null)'));
    assert.ok(body.includes('setPolicyError(responseError(response,'));
    assert.ok(body.includes("policyFormFromResponse({ ok: true, policy: response.policy, source: 'project' })"));
    assert.ok(body.includes('setAllowedAccountIds(saved.form.allowedAccountIds)'));
    assert.ok(body.includes("setPolicySavedMessage(t('ui.project.policySaved'))"));
    assert.match(projectSrc, /\{policyError \? \(\s*<SectionMessage appearance="error" title=\{t\('ui\.admin\.errorTitle'\)\}>/);
    assert.match(projectSrc, /\{policySavedMessage \? \(\s*<SectionMessage appearance="success" title=\{t\('ui\.admin\.savedTitle'\)\}>/);
  });
});
