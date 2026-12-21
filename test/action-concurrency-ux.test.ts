/**
 * Project batch pagination loading/lock-out and synchronous action concurrency guards (2.50.0).
 *
 * Before 2.50.0:
 * (1) Project page batch pagination (nextBatch / firstBatch) had no loading state, no disabled state,
 *     and no synchronous guard, so rapid double-clicks fired duplicate listProjectReceipts calls.
 * (2) Issue panel and project page guarded runExport, runVerify, and retryLoad only with React state,
 *     so rapid double-clicks before React committed a re-render could fire duplicate RPCs.
 * (3) Issue panel's "Check access again" button had no in-flight disabled state or synchronous guard.
 * (4) PolicyPreview's dry-run check() guarded only with React state (checking), allowing duplicate
 *     previewPolicy dry-run calls on rapid double-click.
 */
import assert from 'node:assert/strict';
import { describe, it, before } from 'node:test';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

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

function textOf(node: any): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node) return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node.children) return node.children.map(textOf).join('');
  return '';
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
  mod._compile(code, 'action-concurrency-bundle.cjs');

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
  env.findSpinners = () => env.renderer.root.findAll((n: any) => n.type === 'Spinner');
  env.findTextfield = (id: string) =>
    env.renderer.root.find((n: any) => n.type === 'Textfield' && n.props?.id === id);
  return env;
}

const DEFAULT_POLICY = {
  schemaVersion: 'risk-policy/v1',
  approvalFromRisk: 'high',
  allowedAccountIds: [],
  requirePermission: 'none',
};

const TRUNCATED_PROJECT_LIST = {
  ok: true,
  projectKey: 'DEMO',
  receipts: [],
  summaries: [],
  count: 0,
  stats: { total: 0, accepted: 0, rejected: 0, pending: 0, approved: 0, declined: 0, byRisk: {} },
  truncated: true,
  message: 'Showing first 100 issues.',
  nextCursor: 'cur-2',
};

const PENDING_RECEIPT = {
  receiptId: 'rcpt-pending-1',
  schemaVersion: 'receipt/v1',
  result: 'accepted',
  timestamp: '2026-12-20T12:00:00Z',
  input: { issueKey: 'DEMO-1', summary: 'Rotate keys', riskLevel: 'high', confidence: 0.9, reasons: ['Rotation'] },
  review: { status: 'pending' },
};

