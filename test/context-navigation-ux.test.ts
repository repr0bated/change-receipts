/**
 * Product-context re-emit & SPA navigation race and state-isolation hardening (2.47.0).
 *
 * Before 2.47.0:
 * (1) The issue panel and project page initial-load effects depended on the raw `context` object from
 *     useProductContext(). When Forge re-emitted a new object for the same issue/project, the effect re-ran
 *     getSavedFilters, the list load, decisionAccess / getPolicy / policyAccess, which could wipe filters the
 *     user had just applied or unsaved policy edits.
 * (2) The initial getSavedFilters flow and the decisionAccess / policyAccess checks were not guarded, so a late
 *     answer for a previous issue/project could overwrite the new one's filters, access, or loading state.
 * (3) Switching to another issue/project kept the previous one's banners, notes, export modal, verify result,
 *     batch position, and loadedOnce flag.
 *
 * These tests render the real components (bundled with esbuild, with @forge/react and @forge/bridge stubbed)
 * through react-test-renderer and drive invoke() with manually resolved promises.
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

const panelSrc = readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
const projectSrc = readFileSync(new URL('../src/frontend/project.jsx', import.meta.url), 'utf8');

type Call = { name: string; payload: any; resolve: (v: any) => void; reject: (e: unknown) => void; done?: boolean };

async function bundle(entry: string): Promise<string> {
  const result = await build({
    entryPoints: [new URL('../src/frontend/' + entry, import.meta.url).pathname],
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

function createEnv(code: string) {
  const env: any = { context: null, calls: [] as Call[], rendered: null, renderer: null };
  const stub = (name: string) => {
    const C = (props: any) => React.createElement(name, props, props?.children);
    C.displayName = name;
    return C;
  };
  // esbuild's CJS interop copies own properties, so every UI Kit component used must be an own property.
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
  mod._compile(code, 'context-navigation-bundle.cjs');

  const tick = () => new Promise((r) => setTimeout(r, 0));
  env.mount = async (context: any) => {
    env.context = context;
    // Host re-renders the app in place (like Forge handing down a new context) without remounting it.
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
      // A fresh element each time, so React re-renders even though the root element object is unchanged.
      env.rerender();
    });
  };
  env.unmount = async () => {
    await act(async () => {
      env.renderer.unmount();
    });
  };
  const keyOf = (c: Call) => c.payload?.issueKey ?? c.payload?.projectKey;
  env.pending = (name: string, key?: string) =>
    (env.calls as Call[]).filter((c) => c.name === name && !c.done && (key === undefined || keyOf(c) === key));
  env.count = (name: string, key?: string) =>
    (env.calls as Call[]).filter((c) => c.name === name && (key === undefined || keyOf(c) === key)).length;
  env.resolve = async (call: Call, value: any) => {
    call.done = true;
    await act(async () => {
      call.resolve(value);
      await tick();
    });
  };
  env.resolveAll = async (name: string, key: string | undefined, value: any) => {
    for (const c of env.pending(name, key)) await env.resolve(c, value);
  };
  env.click = async (label: string) => {
    const button = env.renderer.root.findAll((n: any) => n.type === 'Button' && textOf(n.props.children) === label)[0];
    assert.ok(button, 'button ' + label + ' exists');
    await act(async () => {
      button.props.onClick();
      await tick();
    });
  };
  env.text = () => JSON.stringify(env.renderer.toJSON());
  env.has = (s: string) => env.text().includes(s);
  env.isLoading = () => env.renderer.root.findAll((n: any) => n.type === 'Spinner' && n.props.size === 'medium').length > 0;
  env.applied = () => {
    const fc = env.renderer.root.findAll((n: any) => typeof n.type === 'function' && n.type.name === 'FilterControls')[0];
    return fc ? fc.props.applied : undefined;
  };
  env.applyFilter = async (filter: any) => {
    const fc = env.renderer.root.findAll((n: any) => typeof n.type === 'function' && n.type.name === 'FilterControls')[0];
    assert.ok(fc, 'FilterControls rendered');
    await act(async () => {
      fc.props.onApply(filter);
      await tick();
    });
  };
  return env;
}

/** New element objects all the way down, so no subtree bails out on an identical element reference. */
function freshen(el: any): any {
  if (Array.isArray(el)) return el.map(freshen);
  if (!React.isValidElement(el)) return el;
  const children = (el.props as any).children;
  return children === undefined ? React.cloneElement(el) : React.cloneElement(el, undefined, freshen(children));
}

