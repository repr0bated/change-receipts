/**
 * Issue panel concurrent per-receipt decision state & stale-filter reload hardening (2.48.0).
 *
 * Before 2.48.0:
 * (1) The issue panel tracked in-flight decisions with a single `busyId` string even though another
 *     pending receipt's buttons stayed enabled. Starting a decision on receipt B while receipt A was
 *     still in flight overwrote `busyId`, re-enabling receipt A's buttons and note field immediately;
 *     when A finished first, `setBusyId(null)` also re-enabled receipt B while B was still in flight.
 * (2) Rapid double-clicks on the same receipt before React committed a re-render could fire two
 *     concurrent `approveReceipt`/`declineReceipt` requests.
 * (3) `decide()` reloaded the trail using the `applied` filter captured in its closure when the
 *     decision began. If the user applied or cleared filters while the decision was in flight, the
 *     post-decision reload reverted the trail to the stale filter.
 * (4) The "Refresh limit" button invoked `load()` directly without tracking `refreshing`, allowing
 *     overlapping clicks while a refresh was already in flight.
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

type Call = { name: string; payload: any; resolve: (v: any) => void; reject: (e: unknown) => void; done?: boolean };

async function bundlePanel(): Promise<string> {
  const result = await build({
    entryPoints: [new URL('../src/frontend/index.jsx', import.meta.url).pathname],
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
  mod._compile(code, 'concurrent-decision-bundle.cjs');

  const tick = () => new Promise((r) => setTimeout(r, 0));
  env.mount = async (context: any) => {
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
  env.button = (label: string) =>
    env.renderer.root.findAll((n: any) => n.type === 'Button' && textOf(n.props.children) === label)[0];
  env.noteField = (receiptId: string) =>
    env.renderer.root.findAll((n: any) => n.type === 'Textfield' && n.props.id === `cr-note-${receiptId}`)[0];
  env.click = async (label: string) => {
    const btn = env.button(label);
    assert.ok(btn, `button "${label}" exists`);
    await act(async () => {
      btn.props.onClick();
      await tick();
    });
  };
  env.applyFilter = async (filter: any) => {
    const fc = env.renderer.root.findAll((n: any) => typeof n.type === 'function' && n.type.name === 'FilterControls')[0];
    assert.ok(fc, 'FilterControls rendered');
    await act(async () => {
      fc.props.onApply(filter);
      await tick();
    });
  };
  env.clearFilters = async () => {
    const fc = env.renderer.root.findAll((n: any) => typeof n.type === 'function' && n.type.name === 'FilterControls')[0];
    assert.ok(fc, 'FilterControls rendered');
    await act(async () => {
      fc.props.onClear();
      await tick();
    });
  };
  return env;
}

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

const issueCtx = (key: string) => ({ extension: { issue: { key } } });

const pendingReceipt = (id: string, summary: string, riskLevel = 'high') => ({
  receiptId: id,
  result: 'accepted',
  timestamp: '2026-12-20T00:00:00Z',
  input: { summary, riskLevel, confidence: 0.9, reasons: ['review required'] },
  review: { status: 'pending' },
});

const listResp = (receipts: any[], extra: Record<string, unknown> = {}) => ({
  ok: true,
  receipts,
  stats: {
    total: receipts.length,
    pending: receipts.filter((r) => r.review?.status === 'pending').length,
  },
  ...extra,
});

async function mountWithReceipts(code: string, issueKey: string, receipts: any[], extra: Record<string, unknown> = {}) {
  const env = createEnv(code);
  await env.mount(issueCtx(issueKey));
  await env.resolveAll('decisionAccess', { ok: true, canDecide: true });
  await env.resolveAll('getSavedFilters', { ok: true, filter: null });
  await env.resolveAll('listReceipts', listResp(receipts, extra));
  return env;
}

describe('concurrent per-receipt decisions and stale-filter reload hardening', () => {
  let panelCode = '';
  before(async () => {
    panelCode = await bundlePanel();
  });

  it('tracks busy state per receipt in source (no single busyId)', () => {
    assert.doesNotMatch(panelSrc, /\bbusyId\b/);
    assert.match(panelSrc, /busyIdsRef\.current\.has\(receiptId\)/);
    assert.match(panelSrc, /load\(issueKey, appliedRef\.current, false\)/);
  });

  it('deciding receipt B while receipt A is in flight keeps BOTH disabled, and A finishing does not re-enable B', async () => {
    const rA = pendingReceipt('r-A', 'Change A');
    const rB = pendingReceipt('r-B', 'Change B');
    const env = await mountWithReceipts(panelCode, 'ENG-1', [rA, rB]);

    // Start approving r-A: only r-A's controls become disabled; r-B stays enabled.
    await env.click('Approve pending receipt r-A');
    assert.equal(env.button('Approve pending receipt r-A').props.isDisabled, true);
    assert.equal(env.button('Decline pending receipt r-A').props.isDisabled, true);
    assert.equal(env.noteField('r-A').props.isDisabled, true);
    assert.equal(env.button('Approve pending receipt r-B').props.isDisabled, false);
    assert.equal(env.button('Decline pending receipt r-B').props.isDisabled, false);
    assert.equal(env.noteField('r-B').props.isDisabled, false);

    // Start declining r-B while r-A is still in flight: BOTH r-A and r-B stay disabled.
    await env.click('Decline pending receipt r-B');
    assert.equal(env.button('Approve pending receipt r-A').props.isDisabled, true);
    assert.equal(env.button('Decline pending receipt r-A').props.isDisabled, true);
    assert.equal(env.noteField('r-A').props.isDisabled, true);
    assert.equal(env.button('Approve pending receipt r-B').props.isDisabled, true);
    assert.equal(env.button('Decline pending receipt r-B').props.isDisabled, true);
    assert.equal(env.noteField('r-B').props.isDisabled, true);

    // r-A finishes first (suppose it failed so r-A stays pending): r-A re-enables, r-B STAYS disabled.
    const approveA = env.pending('approveReceipt')[0];
    await env.resolve(approveA, { ok: false, errors: ['Busy'] });
    await env.resolveAll('listReceipts', listResp([rA, rB]));

    assert.equal(env.button('Approve pending receipt r-A').props.isDisabled, false);
    assert.equal(env.noteField('r-A').props.isDisabled, false);
    assert.equal(env.button('Approve pending receipt r-B').props.isDisabled, true);
    assert.equal(env.button('Decline pending receipt r-B').props.isDisabled, true);
    assert.equal(env.noteField('r-B').props.isDisabled, true);

    // Now r-B finishes: r-B clears cleanly too.
    const declineB = env.pending('declineReceipt')[0];
    await env.resolve(declineB, { ok: false, errors: ['Busy'] });
    await env.resolveAll('listReceipts', listResp([rA, rB]));

    assert.equal(env.button('Approve pending receipt r-B').props.isDisabled, false);
    assert.equal(env.button('Decline pending receipt r-B').props.isDisabled, false);
    assert.equal(env.noteField('r-B').props.isDisabled, false);

    await env.unmount();
  });

  it('blocks rapid double-clicks on the same receipt before re-render via busyIdsRef', async () => {
    const rA = pendingReceipt('r-A', 'Change A');
    const env = await mountWithReceipts(panelCode, 'ENG-1', [rA]);

    const btn = env.button('Approve pending receipt r-A');
    await act(async () => {
      btn.props.onClick();
      btn.props.onClick();
    });
    assert.equal(env.all('approveReceipt').length, 1);

    await env.unmount();
  });

  it('post-decision reload uses the newest applied filter when filters change while decide() is in flight', async () => {
    const rA = pendingReceipt('r-A', 'Change A', 'critical');
    const env = await mountWithReceipts(panelCode, 'ENG-1', [rA]);

    // Start approving r-A with no filters applied.
    await env.click('Approve pending receipt r-A');
    const approveA = env.pending('approveReceipt')[0];
    assert.ok(approveA);

    // While approveReceipt is still in flight, user applies a riskLevel: 'critical' filter.
    await env.applyFilter({ riskLevel: 'critical' });
    const filterLoad = env.pending('listReceipts')[0];
    assert.equal(filterLoad.payload.riskLevel, 'critical');
    await env.resolve(filterLoad, listResp([rA]));

    // Now approveReceipt finishes and triggers its post-decision reload.
    // It MUST pass riskLevel: 'critical' (appliedRef.current), not the stale {} from when decide() started.
    await env.resolve(approveA, { ok: true, receipt: { ...rA, review: { status: 'approved' } } });
    const postDecisionLoad = env.pending('listReceipts')[0];
    assert.ok(postDecisionLoad, 'post-decision listReceipts called');
    assert.equal(postDecisionLoad.payload.riskLevel, 'critical');

    await env.resolve(postDecisionLoad, listResp([]));
    await env.unmount();
  });

  it('post-decision reload uses cleared filters when filters are cleared while decide() is in flight', async () => {
    const rA = pendingReceipt('r-A', 'Change A', 'high');
    const env = createEnv(panelCode);
    await env.mount(issueCtx('ENG-1'));
    await env.resolveAll('decisionAccess', { ok: true, canDecide: true });
    await env.resolveAll('getSavedFilters', { ok: true, filter: { riskLevel: 'high' } });
    await env.resolveAll('listReceipts', listResp([rA]));

    // Start approving r-A while riskLevel: 'high' is active.
    await env.click('Approve pending receipt r-A');
    const approveA = env.pending('approveReceipt')[0];

    // User clears filters while approveReceipt is still in flight.
    await env.clearFilters();
    await env.resolveAll('clearSavedFilters', { ok: true });
    await env.resolveAll('listReceipts', listResp([rA]));

    // Now approveReceipt completes: reload MUST NOT re-send riskLevel: 'high'.
    await env.resolve(approveA, { ok: true, receipt: { ...rA, review: { status: 'approved' } } });
    const postDecisionLoad = env.pending('listReceipts')[0];
    assert.ok(postDecisionLoad, 'post-decision listReceipts called');
    assert.equal(postDecisionLoad.payload.riskLevel, undefined);

    await env.resolve(postDecisionLoad, listResp([]));
    await env.unmount();
  });

  it('navigating to another issue clears busyIdsRef/busyIds so a same-id receipt on the new issue is usable', async () => {
    const r1 = pendingReceipt('r-same', 'Old issue change');
    const env = await mountWithReceipts(panelCode, 'ENG-1', [r1]);

    // Start approving r-same on ENG-1.
    await env.click('Approve pending receipt r-same');
    const oldApprove = env.pending('approveReceipt')[0];
    assert.equal(env.button('Approve pending receipt r-same').props.isDisabled, true);

    // Navigate to ENG-2 before oldApprove resolves.
    await env.setContext(issueCtx('ENG-2'));
    await env.resolveAll('decisionAccess', { ok: true, canDecide: true });
    await env.resolveAll('getSavedFilters', { ok: true, filter: null });
    await env.resolveAll('listReceipts', listResp([pendingReceipt('r-same', 'New issue change')]));

    // On ENG-2, r-same must be enabled and clickable.
    assert.equal(env.button('Approve pending receipt r-same').props.isDisabled, false);
    await env.click('Approve pending receipt r-same');
    assert.equal(env.all('approveReceipt').length, 2);
    assert.equal(env.button('Approve pending receipt r-same').props.isDisabled, true);

    // Late resolution of ENG-1's approveReceipt must NOT clear ENG-2's busy state.
    await env.resolve(oldApprove, { ok: true });
    assert.equal(env.button('Approve pending receipt r-same').props.isDisabled, true);

    await env.unmount();
  });

  it('Refresh limit button disables while refreshing so double-clicks do not fire duplicate loads', async () => {
    const rA = pendingReceipt('r-A', 'Change A');
    const env = await mountWithReceipts(panelCode, 'ENG-1', [rA], {
      rateLimit: { limited: true, used: 10, max: 10, remaining: 0, windowMinutes: 10 },
      rateLimitMessage: 'Rate limit reached.',
    });

    const beforeLoads = env.all('listReceipts').length;
    assert.equal(env.button('Refresh record limit').props.isDisabled, false);

    await env.click('Refresh record limit');
    assert.equal(env.button('Refresh record limit').props.isDisabled, true);
    assert.equal(env.all('listReceipts').length, beforeLoads + 1);

    // Clicking again while refreshing does not fire another listReceipts.
    await env.click('Refresh record limit');
    assert.equal(env.all('listReceipts').length, beforeLoads + 1);

    await env.resolveAll('listReceipts', listResp([rA], {
      rateLimit: { limited: true, used: 10, max: 10, remaining: 0, windowMinutes: 10 },
      rateLimitMessage: 'Rate limit reached.',
    }));
    assert.equal(env.button('Refresh record limit').props.isDisabled, false);

    await env.unmount();
  });
});
