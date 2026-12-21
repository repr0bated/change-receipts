import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { listFailureTarget } from '../src/frontend/shared.js';
import { createT } from '../src/frontend/i18n-core.js';

const src = (name: string) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');
const en = JSON.parse(readFileSync(new URL('../locales/en-US.json', import.meta.url), 'utf8'));
const panel = src('index.jsx');
const project = src('project.jsx');

/** Body of a top-level "const NAME = ..." block, up to its closing "};" at component indent. */
function blockOf(text: string, header: string): string {
  const start = text.indexOf(header);
  assert.ok(start >= 0, `block ${header} exists`);
  const end = text.indexOf('\n  };', start);
  assert.ok(end > start, `block ${header} closes`);
  return text.slice(start, end);
}

function callbackBody(text: string, name: string): string {
  const start = text.indexOf('const ' + name + ' = useCallback(');
  assert.ok(start >= 0, name + ' callback exists');
  const end = text.indexOf('\n  }, [', start);
  assert.ok(end > start, name + ' callback closes');
  return text.slice(start, end);
}

describe('listFailureTarget', () => {
  it('uses the full-page error only before any list was shown', () => {
    assert.equal(listFailureTarget(false), 'page');
  });

  it('uses a banner once a list was shown, so the page is kept', () => {
    assert.equal(listFailureTarget(true), 'banner');
  });

  it('treats only a real true as "shown" (no truthy accidents)', () => {
    for (const value of [undefined, null, 0, 1, '', 'true', {}, []]) {
      assert.equal(listFailureTarget(value), 'page', String(value));
    }
  });
});

describe('refresh-failure strings', () => {
  it('are localized and explain that the earlier receipts are still shown', () => {
    const t = createT(en);
    assert.equal(t('ui.common.refreshFailedTitle'), 'Could not refresh receipts');
    assert.match(t('ui.common.refreshFailedKeep'), /receipts loaded before/);
    assert.equal(t('ui.common.retryLoad'), 'Try again');
  });
});

for (const [name, text, loadCall, fallbackKey] of [
  ['index.jsx', panel, "invoke('listReceipts'", 'ui.panel.loadErrorFallback'],
  ['project.jsx', project, "invoke('listProjectReceipts'", 'ui.project.loadErrorFallback'],
] as const) {
  describe(`${name}: a failed reload keeps the page`, () => {
    const load = callbackBody(text, 'load');

    it('tracks whether a list was ever shown and marks it on success', () => {
      assert.match(text, /const loadedOnce = useRef\(false\);/);
      const okAt = load.indexOf('.ok) {');
      const markAt = load.indexOf('loadedOnce.current = true;');
      assert.ok(okAt >= 0 && markAt > okAt, 'loadedOnce is set inside the ok branch');
      assert.ok(load.includes('setRefreshError(null);'), 'a successful load clears the refresh banner');
    });

    it('routes list failures (response and thrown) through reportLoadFailure with the server message', () => {
      assert.ok(load.includes(loadCall));
      assert.ok(load.includes(`reportLoadFailure(responseError(`), 'refused response uses responseError');
      assert.ok(load.includes(fallbackKey));
      const catchAt = load.indexOf('.catch(');
      assert.ok(catchAt > 0 && load.indexOf('reportLoadFailure(', catchAt) > catchAt, 'thrown error is routed too');
      assert.ok(!/(?<![A-Za-z])setError\((?!null\))/.test(load), 'load itself never sets the full-page error directly');
    });

    it('reportLoadFailure picks banner or page from loadedOnce', () => {
      const start = text.indexOf('const reportLoadFailure = (message) => {');
      assert.ok(start >= 0);
      const body = text.slice(start, text.indexOf('\n  };', start));
      assert.match(body, /listFailureTarget\(loadedOnce\.current\) === 'banner'/);
      assert.match(body, /setRefreshError\(message\);\s*\} else \{\s*setError\(message\);/);
      assert.match(text, /import \{[^}]*listFailureTarget[^}]*\} from '\.\/shared';/);
    });

    it('a stale failure is still ignored (latest-gate guard kept)', () => {
      const catchAt = load.indexOf('.catch(');
      const guard = load.indexOf('listGate.current.isCurrent(token)', catchAt);
      const report = load.indexOf('reportLoadFailure(', catchAt);
      assert.ok(guard > catchAt && guard < report, 'catch checks the token before reporting');
    });

    it('shows the refresh banner with the reason, the keep note, and a Try again button', () => {
      assert.match(
        text,
        /\{refreshError \? \(\s*<SectionMessage appearance="error" title=\{t\('ui\.common\.refreshFailedTitle'\)\}>\s*<Text>\{refreshError\}<\/Text>\s*<Text>\{t\('ui\.common\.refreshFailedKeep'\)\}<\/Text>\s*<Button appearance="default" onClick=\{retryLoad\} isDisabled=\{refreshing\}>/,
      );
    });

    it('the full-page load error now offers Try again when the key is known', () => {
      const start = text.indexOf('if (error) {');
      const body = text.slice(start, text.indexOf('\n  }\n', start));
      assert.match(body, /onClick=\{retryLoad\}/);
      assert.match(body, /t\('ui\.common\.retryLoad'\)/);
    });

    it('retryLoad re-reads with the filters currently shown and never remembers them as saved', () => {
      const retry = blockOf(text, 'const retryLoad = async');
      assert.match(retry, /await load\([^)]*, applied(?:Ref\.current)?, [^)]*false\)|await load\([^)]*, applied(?:Ref\.current)?, false\)/);
      assert.ok(!/,\s*true\)/.test(retry), 'retry does not save filters');
      assert.ok(retry.includes('setRefreshing(false)'), 'refreshing flag reset in finally');
    });
  });
}