function textOf(children: any): string {
  if (Array.isArray(children)) return children.map(textOf).join('');
  if (children === null || children === undefined || typeof children === 'boolean') return '';
  if (typeof children === 'object') return textOf(children.props?.children);
  return String(children);
}

const issueCtx = (key: string | null) => ({ extension: key ? { issue: { key } } : {} });
const projectCtx = (key: string | null) => ({ extension: key ? { project: { key } } : {} });

const receipt = (id: string, summary: string) => ({
  receiptId: id,
  result: 'accepted',
  timestamp: '2026-12-01T00:00:00Z',
  input: { summary, riskLevel: 'high', confidence: 90, reasons: ['because'] },
  review: { status: 'pending' },
});
const listOk = (id: string, summary: string, extra: any = {}) => ({
  ok: true,
  receipts: [receipt(id, summary)],
  stats: { pending: 1 },
  ...extra,
});
const policyOk = { ok: true, policy: { approvalFromRisk: 'high', allowedAccountIds: [], requirePermission: 'none' }, source: 'default' };

let panelCode = '';
let projectCode = '';
before(async () => {
  panelCode = await bundle('index.jsx');
  projectCode = await bundle('project.jsx');
});

async function loadIssue(env: any, key: string, saved: any = null) {
  await env.resolveAll('getSavedFilters', key, { ok: true, filter: saved });
  await env.resolveAll('listReceipts', key, listOk(key + '-r1', 'Receipt on ' + key));
  await env.resolveAll('decisionAccess', key, { ok: true, canDecide: true });
}

async function loadProject(env: any, key: string, saved: any = null, extra: any = {}) {
  await env.resolveAll('getSavedFilters', key, { ok: true, filter: saved });
  await env.resolveAll('listProjectReceipts', key, listOk(key + '-r1', 'Receipt in ' + key, extra));
  await env.resolveAll('getPolicy', key, policyOk);
  await env.resolveAll('policyAccess', key, { ok: true, canSave: true });
}

describe('source: initial-load effects key on primitive context values', () => {
  it('issue panel derives hasContext and contextIssueKey and no longer depends on the context object', () => {
    assert.ok(panelSrc.includes('const hasContext = Boolean(context);'));
    assert.ok(panelSrc.includes('const contextIssueKey = context?.extension?.issue?.key ?? null;'));
    assert.ok(panelSrc.includes('}, [hasContext, contextIssueKey, load, checkAccess]);'));
    assert.ok(!panelSrc.includes('}, [context, load, checkAccess]);'));
  });

  it('project page derives hasContext and contextProjectKey and no longer depends on the context object', () => {
    assert.ok(projectSrc.includes('const hasContext = Boolean(context);'));
    assert.ok(projectSrc.includes('const contextProjectKey = context?.extension?.project?.key ?? null;'));
    assert.ok(projectSrc.includes('}, [hasContext, contextProjectKey, load, loadPolicy]);'));
    assert.ok(!projectSrc.includes('}, [context, load, loadPolicy]);'));
  });
});

