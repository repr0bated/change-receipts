/**
 * Issue panel and project page export & project-verify race hardening (2.46.0).
 *
 * Before 2.46.0:
 * (1) Issue panel runExport had no exporting state, no button disable, and no latest-request gate:
 *     clicking Export JSON then Export CSV (or double-clicking) fired overlapping requests where
 *     whichever finished last won, and an export in flight when filters changed or a decision was
 *     stored could still pop open a stale modal over the updated trail.
 * (2) Project page runExport had no latest-request gate: changing filters or switching batches
 *     while an export was in flight could still pop open a modal for the previous filter or batch.
 * (3) Project page runVerify had no latest-request gate and read `chain` directly from the render
 *     closure instead of a functional updater when advancing batches.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLatestGate } from '../src/frontend/shared.js';

const panelSrc = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
const projectSrc = readFileSync(new URL('../src/frontend/project.jsx', import.meta.url), 'utf8');

function blockOf(src: string, header: string): string {
  const start = src.indexOf(header);
  assert.ok(start >= 0, 'block ' + header + ' exists');
  const end = src.indexOf('\n  };', start);
  assert.ok(end > start, 'block ' + header + ' closes');
  return src.slice(start, end);
}

describe('issue panel export: in-flight guard and latest-request gate', () => {
  const runExport = blockOf(panelSrc, 'const runExport = async (format) => {');
  const applyFilters = blockOf(panelSrc, 'const applyFilters = (next) => {');
  const clearFilters = blockOf(panelSrc, 'const clearFilters = async () => {');
  const decide = blockOf(panelSrc, 'const decide = async (receiptId, action) => {');

  it('tracks exporting state, disables both Export buttons while in flight, and ignores second clicks', () => {
    assert.ok(panelSrc.includes('const [exporting, setExporting] = useState(false);'));
    assert.ok(runExport.includes('if (!issueKey || exportingRef.current || exporting) {'));
    assert.ok(runExport.includes('setExporting(true);'));
    assert.ok(panelSrc.includes('<Button appearance="subtle" isDisabled={exporting} onClick={() => runExport(\'json\')}>'));
    assert.ok(panelSrc.includes('<Button appearance="subtle" isDisabled={exporting} onClick={() => runExport(\'csv\')}>'));
  });

  it('guards response, catch, and finally with exportGate', () => {
    assert.ok(panelSrc.includes('const exportGate = useRef(null);'));
    assert.ok(runExport.includes('const token = exportGate.current.begin();'));
    const guards = runExport.match(/exportGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guards.length, 3, 'response, catch, and finally check exportGate');
  });

  it('invalidates any in-flight export when filters change or a new decision is stored', () => {
    assert.ok(applyFilters.includes('invalidateExport();'), 'applyFilters invalidates in-flight export on ok');
    assert.ok(clearFilters.includes('invalidateExport();'), 'clearFilters invalidates in-flight export on ok');
    assert.ok(decide.includes('invalidateExport();'), 'decide invalidates in-flight export on new decision');
    const helper = blockOf(panelSrc, 'const invalidateExport = () => {');
    assert.ok(helper.includes('exportGate.current.begin();'));
    assert.ok(helper.includes('setExportDoc(null);'));
    assert.ok(helper.includes('setExporting(false);'));
  });
});

describe('project page export: latest-request gate across filter and batch changes', () => {
  const runExport = blockOf(projectSrc, 'const runExport = async (format) => {');
  const applyFilters = blockOf(projectSrc, 'const applyFilters = (next) => {');
  const clearFilters = blockOf(projectSrc, 'const clearFilters = async () => {');
  const nextBatch = blockOf(projectSrc, 'const nextBatch = () => {');
  const firstBatch = blockOf(projectSrc, 'const firstBatch = () => {');

  it('guards response, catch, and finally with exportGate', () => {
    assert.ok(projectSrc.includes('const exportGate = useRef(null);'));
    assert.ok(runExport.includes('const token = exportGate.current.begin();'));
    const guards = runExport.match(/exportGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guards.length, 3, 'response, catch, and finally check exportGate');
  });

  it('invalidates any in-flight export when filters or batches change', () => {
    assert.ok(applyFilters.includes('invalidateExport();'), 'applyFilters invalidates export on ok');
    assert.ok(clearFilters.includes('invalidateExport();'), 'clearFilters invalidates export on ok');
    assert.ok(nextBatch.includes('invalidateExport();'), 'nextBatch invalidates export on ok');
    assert.ok(firstBatch.includes('invalidateExport();'), 'firstBatch invalidates export on ok');
  });
});

describe('project page verify: latest-request gate and functional batch updater', () => {
  const runVerify = blockOf(projectSrc, 'const runVerify = async (verifyCursor) => {');

  it('guards response, catch, and finally with verifyGate', () => {
    assert.ok(projectSrc.includes('const verifyGate = useRef(null);'));
    assert.ok(runVerify.includes('const token = verifyGate.current.begin();'));
    const guards = runVerify.match(/verifyGate\.current\.isCurrent\(token\)/g) ?? [];
    assert.equal(guards.length, 3, 'response, catch, and finally check verifyGate');
  });

  it('uses a functional state updater for the batch counter', () => {
    assert.ok(
      runVerify.includes('setChain((prev) => ({ ...response, batch: verifyCursor ? (prev?.batch ?? 1) + 1 : 1 }));'),
      'batch counter uses prev state rather than render closure',
    );
  });

  it('gate semantics: an invalidated export cannot pop open a modal or clear exporting for a newer request', async () => {
    const gate = createLatestGate();
    let modal: string | null = null;
    let exporting = true;
    const oldToken = gate.begin();
    // Filter changes and invalidates the in-flight export.
    gate.begin();
    exporting = false;
    await Promise.resolve().then(() => {
      if (gate.isCurrent(oldToken)) {
        modal = 'stale-export';
        exporting = false;
      }
    });
    assert.equal(modal, null);
    assert.equal(exporting, false);
  });
});
