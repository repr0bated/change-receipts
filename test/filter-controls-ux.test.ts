/**
 * Filter controls and saved-filter clear race & stale-message hardening (2.45.0).
 *
 * Before 2.45.0, three real UX/race gaps existed across FilterControls (src/frontend/filters.jsx),
 * the issue panel (src/frontend/index.jsx), and the project page (src/frontend/project.jsx):
 * 1. Entering an invalid date range showed a local error, and neither editing the dates, syncing
 *    applied filters, nor clicking Clear dismissed that error.
 * 2. clearFilters awaited clearSavedFilters before acquiring a listGate token, so clicking a new
 *    filter while clearSavedFilters was in flight let the older clear finish afterwards and wipe
 *    out the newer filter with an unfiltered reload.
 * 3. clearFilters set filterNote ("Filters cleared...") before the unfiltered reload ran, so a
 *    failed reload kept the filtered list on screen under a "Filters cleared" note; similarly, a
 *    server-refused filter (filterErrors) left an earlier "Filters saved" note above the error.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLatestGate } from '../src/frontend/shared.js';

const filtersSource = readFileSync(new URL('../src/frontend/filters.jsx', import.meta.url), 'utf8');
const panelSource = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
const projectSource = readFileSync(new URL('../src/frontend/project.jsx', import.meta.url), 'utf8');

function blockOf(text: string, header: string, closing = '\n  };'): string {
  const start = text.indexOf(header);
  assert.ok(start >= 0, 'block ' + header + ' exists');
  const end = text.indexOf(closing, start);
  assert.ok(end > start, 'block ' + header + ' closes');
  return text.slice(start, end);
}

describe('FilterControls: local date-range error clears on edit, sync, and Clear', () => {
  it('clears localError when applied filters sync', () => {
    const effect = blockOf(filtersSource, 'useEffect(() => {', '}, [applied]);');
    assert.ok(effect.includes('setLocalError(null);'), 'applied sync clears stale localError');
  });

  it('clears localError when fromDate or toDate changes', () => {
    const fromHandler = blockOf(filtersSource, 'const updateFromDate = (value) => {');
    const toHandler = blockOf(filtersSource, 'const updateToDate = (value) => {');
    assert.ok(fromHandler.includes('setLocalError(null);'));
    assert.ok(toHandler.includes('setLocalError(null);'));
    assert.ok(filtersSource.includes('onChange={updateFromDate}'));
    assert.ok(filtersSource.includes('onChange={updateToDate}'));
  });

  it('clears localError immediately when Clear is clicked', () => {
    const clearHandler = blockOf(filtersSource, 'const clear = () => {');
    assert.ok(clearHandler.includes('setLocalError(null);'));
    assert.ok(clearHandler.includes('onClear();'));
    assert.ok(filtersSource.includes('onClick={clear}'));
  });
});

for (const [label, source] of [
  ['issue panel (index.jsx)', panelSource],
  ['project page (project.jsx)', projectSource],
] as const) {
  describe(`${label}: clearFilters race and stale-note hardening`, () => {
    const clearBody = blockOf(source, 'const clearFilters = async () => {');
    const loadBody = blockOf(source, 'const load = useCallback(', '}, []);');

    it('acquires a listGate token before clearSavedFilters and bails if superseded', () => {
      const tokenAt = clearBody.indexOf('const token = listGate.current.begin();');
      const invokeAt = clearBody.indexOf("invoke('clearSavedFilters'");
      const guardAt = clearBody.indexOf('if (!listGate.current.isCurrent(token)) {');
      const loadAt = clearBody.indexOf('load(');
      assert.ok(tokenAt > 0, 'claims listGate token');
      assert.ok(invokeAt > tokenAt, 'token claimed before clearSavedFilters');
      assert.ok(guardAt > invokeAt, 'checks token after clearSavedFilters');
      assert.ok(loadAt > guardAt, 'only reloads when clear is still current');
    });

    it('sets filterNote only after the unfiltered reload succeeds', () => {
      const beforeThen = clearBody.split('.then(')[0];
      assert.ok(!beforeThen.includes('setFilterNote('), 'no premature filterNote before reload');
      const afterThen = clearBody.split('.then(')[1] || '';
      assert.ok(afterThen.includes('setFilterNote(t(clearedNoteKey(cleared)));'));
    });

    it('clears stale filterNote when the server refuses a filter with filterErrors', () => {
      const errBranchAt = loadBody.indexOf("return 'filter';");
      assert.ok(errBranchAt > 0);
      const errBranch = loadBody.slice(loadBody.lastIndexOf('if (', errBranchAt), errBranchAt);
      assert.ok(errBranch.includes('setFilterError('));
      assert.ok(errBranch.includes('setFilterNote(null);'));
    });
  });
}

describe('clearFilters listGate semantics', () => {
  it('a superseded clear never fires the unfiltered reload or overwrites filterNote', async () => {
    const gate = createLatestGate();
    let applied = { riskLevel: 'high' };
    let note = 'Filters saved.';
    let reloads = 0;

    // User clicks Clear; clearSavedFilters starts in flight.
    const clearToken = gate.begin();
    let finishClear!: () => void;
    const clearPromise = new Promise<void>((resolve) => {
      finishClear = resolve;
    });

    const runningClear = clearPromise.then(() => {
      if (!gate.isCurrent(clearToken)) {
        return;
      }
      reloads += 1;
      applied = {} as typeof applied;
      note = 'Filters cleared.';
    });

    // Before clearSavedFilters finishes, user clicks a new filter (which starts a newer load).
    gate.begin();
    applied = { riskLevel: 'critical' };
    note = 'Filters saved for critical.';

    finishClear();
    await runningClear;

    assert.equal(reloads, 0);
    assert.deepEqual(applied, { riskLevel: 'critical' });
    assert.equal(note, 'Filters saved for critical.');
  });
});