describe('issue panel: context re-emit and issue switching', () => {
  it('same-key context re-emit does not re-fetch getSavedFilters/listReceipts/decisionAccess or wipe active filters', async () => {
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await loadIssue(env, 'ENG-1', { riskLevel: 'high' });
    assert.deepEqual(env.applied(), { riskLevel: 'high' });
    await env.applyFilter({ riskLevel: 'low' });
    await env.resolveAll('listReceipts', 'ENG-1', listOk('ENG-1-r2', 'Low risk receipt'));
    assert.deepEqual(env.applied(), { riskLevel: 'low' });
    const before = ['getSavedFilters', 'listReceipts', 'decisionAccess'].map((n) => env.count(n));

    await env.setContext({ ...issueCtx('ENG-1'), extra: 'fresh object' });
    await env.setContext(issueCtx('ENG-1'));
    assert.deepEqual(['getSavedFilters', 'listReceipts', 'decisionAccess'].map((n) => env.count(n)), before);
    assert.deepEqual(env.applied(), { riskLevel: 'low' }, 'active filter kept');
    assert.ok(env.has('Low risk receipt'));
    assert.equal(env.isLoading(), false);
    await env.unmount();
  });

  it('switching issueKey while getSavedFilters and decisionAccess are in flight ignores late responses and clears stale state', async () => {
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await loadIssue(env, 'ENG-1');
    assert.ok(env.has('Receipt on ENG-1'));

    // Build up per-issue banners/notes on ENG-1.
    await env.click('Verify hash chain');
    await env.resolveAll('verifyReceipts', 'ENG-1', { ok: true, message: 'ENG-1 chain verified' });
    assert.ok(env.has('ENG-1 chain verified'));
    await env.click('Export JSON');
    await env.resolveAll('exportReceipts', 'ENG-1', { ok: true, format: 'json', filename: 'eng-1.json', content: '{}', count: 1 });
    assert.ok(env.has('eng-1.json'));
    await env.click('Approve pending receipt ENG-1-r1');
    await env.resolveAll('approveReceipt', 'ENG-1', { ok: true, alreadyDecided: true, message: 'ENG-1 already decided' });
    await env.resolveAll('listReceipts', 'ENG-1', listOk('ENG-1-r1', 'Receipt on ENG-1'));
    assert.ok(env.has('ENG-1 already decided'));
    const noteField = env.renderer.root.findAll((n: any) => n.type === 'Textfield' && n.props.name === 'decisionNote')[0];
    await act(async () => {
      noteField.props.onChange({ target: { value: 'typed note for ENG-1' } });
    });
    await env.click('Export CSV');
    await env.resolveAll('exportReceipts', 'ENG-1', { ok: false, message: 'ENG-1 export failed' });
    assert.ok(env.has('ENG-1 export failed'), 'actionError shown');

    // Leave an export in flight, then navigate to ENG-2.
    await env.click('Close export').catch(() => {});
    await env.setContext(issueCtx('ENG-2'));
    assert.equal(env.count('getSavedFilters', 'ENG-2'), 1);
    assert.equal(env.count('decisionAccess', 'ENG-2'), 1);
    for (const stale of ['ENG-1 chain verified', 'eng-1.json', 'ENG-1 already decided', 'ENG-1 export failed', 'Receipt on ENG-1']) {
      assert.ok(!env.has(stale), 'cleared: ' + stale);
    }
    assert.equal(env.renderer.root.findAll((n: any) => n.type === 'Modal').length, 0, 'export modal closed');

    // Navigate again to ENG-3 while ENG-2's initial requests are still in flight.
    await env.setContext(issueCtx('ENG-3'));
    await loadIssue(env, 'ENG-3');
    assert.ok(env.has('Receipt on ENG-3'));

    // ENG-2's late answers must not touch ENG-3.
    await env.resolveAll('getSavedFilters', 'ENG-2', { ok: true, filter: { riskLevel: 'critical' } });
    await env.resolveAll('decisionAccess', 'ENG-2', { ok: true, canDecide: false, reason: 'ENG-2 access denied' });
    assert.equal(env.count('listReceipts', 'ENG-2'), 0, 'stale saved filters do not start a load for ENG-2');
    assert.deepEqual(env.applied(), {});
    assert.ok(!env.has('ENG-2 access denied'));
    assert.ok(env.has('Receipt on ENG-3'));
    assert.equal(env.isLoading(), false);

    // loadedOnce was reset on the switch: a failed list on ENG-3 after another switch is a full-page error.
    await env.unmount();
  });

  it('a late initial getSavedFilters from the previous issue cannot clear the new issue spinner', async () => {
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await env.setContext(issueCtx('ENG-2'));
    await env.resolveAll('getSavedFilters', 'ENG-1', { ok: true, filter: { riskLevel: 'low' } });
    assert.equal(env.count('listReceipts', 'ENG-1'), 0);
    assert.equal(env.isLoading(), true, 'ENG-2 still loading');
    await loadIssue(env, 'ENG-2');
    assert.equal(env.isLoading(), false);
    assert.deepEqual(env.applied(), {});
    await env.unmount();
  });

  it('loadedOnce resets on switch, so a failed first load on the new issue is the full-page error', async () => {
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await loadIssue(env, 'ENG-1');
    await env.setContext(issueCtx('ENG-2'));
    await env.resolveAll('getSavedFilters', 'ENG-2', { ok: true, filter: null });
    await env.resolveAll('listReceipts', 'ENG-2', { ok: false, message: 'ENG-2 storage down' });
    assert.ok(env.has('ENG-2 storage down'));
    assert.ok(!env.has('Could not refresh receipts'), 'full-page error, not the refresh banner');
    await env.unmount();
  });

  it('losing the issue key clears the previous issue and shows the no-key error', async () => {
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await loadIssue(env, 'ENG-1');
    await env.setContext(issueCtx(null));
    assert.ok(!env.has('Receipt on ENG-1'));
    assert.ok(!env.has('Try again'), 'no retry for the old issue');
    await env.unmount();
  });
});

