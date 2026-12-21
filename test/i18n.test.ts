import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { catalogKeys, createT, format, lookup, placeholdersOf, pluralKey } from '../src/frontend/i18n-core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const en = JSON.parse(readFileSync(join(root, 'locales/en-US.json'), 'utf8'));
const manifest = readFileSync(join(root, 'manifest.yml'), 'utf8');
const frontendDir = join(root, 'src/frontend');
const jsxSources = readdirSync(frontendDir)
  .filter((name) => name.endsWith('.jsx'))
  .map((name) => ({ name, text: readFileSync(join(frontendDir, name), 'utf8') }));

const keysUsed = () => {
  const plain = new Set<string>();
  const plural = new Set<string>();
  const value = new Set<string>();
  for (const { text } of jsxSources) {
    for (const m of text.matchAll(/\bt(?:Ref\.current)?\(\s*'([a-zA-Z0-9_.-]+)'/g)) plain.add(m[1]);
    for (const m of text.matchAll(/\bt(?:Ref\.current)?\(\s*[^'()]*\?\s*'([a-zA-Z0-9_.-]+)'\s*:\s*'([a-zA-Z0-9_.-]+)'/g)) {
      plain.add(m[1]);
      plain.add(m[2]);
    }
    for (const m of text.matchAll(/'(ui\.[a-zA-Z0-9_.-]+)'/g)) {
      if (!/\.plural\(\s*$/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index)) &&
          !/\.value\(\s*$/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index))) {
        plain.add(m[1]);
      }
    }
    for (const m of text.matchAll(/\bt\.plural\(\s*'([a-zA-Z0-9_.-]+)'/g)) plural.add(m[1]);
    for (const m of text.matchAll(/\bt\.value\(\s*'([a-zA-Z0-9_.-]+)'/g)) value.add(m[1]);
  }
  for (const key of plural) plain.delete(key);
  for (const key of value) plain.delete(key);
  return { plain, plural, value };
};

test('en-US catalog: every leaf is a non-empty string with no control characters', () => {
  const keys = catalogKeys(en);
  assert.ok(keys.length > 100, `expected a full catalog, got ${keys.length} keys`);
  for (const key of keys) {
    const value = lookup(en, key) ?? '';
    assert.notEqual(lookup(en, key), null, key);
    assert.equal(typeof value, 'string', key);
    assert.ok(value.trim().length > 0 || key.endsWith('pendingSuffix'), `${key} is empty`);
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[\u0000-\u001f\u007f]/.test(value), `${key} has a control character`);
    assert.ok(!/[<>]/.test(value), `${key} looks like markup; chrome is plain text`);
  }
});

test('every key the UI Kit frontends use exists in the en-US catalog', () => {
  const { plain, plural, value } = keysUsed();
  assert.ok(plain.size > 80, `expected many chrome keys, found ${plain.size}`);
  for (const key of plain) assert.notEqual(lookup(en, key), null, `missing key ${key}`);
  for (const key of plural) {
    assert.notEqual(lookup(en, `${key}.one`), null, `missing ${key}.one`);
    assert.notEqual(lookup(en, `${key}.other`), null, `missing ${key}.other`);
    assert.deepEqual(
      placeholdersOf(lookup(en, `${key}.one`)),
      placeholdersOf(lookup(en, `${key}.other`)),
      `${key}: one/other placeholders differ`,
    );
  }
  for (const prefix of value) assert.equal(typeof en.ui.common[prefix.split('.').pop()!], 'object', prefix);
});

test('frontends have no hard-coded English chrome left in JSX text or string props', () => {
  for (const { name, text } of jsxSources) {
    const textNode = text.match(/(?<![=-])>\s*[A-Za-z][^<{}();=]*</);
    assert.ok(!textNode, `${name}: JSX text "${textNode?.[0]}" should use t()`);
    const prop = text.match(/\b(title|header|description|label|placeholder|searchPlaceholder)="[A-Za-z][a-z]/);
    assert.ok(!prop, `${name}: prop ${prop?.[0]} should use t()`);
  }
});

test('every app entry renders inside the Forge I18nProvider', () => {
  for (const name of ['index.jsx', 'project.jsx', 'admin.jsx']) {
    const text = jsxSources.find((source) => source.name === name)!.text;
    assert.match(text, /ForgeReconciler\.render\(<React\.StrictMode>\{withI18n\(<App \/>\)\}<\/React\.StrictMode>\);/, name);
  }
});

test('manifest: translations block points at en-US as default and module titles use catalog keys', () => {
  assert.match(manifest, /\ntranslations:\n {2}resources:\n {4}- key: en-US\n {6}path: locales\/en-US\.json\n {2}fallback:\n {4}default: en-US\n/);
  const titleKeys = [...manifest.matchAll(/\n\s+title:\n\s+i18n: ([a-zA-Z0-9_.-]+)\n/g)].map((m) => m[1]);
  assert.deepEqual(titleKeys, ['app.panel.title', 'app.project.title', 'app.admin.title']);
  assert.equal(lookup(en, 'app.panel.title'), 'Change Receipts');
  assert.equal(lookup(en, 'app.project.title'), 'Change Receipts');
  assert.equal(lookup(en, 'app.admin.title'), 'Change Receipts policy');
  for (const m of manifest.matchAll(/i18n: ([a-zA-Z0-9_.-]+)/g)) assert.notEqual(lookup(en, m[1]), null, m[1]);
});

test('format fills placeholders and leaves unknown or null ones visible', () => {
  assert.equal(format('Receipt {id}', { id: 'r-1' }), 'Receipt r-1');
  assert.equal(format('{a} and {b}', { a: 1 }), '1 and {b}');
  assert.equal(format('{a}', { a: null }), '{a}');
  assert.equal(format('{a}', { a: 0 }), '0');
  assert.equal(format('no vars', undefined), 'no vars');
  assert.equal(format(undefined as unknown as string, {}), '');
  // User text is inserted literally, never re-interpreted as a template.
  assert.equal(format('Reasons: {list}', { list: '{id} <b>x</b>' }), 'Reasons: {id} <b>x</b>');
  assert.equal(format('{toString}', {}), '{toString}');
});

test('lookup handles nested paths, flat keys, and non-strings', () => {
  assert.equal(lookup({ a: { b: 'x' } }, 'a.b'), 'x');
  assert.equal(lookup({ 'a.b': 'flat' }, 'a.b'), 'flat');
  assert.equal(lookup({ a: { b: { c: 'x' } } }, 'a.b'), null);
  assert.equal(lookup({ a: 'x' }, 'a.b'), null);
  assert.equal(lookup({ a: 'x' }, '__proto__.x'), null);
  assert.equal(lookup(null, 'a'), null);
});

test('createT: bundled English before Forge is ready, Forge translation when ready, safe on failure', () => {
  const englishOnly = createT(en);
  assert.equal(englishOnly('ui.panel.headingFor', { issueKey: 'CR-1' }), 'Change receipts for CR-1');
  assert.equal(englishOnly('ui.nope.missing'), 'ui.nope.missing');

  const forge = createT(en, (key: string, fallback: string) => (key === 'ui.panel.verifyChain' ? 'Hash-Kette prüfen' : fallback));
  assert.equal(forge('ui.panel.verifyChain'), 'Hash-Kette prüfen');
  assert.equal(forge('ui.panel.emptyHeader'), 'No receipts to show');

  const blank = createT(en, () => '');
  assert.equal(blank('ui.panel.emptyHeader'), 'No receipts to show');
  const throws = createT(en, () => {
    throw new Error('not ready');
  });
  assert.equal(throws('ui.panel.emptyHeader'), 'No receipts to show');
});

test('plural and value helpers', () => {
  const t = createT(en);
  assert.equal(pluralKey('x', 1), 'x.one');
  assert.equal(pluralKey('x', 0), 'x.other');
  assert.equal(t.plural('ui.panel.count', 1), '1 receipt');
  assert.equal(t.plural('ui.panel.count', 3), '3 receipts');
  assert.equal(t.plural('ui.common.exportCopy', 2, { format: 'csv' }), 'Copy the csv export below. 2 receipts included.');
  assert.equal(
    t.plural('ui.project.exportCopy', 1, { format: 'json', issues: t.plural('ui.project.exportIssues', 1) }),
    'Copy the json export below. 1 receipt from 1 issue included.',
  );
  assert.equal(t.value('ui.common.review', 'not_required'), 'not required');
  assert.equal(t.value('ui.common.risk', 'high'), 'high');
  assert.equal(t.value('ui.common.risk', 'extreme'), 'extreme');
  assert.equal(t.value('ui.common.risk', undefined), '');
});

test('English output of the shared filter helpers is unchanged', async () => {
  const t = createT(en);
  assert.equal(t('ui.filters.rangeInverted', { from: '2026-12-09', to: '2026-12-01' }),
    'From date (2026-12-09) is after To date (2026-12-01). Swap them or widen the range.');
  assert.equal(t('ui.filters.partDates', { from: t('ui.filters.any'), to: '2026-12-31' }), 'dates any to 2026-12-31 (UTC)');
  assert.equal(t('ui.panel.limitLine', { remaining: 7, max: 10, minutes: 10 }),
    'Record limit: 7 of 10 left in the current 10-minute window.');
  assert.equal(
    t('ui.project.statsLine', { total: t.plural('ui.project.statsTotal', 1), accepted: 1, rejected: 0, pending: 1, approved: 0, declined: 0 }),
    '1 receipt · 1 accepted · 0 rejected · 1 pending · 0 approved · 0 declined',
  );
});

test('offline verify hint is localized and gated to JSON exports in both panels', () => {
  const t = createT(en);
  assert.equal(
    t('ui.common.exportVerifyHint', {
      filename: 'change-receipts-ENG-42.json',
      command: 'npm run verify:export -- change-receipts-ENG-42.json',
    }),
    'Save this file as change-receipts-ENG-42.json, then verify its hash chain offline outside Jira with: npm run verify:export -- change-receipts-ENG-42.json',
  );
  for (const name of ['index.jsx', 'project.jsx']) {
    const src = jsxSources.find((source) => source.name === name)!.text;
    assert.match(src, /exportDoc.format === 'json' && exportDoc.verifyCommand/);
    assert.match(src, /ui.common.exportVerifyHint/);
  }
});

test('createT: Forge returning the raw key (ready but unresolved) falls back to bundled English', () => {
  // Live bug, production project page, 21 Dec 2026: Forge t() returned keys such as "ui.project.headingFor".
  const rawKey = createT(en, (key: string) => key);
  assert.equal(rawKey('ui.project.headingFor', { projectKey: 'MOBL' }), 'Change receipts for MOBL');
  assert.equal(rawKey('ui.project.statsHeading'), 'Stats');
  assert.equal(rawKey('ui.project.trendChartTitle', { from: '2026-12-08', to: '2026-12-21' }),
    'Receipts per day, 2026-12-08 to 2026-12-21 (UTC)');
  assert.equal(rawKey('ui.project.threshold', { level: rawKey.value('ui.common.risk', 'high') }),
    format(lookup(en, 'ui.project.threshold')!, { level: 'high' }));
  assert.equal(rawKey('ui.common.riskLozenge', { level: rawKey.value('ui.common.risk', 'low') }),
    format(lookup(en, 'ui.common.riskLozenge')!, { level: 'low' }));
  assert.equal(rawKey('ui.common.reviewLozenge', { status: rawKey.value('ui.common.review', 'approved') }),
    format(lookup(en, 'ui.common.reviewLozenge')!, { status: 'approved' }));
  assert.equal(rawKey('ui.common.receiptId', { id: 'r-1' }), format(lookup(en, 'ui.common.receiptId')!, { id: 'r-1' }));
  assert.equal(rawKey('ui.people.approvedBy', { name: 'Jeremy' }).includes('ui.'), false);

  // Every catalog key used by the project page renders English, never the key.
  for (const key of catalogKeys(en).filter((k: string) => k.startsWith('ui.'))) {
    const out = rawKey(key);
    assert.equal(out, lookup(en, key), key);
  }

  // Plurals: the suffixed key comes back raw.
  assert.equal(rawKey.plural('ui.project.statsTotal', 1), '1 receipt');
  assert.equal(rawKey.plural('ui.project.statsTotal', 4), '4 receipts');

  // Forge returns the unsuffixed plural base, or whitespace, or a non-string.
  const baseKey = createT(en, (key: string) => key.replace(/\.(one|other)$/, ''));
  assert.equal(baseKey.plural('ui.project.statsTotal', 2), '2 receipts');
  const spaces = createT(en, () => '   ');
  assert.equal(spaces('ui.project.statsHeading'), 'Stats');
  const nonString = createT(en, () => undefined as unknown as string);
  assert.equal(nonString('ui.project.statsHeading'), 'Stats');

  // A real Forge translation is still used.
  const german = createT(en, (key: string) => (key === 'ui.project.statsHeading' ? 'Statistik' : key));
  assert.equal(german('ui.project.statsHeading'), 'Statistik');
  assert.equal(german('ui.project.headingFor', { projectKey: 'MOBL' }), 'Change receipts for MOBL');

  // Unknown key: nothing better than the key exists, so it stays visible (unchanged behavior).
  assert.equal(rawKey('ui.nope.missing'), 'ui.nope.missing');
});

// 2.52.0: live bug on 2.51.0. Importing ../../locales/en-US.json directly was not bundled by Forge's UI Kit
// bundler as a plain nested catalog, so while loading the admin page showed "ui.admin.loading" and the project
// page review-status filter showed "not_required". The frontend now imports a generated ESM catalog module.
test('src/generated/en-us.js is generated from locales/en-US.json and matches it exactly (drift check)', async () => {
  const generated = await import('../src/generated/en-us.js');
  assert.deepEqual(generated.enUS, en);
  const text = readFileSync(join(root, 'src/generated/en-us.js'), 'utf8');
  assert.match(text, /Generated from \/locales\/en-US\.json\. Do not edit by hand\./);
  assert.match(text, /\nexport const enUS = \{/);
  assert.equal('default' in generated, false, 'catalog must be a named export, not a default export');
});

test('createT(enUS, null): bundled English while Forge i18n is not ready, never the raw key or value', async () => {
  const { enUS } = await import('../src/generated/en-us.js');
  const loading = createT(enUS, null);
  assert.equal(loading('ui.admin.loading'), 'Loading default policy…');
  assert.notEqual(loading('ui.admin.loading'), 'ui.admin.loading');
  assert.equal(loading.value('ui.common.review', 'not_required'), 'not required');
  assert.notEqual(loading.value('ui.common.review', 'not_required'), 'not_required');
});

test('createT({ default: enUS }, null) unwraps a module namespace object for keys and t.value', async () => {
  const { enUS } = await import('../src/generated/en-us.js');
  const wrapped = createT({ default: enUS }, null);
  assert.equal(wrapped('ui.admin.loading'), 'Loading default policy…');
  assert.equal(wrapped.value('ui.common.review', 'not_required'), 'not required');
  assert.equal(lookup({ default: enUS }, 'ui.admin.loading'), 'Loading default policy…');
  // Double wrapping (namespace of a namespace) is unwrapped too.
  assert.equal(createT({ default: { default: enUS } }, null)('ui.admin.loading'), 'Loading default policy…');
  // A plain catalog is left alone, and a wrapper whose default is not a catalog is not unwrapped.
  assert.equal(lookup(enUS, 'ui.admin.loading'), 'Loading default policy…');
  assert.equal(lookup({ default: { x: 1 } }, 'ui.admin.loading'), null);
});

test('src/frontend/i18n.jsx imports the generated catalog module, not a raw .json file', () => {
  const src = readFileSync(join(frontendDir, 'i18n.jsx'), 'utf8');
  assert.match(src, /import \{ enUS as en \} from '\.\.\/generated\/en-us';/);
  assert.doesNotMatch(src, /from\s+['"][^'"]+\.json['"]/);
  assert.doesNotMatch(src, /locales\/en-US\.json['"]/);
  for (const { name, text } of jsxSources) {
    assert.doesNotMatch(text, /from\s+['"][^'"]+\.json['"]/, name + ' imports a raw .json file');
  }
});
