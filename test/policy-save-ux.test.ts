/**
 * Policy save concurrency, input lock-out, and Configure-page lifecycle hardening (2.49.0).
 *
 * Before 2.49.0:
 * (1) Both admin.jsx and project.jsx guarded save() only with React state (saving / policySaving),
 *     so rapid double-clicks before React committed a re-render could fire duplicate savePolicy calls.
 * (2) Neither page disabled the risk-level buttons, permission buttons, or allowedAccountIds Textfield
 *     while a save was in flight; editing during save was silently overwritten when savePolicy resolved.
 * (3) admin.jsx (rendered under React.StrictMode) had no latest-request gate or unmount cleanup for
 *     policyAccess, no unmount cleanup for getPolicy, and no mounted guard on in-flight savePolicy.
 */
import assert from 'node:assert/strict';
import { describe, it, before } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

const adminSrc = readFileSync(new URL('../src/frontend/admin.jsx', import.meta.url), 'utf8');
const projectSrc = readFileSync(new URL('../src/frontend/project.jsx', import.meta.url), 'utf8');

type Call = { name: string; payload: any; resolve: (v: any) => void; reject: (e: unknown) => void; done?: boolean };

async function bundleEntry(file: string): Promise<string> {
  const result = await build({
    entryPoints: [new URL('../src/frontend/' + file, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', '@forge/react', '@forge/bridge'],
    loader: { '.json': 'json' },
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function freshen(el: any): any {
  if (!React.isValidElement(el)) return el;
  const props: any = el.props;
  if (props && 'children' in props) {
    const ch = Array.isArray(props.children) ? props.children.map(freshen) : freshen(props.children);
    return React.cloneElement(el, undefined, ch);
  }
  return React.cloneElement(el);
}

function createEnv(code: string) {
  const env: any = { context: null, calls: [] as Call[], rendered: null, renderer: null };
  const stub = (name: string) => {
    const C = (props: any) => React.createElement(name, props, props?.children);
    C.displayName = name;
    return C;
  };
  const forgeReact: any = {
    __esModule: true,
    render: (el: any) => {
      env.rendered = el;
    },
    useProductContext: () => env.context,
    useTranslation: () => ({ t: null, ready: false }),
    I18nProvider: ({ children }: any) => children,
  };
  for (const m of code.matchAll(/import_react\d+\.([A-Z]\w+)/g)) {
    if (!(m[1] in forgeReact)) forgeReact[m[1]] = stub(m[1]);
  }
  const bridge = {
    invoke: (name: string, payload: any) =>
      new Promise((resolve, reject) => {
        env.calls.push({ name, payload, resolve, reject });
      }),
    rovo: {},
  };
  const mod = new (Module as any)('bundle');
  mod.paths = (Module as any)._nodeModulePaths(new URL('..', import.meta.url).pathname);
  const orig = mod.require.bind(mod);
  mod.require = (id: string) => (id === '@forge/react' ? forgeReact : id === '@forge/bridge' ? bridge : orig(id));
  mod._compile(code, 'policy-save-bundle.cjs');

  const tick = () => new Promise((r) => setTimeout(r, 0));
  env.mount = async (context: any = null) => {
    env.context = context;
    const Host = () => {
      const [, setTick] = React.useState(0);
      env.rerender = () => setTick((n: number) => n + 1);
      return freshen(env.rendered);
    };
    await act(async () => {
      env.renderer = TestRenderer.create(React.createElement(Host));
    });
  };
  env.setContext = async (context: any) => {
    env.context = context;
    await act(async () => {
      env.rerender();
    });
  };
  env.unmount = async () => {
    await act(async () => {
      env.renderer.unmount();
    });
  };
  env.pending = (name: string) => (env.calls as Call[]).filter((c) => c.name === name && !c.done);
  env.all = (name: string) => (env.calls as Call[]).filter((c) => c.name === name);
  env.resolve = async (call: Call, value: any) => {
    call.done = true;
    await act(async () => {
      call.resolve(value);
      await tick();
    });
  };
  env.resolveAll = async (name: string, value: any) => {
    for (const c of env.pending(name)) await env.resolve(c, value);
  };
  env.findButtons = (label?: string) =>
    env.renderer.root
      .findAll((n: any) => n.type === 'Button')
      .filter((b: any) => !label || textOf(b).trim() === label);
  env.findTextfield = (id: string) =>
    env.renderer.root.find((n: any) => n.type === 'Textfield' && n.props?.id === id);
  env.text = () => textOf(env.renderer.root);
  return env;
}

function textOf(node: any): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node) return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node.children) return node.children.map(textOf).join('');
  return '';
}

const DEFAULT_POLICY = {
  schemaVersion: 'risk-policy/v1',
  approvalFromRisk: 'high',
  allowedAccountIds: [],
  requirePermission: 'none',
};

const EMPTY_PROJECT_LIST = {
  ok: true,
  projectKey: 'DEMO',
  receipts: [],
  summaries: [],
  stats: { total: 0, accepted: 0, rejected: 0, pending: 0, approved: 0, declined: 0, byRisk: { low: 0, medium: 0, high: 0, critical: 0 } },
  truncated: false,
};

let adminCode: string;
let projectCode: string;

before(async () => {
  [adminCode, projectCode] = await Promise.all([bundleEntry('admin.jsx'), bundleEntry('project.jsx')]);
});

describe('admin.jsx: policy save concurrency, input lock-out, and unmount lifecycle', () => {
  it('blocks rapid double-click on Save and disables policy inputs while savePolicy is in flight', async () => {
    const env = createEnv(adminCode);
    await env.mount();
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getPolicy', { ok: true, source: 'builtin', policy: DEFAULT_POLICY });
    await env.resolveAll('previewPolicy', { ok: true, policy: DEFAULT_POLICY, holds: ['high', 'critical'], people: [] });

    const saveBtn = env.findButtons('Save default policy')[0];
    assert.ok(saveBtn, 'Save default policy button is rendered');
    assert.equal(saveBtn.props.isDisabled, false);

    // Fire two rapid clicks before React re-renders.
    await act(async () => {
      saveBtn.props.onClick();
      saveBtn.props.onClick();
    });

    assert.equal(env.all('savePolicy').length, 1, 'synchronous savingRef blocks duplicate savePolicy');

    // All policy inputs must be disabled while saving is in flight.
    for (const label of ['medium', 'high', 'critical', 'Any signed-in user', 'Project admins only']) {
      const btn = env.findButtons(label)[0];
      assert.ok(btn, label + ' button exists');
      assert.equal(btn.props.isDisabled, true, label + ' button disabled while saving');
    }
    const allowedField = env.findTextfield('cr-admin-allowed');
    assert.equal(allowedField.props.isDisabled, true, 'allowedAccountIds textfield disabled while saving');
    assert.equal(env.findButtons('Saving…')[0].props.isDisabled, true, 'Save button disabled while saving');

    // Even a programmatic click/change while saving is ignored so draft cannot diverge from in-flight save.
    await act(async () => {
      env.findButtons('critical')[0].props.onClick();
      allowedField.props.onChange({ target: { value: 'acc-999' } });
    });
    assert.equal(env.findTextfield('cr-admin-allowed').props.value, '', 'edit ignored while save is in flight');

    // Finish save: inputs re-enable and saved banner appears.
    await env.resolve(env.pending('savePolicy')[0], {
      ok: true,
      policy: DEFAULT_POLICY,
    });
    assert.equal(env.findTextfield('cr-admin-allowed').props.isDisabled, false, 'textfield re-enabled after save');
    assert.equal(env.findButtons('critical')[0].props.isDisabled, false, 'risk button re-enabled after save');
    assert.ok(env.text().includes('Default policy saved'), 'saved banner shown');

    await env.unmount();
  });

  it('ignores late policyAccess, getPolicy, and savePolicy responses after unmount', async () => {
    const env = createEnv(adminCode);
    await env.mount();
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getPolicy', { ok: true, source: 'builtin', policy: DEFAULT_POLICY });
    await env.resolveAll('previewPolicy', { ok: true, policy: DEFAULT_POLICY, holds: ['high', 'critical'], people: [] });

    // Start a save, then unmount before it resolves.
    await act(async () => {
      env.findButtons('Save default policy')[0].props.onClick();
    });
    const inFlightSave = env.pending('savePolicy')[0];
    assert.ok(inFlightSave, 'savePolicy is in flight');

    await env.unmount();

    // Resolving after unmount must not throw.
    await env.resolve(inFlightSave, { ok: true, policy: DEFAULT_POLICY });
  });

  it('gates policyAccess with createLatestGate and cleans up on unmount', () => {
    assert.match(adminSrc, /const policyAccessGate = useRef\(null\);/);
    assert.match(adminSrc, /policyAccessGate\.current\.isCurrent\(token\)/);
    assert.match(adminSrc, /return \(\) => \{\s*policyAccessGate\.current\.begin\(\);\s*\};/);
    assert.match(adminSrc, /return \(\) => \{\s*policyGate\.current\.begin\(\);\s*\};/);
    assert.match(adminSrc, /const savingRef = useRef\(false\);/);
    assert.match(adminSrc, /const mountedRef = useRef\(true\);/);
  });
});

describe('project.jsx: policy save concurrency, input lock-out, and navigation reset', () => {
  it('blocks rapid double-click on Save project policy and disables policy inputs while saving', async () => {
    const env = createEnv(projectCode);
    await env.mount({ extension: { project: { key: 'DEMO' } } });
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listProjectReceipts', EMPTY_PROJECT_LIST);
    await env.resolveAll('getPolicy', { ok: true, source: 'builtin', policy: DEFAULT_POLICY });
    await env.resolveAll('previewPolicy', { ok: true, policy: DEFAULT_POLICY, holds: ['high', 'critical'], people: [] });

    const saveBtn = env.findButtons('Save project policy')[0];
    assert.ok(saveBtn, 'Save project policy button is rendered');
    assert.equal(saveBtn.props.isDisabled, false);

    // Rapid double-click before re-render.
    await act(async () => {
      saveBtn.props.onClick();
      saveBtn.props.onClick();
    });

    assert.equal(env.all('savePolicy').length, 1, 'synchronous policySavingRef blocks duplicate savePolicy');

    for (const label of [
      'Threshold medium',
      'Threshold high',
      'Threshold critical',
      'Any signed-in user',
      'Project admins only',
    ]) {
      const btn = env.findButtons(label)[0];
      assert.ok(btn, label + ' button exists');
      assert.equal(btn.props.isDisabled, true, label + ' button disabled while saving');
    }
    const allowedField = env.findTextfield('cr-policy-allowed');
    assert.equal(allowedField.props.isDisabled, true, 'allowedAccountIds textfield disabled while saving');

    // Programmatic edit while saving is ignored.
    await act(async () => {
      allowedField.props.onChange({ target: { value: 'acc-123' } });
    });
    assert.equal(env.findTextfield('cr-policy-allowed').props.value, '', 'edit ignored while saving');

    await env.resolve(env.pending('savePolicy')[0], { ok: true, policy: DEFAULT_POLICY });
    assert.equal(env.findTextfield('cr-policy-allowed').props.isDisabled, false, 'textfield re-enabled after save');
    assert.equal(env.findButtons('Threshold high')[0].props.isDisabled, false, 'risk button re-enabled after save');

    await env.unmount();
  });

  it('resets policySavingRef on project navigation so the new project can save immediately even if the old save lands late', async () => {
    const env = createEnv(projectCode);
    await env.mount({ extension: { project: { key: 'DEMO' } } });
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listProjectReceipts', EMPTY_PROJECT_LIST);
    await env.resolveAll('getPolicy', { ok: true, source: 'builtin', policy: DEFAULT_POLICY });
    await env.resolveAll('previewPolicy', { ok: true, policy: DEFAULT_POLICY, holds: ['high', 'critical'], people: [] });

    // Start saving on DEMO.
    await act(async () => {
      env.findButtons('Save project policy')[0].props.onClick();
    });
    const oldSave = env.pending('savePolicy')[0];
    assert.ok(oldSave, 'old project savePolicy is in flight');

    // Navigate to OTHER while old save is still in flight.
    await env.setContext({ extension: { project: { key: 'OTHER' } } });
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listProjectReceipts', { ...EMPTY_PROJECT_LIST, projectKey: 'OTHER' });
    await env.resolveAll('getPolicy', { ok: true, source: 'builtin', policy: DEFAULT_POLICY });
    await env.resolveAll('previewPolicy', { ok: true, policy: DEFAULT_POLICY, holds: ['high', 'critical'], people: [] });

    // New project's policy controls must be enabled and saveable right away.
    assert.equal(env.findTextfield('cr-policy-allowed').props.isDisabled, false, 'new project textfield is enabled');
    const newSaveBtn = env.findButtons('Save project policy')[0];
    assert.equal(newSaveBtn.props.isDisabled, false, 'new project save button is enabled');

    await act(async () => {
      newSaveBtn.props.onClick();
    });
    const newSave = env.pending('savePolicy').find((c: Call) => c.payload.projectKey === 'OTHER');
    assert.ok(newSave, 'new project savePolicy fired despite old project save still in flight');

    // Old project save resolves late: must not re-enable OTHER's form or clear OTHER's policySavingRef.
    await env.resolve(oldSave, { ok: true, policy: DEFAULT_POLICY });
    assert.equal(
      env.findTextfield('cr-policy-allowed').props.isDisabled,
      true,
      'late old-project save must not unlock new project while new save is still in flight',
    );

    // Finish new project save.
    await env.resolve(newSave, { ok: true, policy: DEFAULT_POLICY });
    assert.equal(env.findTextfield('cr-policy-allowed').props.isDisabled, false, 'new project unlocked when its save finishes');

    await env.unmount();
  });

  it('wires policySavingRef in project.jsx', () => {
    assert.match(projectSrc, /const policySavingRef = useRef\(false\);/);
    assert.match(projectSrc, /policySavingRef\.current = false;/);
  });
});