describe('project page: batch pagination & synchronous action concurrency guards', () => {
  let projectCode = '';
  before(async () => {
    projectCode = await bundleEntry('project.jsx');
  });

  async function mountProject(listResponse: any = TRUNCATED_PROJECT_LIST) {
    const env = createEnv(projectCode);
    await env.mount({ extension: { project: { key: 'DEMO' } } });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listProjectReceipts', listResponse);
    await env.resolveAll('getPolicy', { ok: true, policy: DEFAULT_POLICY, source: 'default' });
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('previewPolicy', { ok: true, matrix: [], summary: 'ok', reviewers: 'anyone' });
    return env;
  }

  it('rapid double-clicks on Load next batch and Back to first batch fire one call each and disable buttons while loading', async () => {
    const env = await mountProject();
    const before = env.all('listProjectReceipts').length;

    const nextBtn = env.findButtons("Load next batch of issues")[0];
    assert.ok(nextBtn, 'Load next batch button is rendered');
    assert.equal(Boolean(nextBtn.props.isDisabled), false);

    // Rapid double-click in the same act() before React commits batchLoading=true.
    await act(async () => {
      nextBtn.props.onClick();
      nextBtn.props.onClick();
    });

    assert.equal(env.all('listProjectReceipts').length, before + 1, 'second click ignored synchronously');
    assert.equal(env.findButtons("Load next batch of issues")[0].props.isDisabled, true, 'button disabled while loading');
    assert.ok(env.findSpinners().length >= 1, 'spinner shown while batch is loading');

    // Resolve batch 2 (now batch=2, Back to first batch is visible).
    await env.resolveAll('listProjectReceipts', { ...TRUNCATED_PROJECT_LIST, nextCursor: 'cur-3' });
    assert.equal(env.findButtons("Load next batch of issues")[0].props.isDisabled, false);

    const firstBtn = env.findButtons("Back to first batch")[0];
    assert.ok(firstBtn, 'Back to first batch button is rendered on batch 2');
    const beforeFirst = env.all('listProjectReceipts').length;

    await act(async () => {
      firstBtn.props.onClick();
      firstBtn.props.onClick();
    });

    assert.equal(env.all('listProjectReceipts').length, beforeFirst + 1, 'second Back to first batch click ignored');
    assert.equal(env.findButtons("Back to first batch")[0].props.isDisabled, true);
    assert.equal(env.findButtons("Load next batch of issues")[0].props.isDisabled, true);

    await env.resolveAll('listProjectReceipts', TRUNCATED_PROJECT_LIST);
    assert.equal(env.findButtons("Load next batch of issues")[0].props.isDisabled, false);
    await env.unmount();
  });

  it('navigating to another project while a batch load is in flight resets batchLoading cleanly', async () => {
    const env = await mountProject();
    const nextBtn = env.findButtons("Load next batch of issues")[0];

    await act(async () => {
      nextBtn.props.onClick();
    });
    const inFlightBatch = env.pending('listProjectReceipts')[0];
    assert.equal(env.findButtons("Load next batch of issues")[0].props.isDisabled, true);

    // Navigate to another project while batch load is still pending.
    await env.setContext({ extension: { project: { key: 'OTHER' } } });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    // Resolve the stale DEMO batch after navigation; it must not affect OTHER.
    await env.resolve(inFlightBatch, TRUNCATED_PROJECT_LIST);
    await env.resolveAll('listProjectReceipts', { ...TRUNCATED_PROJECT_LIST, projectKey: 'OTHER', nextCursor: 'other-2' });
    await env.resolveAll('getPolicy', { ok: true, policy: DEFAULT_POLICY, source: 'default' });
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('previewPolicy', { ok: true, matrix: [], summary: 'ok', reviewers: 'anyone' });

    const otherNext = env.findButtons("Load next batch of issues")[0];
    assert.ok(otherNext, 'Load next batch shown for OTHER');
    assert.equal(Boolean(otherNext.props.isDisabled), false, 'batchLoading reset on project navigation');
    await env.unmount();
  });

  it('rapid double-clicks on Export, Verify, and Retry load on project page fire only one request each', async () => {
    const env = await mountProject();

    const exportJson = env.findButtons("Export JSON")[0];
    const exportCsv = env.findButtons("Export CSV")[0];
    await act(async () => {
      exportJson.props.onClick();
      exportCsv.props.onClick();
    });
    assert.equal(env.all('exportProjectReceipts').length, 1, 'second export click before re-render ignored');
    await env.resolveAll('exportProjectReceipts', { ok: true, format: 'json', content: '[]', count: 0, issueCount: 0 });

    const verifyBtn = env.findButtons("Verify project chains")[0];
    await act(async () => {
      verifyBtn.props.onClick();
      verifyBtn.props.onClick();
    });
    assert.equal(env.all('verifyProjectReceipts').length, 1, 'second verify click before re-render ignored');
    await env.resolveAll('verifyProjectReceipts', { ok: true, message: 'All verified', broken: [] });

    // Trigger a refresh failure so Retry load banner appears.
    const nextBtn = env.findButtons("Load next batch of issues")[0];
    await act(async () => {
      nextBtn.props.onClick();
    });
    await env.resolveAll('listProjectReceipts', { ok: false, errors: ['KVS timeout'] });

    const retryBtn = env.findButtons("Try again")[0];
    assert.ok(retryBtn, 'Retry load button rendered on refresh failure');
    const beforeRetry = env.all('listProjectReceipts').length;
    await act(async () => {
      retryBtn.props.onClick();
      retryBtn.props.onClick();
    });
    assert.equal(env.all('listProjectReceipts').length, beforeRetry + 1, 'second Retry load click ignored');
    await env.resolveAll('listProjectReceipts', TRUNCATED_PROJECT_LIST);
    await env.unmount();
  });
});