describe('index.jsx: shown filters follow the receipts on screen', () => {
  it('Apply changes the shown filters only when the filtered list loaded', () => {
    const body = blockOf(panel, 'const applyFilters = ');
    assert.match(body, /load\(issueKey, next, true\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setApplied\(next\);/);
    assert.ok(!/^\s*setApplied\(next\);/m.test(body.split('.then(')[0]), 'no eager setApplied before the load');
  });

  it('Clear changes the shown filters only when the unfiltered list loaded', () => {
    const body = blockOf(panel, 'const clearFilters = async');
    assert.match(body, /load\(issueKey, \{\}, false\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setApplied\(\{\}\);/);
    assert.ok(body.includes('clearedNoteKey(cleared)'), 'clear still reports whether saved filters were removed');
  });

  it('load reports ok, filter, failed, or stale', () => {
    const load = callbackBody(panel, 'load');
    for (const status of ["return 'stale';", "return 'ok';", "return 'filter';", "return 'failed';"]) {
      assert.ok(load.includes(status), status);
    }
    assert.equal(load.split("return 'stale';").length - 1, 2, 'stale on both success and failure paths');
  });

  it('the decision reload keeps drafts: failure after a decision is a banner, not a page wipe', () => {
    const decide = blockOf(panel, 'const decide = async');
    assert.match(decide, /await load\(issueKey, appliedRef\.current, false\);/);
    assert.ok(!decide.includes('setError('));
  });
});

describe('project.jsx: shown filters and batch follow the receipts on screen', () => {
  it('Apply changes filters and resets the batch only when the new list loaded', () => {
    const body = blockOf(project, 'const applyFilters = ');
    assert.match(
      body,
      /load\(projectKey, next, undefined, true\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setApplied\(next\);\s*setCursor\(undefined\);\s*setBatch\(1\);/,
    );
  });

  it('Clear changes filters and resets the batch only when the unfiltered list loaded', () => {
    const body = blockOf(project, 'const clearFilters = async');
    assert.match(
      body,
      /load\(projectKey, \{\}, undefined, false\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setApplied\(\{\}\);\s*setCursor\(undefined\);\s*setBatch\(1\);/,
    );
  });

  it('Next batch advances cursor and batch number only when that batch loaded', () => {
    const body = blockOf(project, 'const nextBatch = ');
    assert.match(
      body,
      /load\(projectKey, applied, target, false\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setCursor\(target\);\s*setBatch\(\(value\) => value \+ 1\);/,
    );
    assert.ok(!body.split('.then(')[0].includes('setCursor('), 'cursor (also used by export) is not moved before the load');
  });

  it('Back to first batch resets only when the first batch loaded', () => {
    const body = blockOf(project, 'const firstBatch = ');
    assert.match(
      body,
      /load\(projectKey, applied, undefined, false\)\.then\(\(status\) => \{\s*if \(status === 'ok'\) \{\s*setCursor\(undefined\);\s*setBatch\(1\);/,
    );
  });

  it('retryLoad re-reads the batch currently shown', () => {
    const retry = blockOf(project, 'const retryLoad = async');
    assert.ok(retry.includes('await load(projectKey, applied, cursor, false);'));
  });

  it('load reports ok, filter, failed, or stale', () => {
    const load = callbackBody(project, 'load');
    for (const status of ["return 'ok';", "return 'filter';", "return 'failed';"]) {
      assert.ok(load.includes(status), status);
    }
    assert.equal(load.split("return 'stale';").length - 1, 2);
  });

  it('the policy form is still untouched by list reloads', () => {
    const load = callbackBody(project, 'load');
    assert.ok(!/setApprovalFromRisk|setAllowedAccountIds|setRequirePermission|setPolicy\(/.test(load));
  });
});
