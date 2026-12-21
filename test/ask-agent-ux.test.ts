/**
 * Ask-the-agent (useRovoAgent) concurrency, unmount, and SPA context-navigation hardening (2.53.0).
 *
 * Before 2.53.0:
 * (1) useRovoAgent had no synchronous in-flight guard and AskAgent / AskAgentAboutReceipt buttons
 *     were not disabled while rovo.open was pending, so rapid double-clicks fired duplicate rovo.open calls.
 * (2) useRovoAgent was not scoped to the active issueKey / projectKey, so a Rovo open error from one
 *     issue or project stayed visible after SPA navigation to another, and a late rejection from the
 *     previous view could overwrite the new view's state.
 * (3) Unmounting while rovo.open was pending still ran state updates when the promise settled.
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

type InvokeCall = { name: string; payload: any; resolve: (v: any) => void; reject: (e: unknown) => void; done?: boolean };
type OpenCall = { payload: any; resolve: () => void; reject: (e: unknown) => void; done?: boolean };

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

function createEnv(code: string, opts: { rovoEnabled?: boolean } = {}) {
  const env: any = {
    context: null,
    calls: [] as InvokeCall[],
    openCalls: [] as OpenCall[],
    rovoEnabled: opts.rovoEnabled ?? true,
    rendered: null,
    renderer: null,
  };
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
    rovo: {
      isEnabled: async () => env.rovoEnabled,
      open: (payload: any) =>
        new Promise<void>((resolve, reject) => {
          env.openCalls.push({ payload, resolve, reject });
        }),
    },
  };
  const mod = new (Module as any)('bundle');
  mod.paths = (Module as any)._nodeModulePaths(new URL('..', import.meta.url).pathname);
  const orig = mod.require.bind(mod);
  mod.require = (id: string) => (id === '@forge/react' ? forgeReact : id === '@forge/bridge' ? bridge : orig(id));
  mod._compile(code, 'ask-agent-ux-bundle.cjs');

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
      await tick();
    });
  };
  env.setContext = async (context: any) => {
    env.context = context;
    await act(async () => {
      env.rerender();
      await tick();
    });
  };
  env.unmount = async () => {
    await act(async () => {
      env.renderer.unmount();
      await tick();
    });
  };
  env.resolveAllInvokes = async (responses: Record<string, any>) => {
    for (const c of env.calls as InvokeCall[]) {
      if (c.done) continue;
      if (c.name in responses) {
        c.done = true;
        await act(async () => {
          c.resolve(responses[c.name]);
          await tick();
        });
      }
    }
  };
  env.resolveOpen = async (call: OpenCall) => {
    call.done = true;
    await act(async () => {
      call.resolve();
      await tick();
    });
  };
  env.rejectOpen = async (call: OpenCall, err: unknown) => {
    call.done = true;
    await act(async () => {
      call.reject(err);
      await tick();
    });
  };
  env.findButton = (label: string) =>
    env.renderer.root.findAllByType('Button').find((b: any) => textOf(b.props.children).trim() === label);
  env.text = () => textOf(env.renderer.toJSON());
  env.tick = tick;
  return env;
}

const samplePendingReceipt = {
  receiptId: 'abc-123',
  schemaVersion: '1.0.0',
  result: 'accepted',
  timestamp: '2026-12-21T12:00:00Z',
  input: {
    issueKey: 'DEMO-1',
    summary: 'Raise cache TTL',
    riskLevel: 'high',
    confidence: 0.85,
    reasons: ['Traffic spike'],
  },
  event: {
    riskLevel: 'high',
    confidence: 0.85,
    reasons: ['Traffic spike'],
  },
  review: { status: 'pending' },
};

const panelResponses = (issueKey: string) => ({
  getSavedFilters: { ok: true, filter: {} },
  decisionAccess: { ok: true, allowed: true, reason: 'Allowed' },
  listReceipts: {
    ok: true,
    issueKey,
    receipts: [samplePendingReceipt],
    count: 1,
    stats: { total: 1, accepted: 1, rejected: 0, pending: 1, approved: 0, declined: 0, notRequired: 0 },
  },
});

const projectResponses = (projectKey: string) => ({
  getSavedFilters: { ok: true, filter: {} },
  policyAccess: { ok: true, allowed: true, reason: 'Allowed' },
  getPolicy: {
    ok: true,
    source: 'default',
    policy: { approvalFromRisk: 'high', allowedAccountIds: [], requirePermission: 'none' },
  },
  previewPolicy: {
    ok: true,
    matrix: [],
    summary: 'High and critical require approval.',
    reviewers: 'Any signed-in user',
  },
  listProjectReceipts: {
    ok: true,
    projectKey,
    receipts: [samplePendingReceipt],
    count: 1,
    stats: { total: 1, accepted: 1, rejected: 0, pending: 1, approved: 0, declined: 0, notRequired: 0 },
    truncated: false,
    nextCursor: null,
  },
});

describe('Ask-the-agent (useRovoAgent) UX hardening', () => {
  let panelCode = '';
  let projectCode = '';

  before(async () => {
    [panelCode, projectCode] = await Promise.all([bundleEntry('index.jsx'), bundleEntry('project.jsx')]);
  });

  it('issue panel: rapid double-click on Ask-the-agent buttons fires one rovo.open and disables buttons while in flight', async () => {
    const env = createEnv(panelCode);
    await env.mount({ extension: { issue: { key: 'DEMO-1' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-1'));
    await env.resolveAllInvokes(panelResponses('DEMO-1'));

    const recordBtn = env.findButton('Record a proposal with the Rovo agent');
    const receiptBtn = env.findButton('Ask the agent about this pending receipt');
    assert.ok(recordBtn, 'Record a change button rendered');
    assert.ok(receiptBtn, 'Ask why pending button rendered');
    assert.equal(recordBtn.props.isDisabled, false);
    assert.equal(receiptBtn.props.isDisabled, false);

    // Rapid double-click + clicking a second agent button before rovo.open settles.
    await act(async () => {
      recordBtn.props.onClick();
      recordBtn.props.onClick();
      receiptBtn.props.onClick();
      await env.tick();
    });

    assert.equal(env.openCalls.length, 1, 'only one rovo.open call fired');
    assert.equal(env.findButton('Record a proposal with the Rovo agent').props.isDisabled, true, 'top button disabled while opening');
    assert.equal(env.findButton('Ask the agent about this pending receipt').props.isDisabled, true, 'receipt button disabled while opening');

    await env.resolveOpen(env.openCalls[0]);
    assert.equal(env.findButton('Record a proposal with the Rovo agent').props.isDisabled, false, 'top button re-enabled after settle');
    assert.equal(env.findButton('Ask the agent about this pending receipt').props.isDisabled, false, 'receipt button re-enabled after settle');
  });

  it('issue panel: SPA navigation to another issue clears stale agent error and drops late failures from previous issue', async () => {
    const env = createEnv(panelCode);
    await env.mount({ extension: { issue: { key: 'DEMO-1' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-1'));
    await env.resolveAllInvokes(panelResponses('DEMO-1'));

    // Trigger an open failure on DEMO-1.
    await act(async () => {
      env.findButton('Record a proposal with the Rovo agent').props.onClick();
      await env.tick();
    });
    await env.rejectOpen(env.openCalls[0], new Error('Sidebar busy on DEMO-1'));
    assert.match(env.text(), /Sidebar busy on DEMO-1/);

    // Re-emitting a new context object for the SAME issue keeps the banner.
    await env.setContext({ extension: { issue: { key: 'DEMO-1' } } });
    assert.match(env.text(), /Sidebar busy on DEMO-1/);

    // Navigating to DEMO-2 clears the stale banner immediately.
    await env.setContext({ extension: { issue: { key: 'DEMO-2' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-2'));
    await env.resolveAllInvokes(panelResponses('DEMO-2'));
    assert.doesNotMatch(env.text(), /Sidebar busy on DEMO-1/);

    // Start a request on DEMO-2, then navigate to DEMO-3 before it rejects.
    await act(async () => {
      env.findButton('Record a proposal with the Rovo agent').props.onClick();
      await env.tick();
    });
    assert.equal(env.openCalls.length, 2);

    await env.setContext({ extension: { issue: { key: 'DEMO-3' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-3'));
    await env.resolveAllInvokes(panelResponses('DEMO-3'));
    assert.equal(env.findButton('Record a proposal with the Rovo agent').props.isDisabled, false, 'DEMO-3 button is enabled immediately');

    await env.rejectOpen(env.openCalls[1], new Error('Late failure from DEMO-2'));
    assert.doesNotMatch(env.text(), /Late failure from DEMO-2/, 'late error from DEMO-2 never leaks onto DEMO-3');
  });

  it('project page: rapid double-click fires one rovo.open and switching projects clears stale error', async () => {
    const env = createEnv(projectCode);
    await env.mount({ extension: { project: { key: 'DEMO' } } });
    await env.resolveAllInvokes(projectResponses('DEMO'));
    await env.resolveAllInvokes(projectResponses('DEMO'));

    const summaryBtn = env.findButton('Ask for a project summary');
    assert.ok(summaryBtn, 'Summarize project button rendered');

    await act(async () => {
      summaryBtn.props.onClick();
      summaryBtn.props.onClick();
      await env.tick();
    });
    assert.equal(env.openCalls.length, 1, 'only one rovo.open call fired on project page');
    assert.equal(env.findButton('Ask for a project summary').props.isDisabled, true);

    await env.rejectOpen(env.openCalls[0], new Error('Project sidebar failed'));
    assert.match(env.text(), /Project sidebar failed/);
    assert.equal(env.findButton('Ask for a project summary').props.isDisabled, false);

    // Switch project: stale error clears.
    await env.setContext({ extension: { project: { key: 'OTHER' } } });
    await env.resolveAllInvokes(projectResponses('OTHER'));
    await env.resolveAllInvokes(projectResponses('OTHER'));
    assert.doesNotMatch(env.text(), /Project sidebar failed/);
  });

  it('issue panel: rovo_disabled hides buttons, shows warning, and clears warning on navigation while staying disabled', async () => {
    const env = createEnv(panelCode);
    await env.mount({ extension: { issue: { key: 'DEMO-1' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-1'));
    await env.resolveAllInvokes(panelResponses('DEMO-1'));

    // Site turns Rovo off before click.
    env.rovoEnabled = false;
    await act(async () => {
      env.findButton('Record a proposal with the Rovo agent').props.onClick();
      await env.tick();
    });
    assert.equal(env.openCalls.length, 0, 'rovo.open not called when isEnabled returned false');
    assert.equal(env.findButton('Record a proposal with the Rovo agent'), undefined, 'agent buttons hidden when Rovo disabled');
    assert.match(env.text(), /Rovo is not turned on for this site/i);

    // Switching issues clears the banner while keeping buttons hidden.
    await env.setContext({ extension: { issue: { key: 'DEMO-2' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-2'));
    await env.resolveAllInvokes(panelResponses('DEMO-2'));
    assert.equal(env.findButton('Record a proposal with the Rovo agent'), undefined);
    assert.doesNotMatch(env.text(), /Rovo is not turned on for this site/i);
  });

  it('unmounting while rovo.open is pending settles cleanly without throwing', async () => {
    const env = createEnv(panelCode);
    await env.mount({ extension: { issue: { key: 'DEMO-1' } } });
    await env.resolveAllInvokes(panelResponses('DEMO-1'));
    await env.resolveAllInvokes(panelResponses('DEMO-1'));

    await act(async () => {
      env.findButton('Record a proposal with the Rovo agent').props.onClick();
      await env.tick();
    });
    assert.equal(env.openCalls.length, 1);

    await env.unmount();
    await env.rejectOpen(env.openCalls[0], new Error('Unmounted failure'));
  });
});