describe('issue panel: synchronous concurrency guards on export, verify, retry, and access recheck', () => {
  let panelCode = '';
  before(async () => {
    panelCode = await bundleEntry('index.jsx');
  });

  async function mountPanel() {
    const env = createEnv(panelCode);
    await env.mount({ extension: { issue: { key: 'DEMO-1' } } });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listReceipts', {
      ok: true,
      receipts: [PENDING_RECEIPT],
      summaries: [],
      count: 1,
      stats: { total: 1, pending: 1 },
    });
    await env.resolveAll('decisionAccess', {
      ok: true,
      canDecide: false,
      retryable: true,
      reason: 'Jira permissions temporarily unavailable.',
    });
    return env;
  }

  it('rapid double-clicks on Export, Verify, Check access again, and Retry load fire one request each', async () => {
    const env = await mountPanel();

    // Check access again
    const accessBtn = env.findButtons("Check reviewer access again")[0];
    assert.ok(accessBtn, 'Check access again button rendered');
    assert.equal(Boolean(accessBtn.props.isDisabled), false);
    const beforeAccess = env.all('decisionAccess').length;
    await act(async () => {
      accessBtn.props.onClick();
      accessBtn.props.onClick();
    });
    assert.equal(env.all('decisionAccess').length, beforeAccess + 1, 'second Check access again click ignored');
    assert.equal(env.findButtons("Check reviewer access again")[0].props.isDisabled, true);
    await env.resolveAll('decisionAccess', { ok: true, canDecide: false, retryable: true, reason: 'Still busy' });
    assert.equal(env.findButtons("Check reviewer access again")[0].props.isDisabled, false);

    // Export
    const exportJson = env.findButtons("Export JSON")[0];
    const exportCsv = env.findButtons("Export CSV")[0];
    await act(async () => {
      exportJson.props.onClick();
      exportCsv.props.onClick();
    });
    assert.equal(env.all('exportReceipts').length, 1, 'second export click before re-render ignored');
    await env.resolveAll('exportReceipts', { ok: true, format: 'json', content: '[]', count: 0 });

    // Verify
    const verifyBtn = env.findButtons("Verify hash chain")[0];
    await act(async () => {
      verifyBtn.props.onClick();
      verifyBtn.props.onClick();
    });
    assert.equal(env.all('verifyReceipts').length, 1, 'second verify click before re-render ignored');
    await env.resolveAll('verifyReceipts', { ok: true, message: 'Verified' });

    // Trigger refresh failure via Clear filters -> failed listReceipts, then double-click Retry load
    const clearBtn = env.findButtons("Clear filters")[0];
    await act(async () => {
      clearBtn.props.onClick();
    });
    await env.resolveAll('clearSavedFilters', { ok: true });
    await env.resolveAll('listReceipts', { ok: false, errors: ['KVS unavailable'] });

    const retryBtn = env.findButtons("Try again")[0];
    assert.ok(retryBtn, 'Retry load button rendered on refresh failure');
    const beforeRetry = env.all('listReceipts').length;
    await act(async () => {
      retryBtn.props.onClick();
      retryBtn.props.onClick();
    });
    assert.equal(env.all('listReceipts').length, beforeRetry + 1, 'second Retry load click ignored');
    await env.resolveAll('listReceipts', { ok: true, receipts: [PENDING_RECEIPT], summaries: [], count: 1, stats: { total: 1, pending: 1 } });
    await env.unmount();
  });
});

describe('PolicyPreview: synchronous dry-run concurrency guard', () => {
  let adminCode = '';
  before(async () => {
    adminCode = await bundleEntry('admin.jsx');
  });

  it('rapid double-clicks on Check without recording fire one dry-run call, and input edits reset the guard', async () => {
    const env = createEnv(adminCode);
    await env.mount();
    await env.resolveAll('policyAccess', { ok: true, canEdit: true });
    await env.resolveAll('getPolicy', { ok: true, policy: DEFAULT_POLICY, source: 'default' });
    await env.resolveAll('previewPolicy', { ok: true, matrix: [], summary: 'ok', reviewers: 'anyone' });

    const checkBtn = env.findButtons("Check without recording")[0];
    assert.ok(checkBtn, 'Check without recording button rendered');
    const beforeCheck = env.all('previewPolicy').length;

    await act(async () => {
      checkBtn.props.onClick();
      checkBtn.props.onClick();
    });
    assert.equal(env.all('previewPolicy').length, beforeCheck + 1, 'second dry-run click ignored synchronously');
    assert.equal(env.findButtons("Check without recording")[0].props.isDisabled, true);

    // Edit summary while the first dry-run is still in flight: guard must reset so a new check can run.
    const summaryField = env.findTextfield('dryRunSummary');
    await act(async () => {
      summaryField.props.onChange({ target: { value: 'Updated proposal' } });
    });
    assert.equal(env.findButtons("Check without recording")[0].props.isDisabled, false);

    const afterEdit = env.all('previewPolicy').length;
    await act(async () => {
      env.findButtons("Check without recording")[0].props.onClick();
    });
    assert.equal(env.all('previewPolicy').length, afterEdit + 1, 'new dry-run fires after input edit');
    await env.resolveAll('previewPolicy', { ok: true, proposal: { result: 'accepted', reviewStatus: 'pending', message: 'Pending' } });
    await env.unmount();
  });
});
