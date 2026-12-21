// 2.25.0: the policy form on the Configure page and the project page must never save
// built-in defaults over a stored policy just because the read failed or has not answered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POLICY_PERMISSIONS, POLICY_RISKS, policyFormFromResponse, policySaveBlock } from '../src/frontend/shared.js';

const src = (name: string) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');
const locale = JSON.parse(readFileSync(new URL('../locales/en-US.json', import.meta.url), 'utf8'));
const schema = JSON.parse(readFileSync(new URL('../schemas/risk-policy.schema.json', import.meta.url), 'utf8'));

test('form helper: enums match the risk-policy schema', () => {
  assert.deepEqual(POLICY_RISKS, schema.properties.approvalFromRisk.enum);
  assert.deepEqual(POLICY_PERMISSIONS, schema.properties.requirePermission.enum);
});

test('form helper: a stored policy fills the form exactly (allow-list and permission kept)', () => {
  const parsed = policyFormFromResponse({
    ok: true,
    source: 'project',
    policy: { schemaVersion: 'risk-policy/v1', approvalFromRisk: 'medium', allowedAccountIds: ['abc', '123'], requirePermission: 'ADMINISTER_PROJECTS' },
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.source, 'project');
  assert.deepEqual(parsed.form, { approvalFromRisk: 'medium', allowedAccountIds: 'abc, 123', requirePermission: 'ADMINISTER_PROJECTS' });
});

test('form helper: missing optional fields fall back the same way the server does', () => {
  const parsed = policyFormFromResponse({ ok: true, source: 'builtin', policy: { approvalFromRisk: 'high' } });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.form, { approvalFromRisk: 'high', allowedAccountIds: '', requirePermission: 'none' });
});

test('form helper: failed or malformed reads are failures, never defaults', () => {
  const bad: unknown[] = [
    undefined,
    null,
    'oops',
    { ok: false },
    { ok: false, errors: ['context_mismatch: wrong project'] },
    { ok: true },
    { ok: true, policy: null },
    { ok: true, policy: [] },
    { ok: true, policy: { approvalFromRisk: 'low' } },
    { ok: true, policy: { approvalFromRisk: 'HIGH' } },
    { ok: true, policy: { approvalFromRisk: 'high', requirePermission: 'ADMINISTER' } },
    { ok: 'true', policy: { approvalFromRisk: 'high' } },
  ];
  for (const response of bad) {
    const parsed = policyFormFromResponse(response);
    assert.equal(parsed.ok, false, JSON.stringify(response));
    assert.ok(!('form' in parsed), 'no form on failure: ' + JSON.stringify(response));
  }
  const withErrors = policyFormFromResponse({ ok: false, errors: ['A', '', 7, 'B'] });
  assert.equal(withErrors.ok, false);
  assert.equal(!withErrors.ok && withErrors.error, 'A B');
  assert.equal(!policyFormFromResponse({ ok: false }).ok && (policyFormFromResponse({ ok: false }) as { error: unknown }).error, null);
});

test('save block: Save is allowed only after a successful load', () => {
  assert.equal(policySaveBlock({ loadState: 'loading' }), 'loading');
  assert.equal(policySaveBlock({}), 'loading');
  assert.equal(policySaveBlock(), 'loading');
  assert.equal(policySaveBlock({ loadState: 'failed', access: { canEdit: true } }), 'load_failed');
  assert.equal(policySaveBlock({ loadState: 'loaded', access: { canEdit: false } }), 'read_only');
  assert.equal(policySaveBlock({ loadState: 'loaded', access: null, saving: true }), 'saving');
  assert.equal(policySaveBlock({ loadState: 'loaded', access: null }), null);
  assert.equal(policySaveBlock({ loadState: 'loaded', access: { canEdit: true } }), null);
  // A failed read beats read-only: the user must first see the real policy.
  assert.equal(policySaveBlock({ loadState: 'failed', access: { canEdit: false } }), 'load_failed');
});

