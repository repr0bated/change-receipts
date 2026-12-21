import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLatestGate } from '../src/frontend/shared.js';

const src = (name: string) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');

/** Body of a top-level "const NAME = useCallback(" block, up to its closing "}, [...]);". */
const callbackBody = (text: string, name: string): string => {
  const start = text.indexOf('const ' + name + ' = useCallback(');
  assert.ok(start >= 0, name + ' callback exists');
  const end = text.indexOf('\n  }, [', start);
  assert.ok(end > start, name + ' callback closes');
  return text.slice(start, end);
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test('latest gate: only the newest token is current', () => {
  const gate = createLatestGate();
  const first = gate.begin();
  assert.equal(gate.isCurrent(first), true);
  const second = gate.begin();
  assert.notEqual(first, second);
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  assert.equal(gate.isCurrent(undefined), false);
  assert.equal(gate.isCurrent(0), false);
});

test('latest gate: separate gates do not share tokens', () => {
  const a = createLatestGate();
  const b = createLatestGate();
  const ta = a.begin();
  b.begin();
  b.begin();
  assert.equal(a.isCurrent(ta), true);
});

test('latest gate: an older response that resolves last does not overwrite the newer one', async () => {
  // Mirrors the panel load: Apply filter A, then Clear before A answers.
  const gate = createLatestGate();
  let shown: string | null = null;
  const load = (pending: Promise<string>) => {
    const token = gate.begin();
    return pending.then((value) => {
      if (gate.isCurrent(token)) shown = value;
    });
  };
  const filterA = deferred<string>();
  const cleared = deferred<string>();
  const doneA = load(filterA.promise);
  const doneClear = load(cleared.promise);
  cleared.resolve('all receipts');
  await doneClear;
  filterA.resolve('filter A receipts');
  await doneA;
  assert.equal(shown, 'all receipts');
});

test('latest gate: a stale failure does not replace fresh results with an error', async () => {
  const gate = createLatestGate();
  let error: string | null = null;
  let shown: string | null = null;
  const load = (pending: Promise<string>) => {
    const token = gate.begin();
    return pending.then(
      (value) => {
        if (gate.isCurrent(token)) shown = value;
      },
      (caught) => {
        if (gate.isCurrent(token)) error = String(caught);
      },
    );
  };
  const batch2 = deferred<string>();
  const batch1 = deferred<string>();
  const doneBatch2 = load(batch2.promise);
  const doneBatch1 = load(batch1.promise);
  batch1.resolve('batch 1');
  await doneBatch1;
  batch2.reject(new Error('timeout'));
  await doneBatch2;
  assert.equal(shown, 'batch 1');
  assert.equal(error, null);
});

for (const [file, call] of [
  ['index.jsx', "invoke('listReceipts'"],
  ['project.jsx', "invoke('listProjectReceipts'"],
] as const) {
  test(file + ': the list load is guarded so only the newest response updates the view', () => {
    const text = src(file);
    assert.match(text, /import \{[^}]*createLatestGate[^}]*\} from '\.\/shared';/);
    const body = callbackBody(text, 'load');
    assert.ok(body.includes(call), 'load calls ' + call);
    const begin = body.indexOf('listGate.current.begin()');
    assert.ok(begin >= 0 && begin < body.indexOf(call), 'token taken before the request');
    const thenAt = body.indexOf('.then(');
    const firstSetter = body.search(/\bset[A-Z]\w*\(/);
    const guard = body.indexOf('listGate.current.isCurrent(token)', thenAt);
    assert.ok(guard > thenAt && guard < firstSetter, 'success path checks the token before any state update');
    const catchAt = body.indexOf('.catch(');
    assert.ok(catchAt > 0 && body.indexOf('listGate.current.isCurrent(token)', catchAt) > catchAt, 'failure path checks the token');
  });
}

test('project.jsx: filter and batch reloads never re-read or overwrite the policy form', () => {
  const text = src('project.jsx');
  const load = callbackBody(text, 'load');
  assert.ok(!load.includes('getPolicy'), 'load does not fetch the policy');
  assert.ok(!/setApprovalFromRisk|setAllowedAccountIds|setRequirePermission|setPolicy\(/.test(load), 'load does not touch policy state');
  assert.equal(text.split("invoke('getPolicy'").length - 1, 1, 'getPolicy is read in exactly one place');
  const loadPolicy = callbackBody(text, 'loadPolicy');
  assert.ok(loadPolicy.includes("invoke('getPolicy'"));
  // loadPolicy is called only from the initial effect, not from Apply, Clear, or batch navigation.
  assert.equal(text.split('loadPolicy(key)').length - 1, 1);
  for (const handler of ['applyFilters', 'clearFilters', 'nextBatch', 'firstBatch', 'save']) {
    const start = text.indexOf('const ' + handler + ' = ');
    assert.ok(start > 0, handler + ' exists');
    const end = text.indexOf('\n  };', start);
    assert.ok(!text.slice(start, end).includes('loadPolicy'), handler + ' does not reload the policy');
  }
});