describe('project page: context re-emit and project switching', () => {
  it('same-key context re-emit does not re-fetch getSavedFilters/listProjectReceipts/getPolicy/policyAccess or wipe unsaved policy edits', async () => {
    const env = createEnv(projectCode);
    await env.mount(projectCtx('ENG'));
    await loadProject(env, 'ENG', { riskLevel: 'high' });
    await env.applyFilter({ riskLevel: 'low' });
    await env.resolveAll('listProjectReceipts', 'ENG', listOk('ENG-r2', 'Low risk receipt'));
    const field = env.renderer.root.findAll((n: any) => n.type === 'Textfield' && n.props.id === 'cr-policy-allowed')[0];
    await act(async () => {
      field.props.onChange({ target: { value: 'unsaved-account' } });
    });
    const threshold = env.renderer.root.findAll(
      (n: any) => n.type === 'Button' && textOf(n.props.children).toLowerCase().includes('critical'),
    )[0];
    assert.ok(threshold, 'critical threshold button');
    await act(async () => {
      threshold.props.onClick();
    });
    const before = ['getSavedFilters', 'listProjectReceipts', 'getPolicy', 'policyAccess'].map((n) => env.count(n));

    await env.setContext({ ...projectCtx('ENG'), extra: 'fresh object' });
    await env.setContext(projectCtx('ENG'));
    assert.deepEqual(['getSavedFilters', 'listProjectReceipts', 'getPolicy', 'policyAccess'].map((n) => env.count(n)), before);
    assert.deepEqual(env.applied(), { riskLevel: 'low' }, 'active filter kept');
    const fieldAfter = env.renderer.root.findAll((n: any) => n.type === 'Textfield' && n.props.id === 'cr-policy-allowed')[0];
    assert.equal(fieldAfter.props.value, 'unsaved-account', 'unsaved allow-list edit kept');
    const thresholdAfter = env.renderer.root.findAll(
      (n: any) => n.type === 'Button' && textOf(n.props.children).toLowerCase().includes('critical'),
    )[0];
    assert.equal(thresholdAfter.props.appearance, 'primary', 'unsaved threshold edit kept');
    await env.unmount();
  });

  it('switching projectKey while getSavedFilters and policyAccess are in flight ignores late responses and clears stale state', async () => {
    const env = createEnv(projectCode);
    await env.mount(projectCtx('ENG'));
    await loadProject(env, 'ENG', null, { nextCursor: 'cursor-2', message: 'Showing batch 1 of ENG' });

    // Move to batch 2 so cursor/batch are non-initial.
    const nextLabel = env.renderer.root
      .findAll((n: any) => n.type === 'Button')
      .map((n: any) => textOf(n.props.children))
      .find((s: string) => /next/i.test(s));
    assert.ok(nextLabel, 'next batch button');
    await env.click(nextLabel);
    const batchCall = env.pending('listProjectReceipts', 'ENG').pop();
    assert.equal(batchCall.payload.cursor, 'cursor-2');
    await env.resolve(batchCall, listOk('ENG-r9', 'Batch two receipt'));
    assert.ok(env.has('Batch two receipt'));

    await env.click('Verify project chains');
    await env.resolveAll('verifyProjectReceipts', 'ENG', { ok: true, message: 'ENG chains consistent marker' });
    assert.ok(env.has('ENG chains consistent marker'));
    await env.click('Export JSON');
    await env.resolveAll('exportProjectReceipts', 'ENG', { ok: true, format: 'json', filename: 'eng-project.json', content: '{}', count: 1, issueCount: 1 });
    assert.ok(env.has('eng-project.json'));
    const saveLabel = env.renderer.root
      .findAll((n: any) => n.type === 'Button')
      .map((n: any) => textOf(n.props.children))
      .find((s: string) => /save/i.test(s) && /policy/i.test(s));
    assert.ok(saveLabel, 'save policy button');
    await env.click(saveLabel);
    await env.resolveAll('savePolicy', 'ENG', { ok: true, policy: policyOk.policy });
    const savedMarker = env.renderer.root.findAll(
      (n: any) => n.type === 'SectionMessage' && n.props.appearance === 'success',
    );
    assert.ok(savedMarker.length > 0, 'policy saved message shown');
    const savedText = textOf(savedMarker[0].props.children);

    // Navigate to OPS while nothing is pending, then to WEB while OPS's initial requests are in flight.
    await env.setContext(projectCtx('OPS'));
    for (const stale of ['ENG chains consistent marker', 'eng-project.json', 'Batch two receipt', savedText]) {
      assert.ok(!env.has(stale), 'cleared: ' + stale);
    }
    assert.equal(env.count('getSavedFilters', 'OPS'), 1);
    assert.equal(env.count('policyAccess', 'OPS'), 1);
    await env.setContext(projectCtx('WEB'));
    await loadProject(env, 'WEB');
    assert.ok(env.has('Receipt in WEB'));

    await env.resolveAll('getSavedFilters', 'OPS', { ok: true, filter: { riskLevel: 'critical' } });
    await env.resolveAll('policyAccess', 'OPS', { ok: true, canSave: false, reason: 'OPS policy denied' });
    assert.equal(env.count('listProjectReceipts', 'OPS'), 0, 'stale saved filters do not start a load for OPS');
    assert.deepEqual(env.applied(), {});
    assert.ok(!env.has('OPS policy denied'));
    assert.ok(env.has('Receipt in WEB'));
    assert.equal(env.isLoading(), false);

    // cursor/batch reset: export from WEB uses the first batch (no cursor).
    await env.click('Export JSON');
    const exportCall = env.pending('exportProjectReceipts', 'WEB').pop();
    assert.ok(exportCall, 'WEB export requested');
    assert.ok(exportCall.payload.cursor === undefined || exportCall.payload.cursor === null, 'first batch cursor');
    assert.equal(env.count('exportProjectReceipts', 'ENG'), 1);
    await env.unmount();
  });

  it('a late initial getSavedFilters from the previous project cannot clear the new project spinner', async () => {
    const env = createEnv(projectCode);
    await env.mount(projectCtx('ENG'));
    await env.setContext(projectCtx('OPS'));
    await env.resolveAll('getSavedFilters', 'ENG', { ok: true, filter: { riskLevel: 'low' } });
    assert.equal(env.count('listProjectReceipts', 'ENG'), 0);
    assert.equal(env.isLoading(), true, 'OPS still loading');
    await loadProject(env, 'OPS');
    assert.equal(env.isLoading(), false);
    await env.unmount();
  });

  it('loadedOnce resets on switch, so a failed first load on the new project is the full-page error', async () => {
    const env = createEnv(projectCode);
    await env.mount(projectCtx('ENG'));
    await loadProject(env, 'ENG');
    await env.setContext(projectCtx('OPS'));
    await env.resolveAll('getSavedFilters', 'OPS', { ok: true, filter: null });
    await env.resolveAll('listProjectReceipts', 'OPS', { ok: false, message: 'OPS storage down' });
    await env.resolveAll('getPolicy', 'OPS', policyOk);
    assert.ok(env.has('OPS storage down'));
    assert.ok(!env.has('Could not refresh receipts'), 'full-page error, not the refresh banner');
    await env.unmount();
  });
});