/** Simulates the page: a form seeded with built-in defaults, a getPolicy read, then a Save click. */
const simulate = async (getPolicy: () => Promise<unknown>) => {
  const form = { approvalFromRisk: 'high', allowedAccountIds: '', requirePermission: 'none' };
  let loadState = 'loading';
  const saves: unknown[] = [];
  const click = () => {
    if (policySaveBlock({ loadState, access: { canEdit: true } })) return false;
    saves.push({ ...form });
    return true;
  };
  const clickedBeforeAnswer = click();
  await getPolicy()
    .then((response) => {
      const parsed = policyFormFromResponse(response);
      if (!parsed.ok) {
        loadState = 'failed';
        return;
      }
      Object.assign(form, parsed.form);
      loadState = 'loaded';
    })
    .catch(() => {
      loadState = 'failed';
    });
  const clickedAfter = click();
  return { clickedBeforeAnswer, clickedAfter, saves, loadState };
};

test('rehearsal: a thrown getPolicy (KVS hiccup) cannot save defaults over the stored policy', async () => {
  const run = await simulate(() => Promise.reject(new Error('KVS unavailable')));
  assert.equal(run.clickedBeforeAnswer, false);
  assert.equal(run.clickedAfter, false);
  assert.equal(run.loadState, 'failed');
  assert.deepEqual(run.saves, []);
});

test('rehearsal: a refused getPolicy (ok:false) cannot save defaults either', async () => {
  const run = await simulate(() => Promise.resolve({ ok: false, errors: ['context_mismatch'] }));
  assert.deepEqual(run.saves, []);
});

test('rehearsal: after a good read, Save sends the stored values, not the defaults', async () => {
  const run = await simulate(() =>
    Promise.resolve({ ok: true, source: 'default', policy: { approvalFromRisk: 'critical', allowedAccountIds: ['acc-1'], requirePermission: 'ADMINISTER_PROJECTS' } }),
  );
  assert.equal(run.clickedBeforeAnswer, false, 'a click before the read answered is ignored');
  assert.equal(run.clickedAfter, true);
  assert.deepEqual(run.saves, [{ approvalFromRisk: 'critical', allowedAccountIds: 'acc-1', requirePermission: 'ADMINISTER_PROJECTS' }]);
});

for (const [file, state] of [
  ['admin.jsx', 'loadState'],
  ['project.jsx', 'policyLoadState'],
] as const) {
  test(file + ': Save is disabled through policySaveBlock and a failed read offers Retry', () => {
    const text = src(file);
    assert.match(text, /import \{[^}]*policyFormFromResponse[^}]*\} from '\.\/shared';/);
    assert.match(text, /import \{[^}]*policySaveBlock[^}]*\} from '\.\/shared';/);
    assert.ok(text.includes("useState('loading')"), 'load state starts as loading');
    assert.ok(text.includes(state + " === 'failed'"), 'failed state is rendered');
    assert.ok(text.includes("t('ui.common.retryLoadPolicy')"), 'Retry button');
    assert.ok(text.includes("t('ui.common.policyLoadFailedSaveOff')"), 'explains why Save is off');
    // No Save button may be gated only by canEdit any more.
    assert.ok(!/onClick=\{save\} isDisabled=\{[^}]*canEdit/.test(text), 'Save is not gated by canEdit alone');
    assert.match(text, /onClick=\{save\} isDisabled=\{\w+ !== null\}/);
    // The save handler re-checks the block (a stale click cannot slip through).
    const start = text.indexOf('const save = async');
    const firstInvoke = text.indexOf("invoke('savePolicy'", start);
    assert.ok(text.slice(start, firstInvoke).includes('policySaveBlock('), 'save() re-checks before invoking');
    // The form is filled only from the parsed response.
    assert.ok(!/policy(?:Result)?\.approvalFromRisk \|\| 'high'/.test(text), 'no default-filling from a raw response');
  });
}

test('locale: new policy-load strings exist', () => {
  for (const key of ['policyLoadFailedTitle', 'policyLoadFailedSaveOff', 'retryLoadPolicy', 'savingPolicy']) {
    assert.equal(typeof locale.ui.common[key], 'string', key);
  }
  assert.equal(typeof locale.ui.project.policyLoadErrorFallback, 'string');
});
