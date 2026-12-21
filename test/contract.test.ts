/**
 * Contract test: manifest.yml (actions, Rovo agent, rovo:mcp tools, functions, resources),
 * src/index.ts handlers, the ActionPayload shape, and the JSON Schemas must stay in sync,
 * and every declared action input must actually be read by its handler.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { createActions } from '../src/app.js';
import { EXPORT_FORMATS, parseExportFormat } from '../src/core/export.js';
import { memoryStore } from '../src/core/storage.js';
import { changeProposalSchema, receiptFilterSchema } from '../src/generated/schemas.js';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

type Input = { title?: string; type?: string; required?: boolean; description?: string };
type Action = { key: string; name: string; function: string; actionVerb: string; description: string; inputs?: Record<string, Input> };
type Manifest = {
  app: { package?: { extraFiles?: string[] } };
  modules: {
    action: Action[];
    function: Array<{ key: string; handler: string }>;
    'rovo:agent': Array<{ key: string; prompt: string; actions: string[] }>;
    'rovo:mcp': Array<{ key: string; tools: string[] }>;
    'jira:issuePanel': Array<{ resource: string; resolver: { function: string } }>;
    'jira:projectPage': Array<{ resource: string; resolver: { function: string } }>;
    'jira:adminPage': Array<{ resource: string; resolver: { function: string } }>;
  };
  translations?: { resources: Array<{ key: string; path: string }> };
  permissions: { scopes: string[] };
  resources: Array<{ key: string; path: string }>;
};

const manifest = parse(read('manifest.yml')) as Manifest;
const actions = manifest.modules.action;
const actionByKey = new Map(actions.map((action) => [action.key, action]));
const agent = manifest.modules['rovo:agent'][0];
const prompt = agent.prompt;

/** The action set and verbs required by AGENTS.md. */
const SPEC_ACTIONS: Record<string, { verb: string; handler: string }> = {
  'record-change': { verb: 'CREATE', handler: 'recordChange' },
  'list-receipts': { verb: 'GET', handler: 'listReceipts' },
  'decide-receipt': { verb: 'UPDATE', handler: 'decideReceipt' },
  'verify-receipts': { verb: 'GET', handler: 'verifyReceipts' },
  'export-receipts': { verb: 'GET', handler: 'exportReceipts' },
  'list-project-receipts': { verb: 'GET', handler: 'listProjectReceipts' },
};

const FILTER_ACTIONS = ['list-receipts', 'export-receipts', 'list-project-receipts'];
const filterProps = receiptFilterSchema.properties as Record<string, { enum?: readonly string[]; maxLength?: number }>;

function indexExports(): Set<string> {
  const source = read('src/index.ts');
  const names = new Set<string>();
  for (const block of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of block[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

function actionPayloadKeys(): Set<string> {
  const source = read('src/app.ts');
  const block = source.match(/export type ActionPayload = \{([\s\S]*?)\n  context\?:/);
  assert.ok(block, 'ActionPayload type not found in src/app.ts');
  return new Set([...block[1].matchAll(/^\s{2}([a-zA-Z]+)\?:/gm)].map((m) => m[1]));
}

describe('manifest contract: actions, agent, MCP tools, functions', () => {
  it('declares exactly the six spec actions with the spec verbs', () => {
    assert.deepEqual(new Set(actionByKey.keys()), new Set(Object.keys(SPEC_ACTIONS)));
    for (const [key, spec] of Object.entries(SPEC_ACTIONS)) {
      assert.equal(actionByKey.get(key)?.actionVerb, spec.verb, key);
    }
  });

  it('agent actions and rovo:mcp tools are both exactly the action keys', () => {
    const keys = [...actionByKey.keys()].sort();
    assert.deepEqual([...agent.actions].sort(), keys);
    assert.equal(manifest.modules['rovo:mcp'].length, 1);
    assert.deepEqual([...manifest.modules['rovo:mcp'][0].tools].sort(), keys);
  });

  it('every action function maps to an index.ts export with the spec handler name', () => {
    const functions = new Map(manifest.modules.function.map((fn) => [fn.key, fn.handler]));
    const exported = indexExports();
    for (const action of actions) {
      const handler = functions.get(action.function);
      assert.ok(handler, `${action.key}: function ${action.function} is not declared`);
      assert.equal(handler, `index.${SPEC_ACTIONS[action.key].handler}`, action.key);
      assert.ok(exported.has(handler.replace(/^index\./, '')), `${handler} is not exported by src/index.ts`);
    }
    for (const handler of functions.values()) {
      assert.ok(exported.has(handler.replace(/^index\./, '')), `${handler} is not exported by src/index.ts`);
    }
  });

  it('UI modules use the resolver function and point at resources that exist', () => {
    const functions = new Set(manifest.modules.function.map((fn) => fn.key));
    const resources = new Map(manifest.resources.map((resource) => [resource.key, resource.path]));
    for (const kind of ['jira:issuePanel', 'jira:projectPage', 'jira:adminPage'] as const) {
      for (const module of manifest.modules[kind]) {
        assert.ok(functions.has(module.resolver.function), `${kind} resolver ${module.resolver.function}`);
        const path = resources.get(module.resource);
        assert.ok(path && existsSync(join(root, path)), `${kind} resource ${module.resource}`);
      }
    }
    for (const resource of manifest.translations?.resources ?? []) {
      assert.ok(existsSync(join(root, resource.path)), resource.path);
    }
    assert.deepEqual(manifest.app.package?.extraFiles, ['schemas/**']);
  });

  it('keeps only the three spec scopes', () => {
    assert.deepEqual([...manifest.permissions.scopes].sort(), ['read:jira-work', 'storage:app', 'write:jira-work']);
  });

  it('descriptions fit the 255-character limit and inputs use only allowed types', () => {
    for (const action of actions) {
      assert.ok(action.description.trim().length <= 255, `${action.key} description is ${action.description.length} chars`);
      for (const [name, input] of Object.entries(action.inputs ?? {})) {
        assert.ok(['string', 'integer', 'number', 'boolean'].includes(String(input.type)), `${action.key}.${name} type`);
        assert.equal(typeof input.required, 'boolean', `${action.key}.${name} required`);
        assert.ok(input.title && input.title.trim(), `${action.key}.${name} title`);
        assert.ok(input.description && input.description.trim(), `${action.key}.${name} description`);
      }
    }
  });

  it('every declared input is part of the ActionPayload the handlers read', () => {
    const payloadKeys = actionPayloadKeys();
    for (const action of actions) {
      for (const name of Object.keys(action.inputs ?? {})) {
        assert.ok(payloadKeys.has(name), `${action.key}.${name} is not in ActionPayload`);
      }
    }
  });

  it('the agent prompt names every action', () => {
    for (const key of actionByKey.keys()) {
      assert.ok(prompt.includes(key), key);
    }
  });
});

describe('manifest contract: inputs match the JSON Schemas', () => {
  it('record-change inputs are the change-proposal schema properties, with the same required set', () => {
    const inputs = actionByKey.get('record-change')?.inputs ?? {};
    const schemaProps = Object.keys(changeProposalSchema.properties);
    assert.deepEqual(Object.keys(inputs).sort(), [...schemaProps].sort());
    // issueKey is schema-required but optional as an input: the issue in view fills it in.
    const requiredInputs = Object.entries(inputs).filter(([, input]) => input.required).map(([name]) => name).sort();
    const schemaRequired = changeProposalSchema.required.filter((name) => name !== 'issueKey').sort();
    assert.deepEqual(requiredInputs, schemaRequired);
    assert.equal(inputs.issueKey.required, false);
    // reasons is an array in the schema but a string input (split on semicolons / new lines).
    const expectedType: Record<string, string> = { summary: 'string', description: 'string', riskLevel: 'string', confidence: 'number', reasons: 'string', issueKey: 'string' };
    for (const [name, input] of Object.entries(inputs)) {
      assert.equal(input.type, expectedType[name], `record-change.${name}`);
    }
  });

  it('list, export, and project list declare every receipt-filter property as an optional string input', () => {
    const props = Object.keys(filterProps).sort();
    for (const key of FILTER_ACTIONS) {
      const inputs = actionByKey.get(key)?.inputs ?? {};
      for (const prop of props) {
        assert.ok(inputs[prop], `${key} is missing filter input ${prop}`);
        assert.equal(inputs[prop].type, 'string', `${key}.${prop}`);
        assert.equal(inputs[prop].required, false, `${key}.${prop}`);
      }
    }
  });

  it('enum input descriptions list every schema value', () => {
    const enumSources: Record<string, readonly string[]> = {
      riskLevel: changeProposalSchema.properties.riskLevel.enum,
      result: filterProps.result.enum ?? [],
      reviewStatus: filterProps.reviewStatus.enum ?? [],
      format: EXPORT_FORMATS,
    };
    assert.deepEqual([...(filterProps.riskLevel.enum ?? [])], [...enumSources.riskLevel]);
    for (const action of actions) {
      for (const [name, input] of Object.entries(action.inputs ?? {})) {
        const values = enumSources[name];
        if (!values) continue;
        for (const value of values) {
          assert.ok(input.description?.includes(value), `${action.key}.${name} description does not mention ${value}`);
        }
      }
    }
  });
});

describe('manifest contract: error codes the agent must handle', () => {
  /** Codes that ask the agent to do something specific; each needs a prompt line. */
  const PROMPTED = [
    'issue_busy',
    'permission_unavailable',
    'missing_issue_key',
    'invalid_issue_key',
    'missing_receipt_id',
    'ambiguous_receipt_id',
    'receipt_not_found',
    'missing_decision',
    'invalid_decision',
    'note_too_long',
    'invalid_format',
    'issue_not_visible',
    'project_not_visible',
    'already_decided',
    'receipt_not_pending',
    'not_signed_in',
    'not_on_allow_list',
    'missing_permission',
    'storage_unavailable',
  ];
  /** Codes covered by "If the action returns an error, quote it", or not reachable from string inputs. */
  const QUOTE_ONLY = ['allowed', 'invalid_note'];

  it('every structured code in src is either in the prompt or deliberately quote-only', () => {
    const files = ['src/app.ts', 'src/core/review.ts', 'src/core/decide-input.ts', 'src/core/issue-key.ts', 'src/core/export.ts', 'src/core/permissions.ts', 'src/core/rovo-access.ts'];
    const codes = new Set<string>();
    for (const file of files) {
      for (const match of read(file).matchAll(/code: '([a-z_]+)'/g)) codes.add(match[1]);
    }
    assert.ok(codes.size >= PROMPTED.length);
    for (const code of codes) {
      assert.ok(PROMPTED.includes(code) || QUOTE_ONLY.includes(code), `unclassified code ${code}`);
    }
    for (const code of PROMPTED) {
      assert.ok(codes.has(code), `${code} is no longer returned by src`);
      assert.ok(prompt.includes(code), `agent prompt does not mention ${code}`);
    }
  });
});

function setup() {
  const comments: string[] = [];
  const store = memoryStore();
  const app = createActions({
    store,
    postComment: async (_issueKey, text) => {
      comments.push(text);
      return { ok: true };
    },
    hasProjectPermission: async () => true,
    now: () => Date.parse('2026-12-08T05:00:00Z'),
    log: () => undefined,
  });
  return { app, store, comments };
}

const handlerFor = (app: ReturnType<typeof createActions>, key: string) =>
  ({
    'list-receipts': app.listReceipts,
    'export-receipts': app.exportReceipts,
    'list-project-receipts': app.listProjectReceipts,
  })[key] as (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

const BAD_FILTER: Record<string, string> = {
  riskLevel: 'urgent',
  result: 'maybe',
  reviewStatus: 'shipped',
  decidedBy: 'x'.repeat(129),
  query: 'q'.repeat(201),
  fromDate: '2026-02-30',
  toDate: 'yesterday',
};

describe('manifest contract: every declared input is honored at runtime', () => {
  it('has a bad-value probe for every filter property', () => {
    assert.deepEqual(Object.keys(BAD_FILTER).sort(), Object.keys(filterProps).sort());
  });

  for (const key of FILTER_ACTIONS) {
    for (const [prop, bad] of Object.entries(BAD_FILTER)) {
      it(`${key} rejects an invalid ${prop} instead of ignoring it`, async () => {
        const { app } = setup();
        const scope = key === 'list-project-receipts' ? { projectKey: 'ENG' } : { issueKey: 'ENG-42' };
        const result = await handlerFor(app, key)({ ...scope, [prop]: bad });
        assert.equal(result.ok, false, `${key}.${prop}`);
        const errors = (result.filterErrors as string[] | undefined) ?? [];
        assert.ok(errors.some((error) => error.includes(prop)), `${key}.${prop}: ${errors.join(' | ')}`);
      });
    }
  }

  it('record-change reads every required input (missing one gives a rejected receipt naming it)', async () => {
    const full = { issueKey: 'ENG-42', summary: 'Rotate the token', riskLevel: 'low', confidence: 0.5, reasons: 'Shared token' };
    const inputs = actionByKey.get('record-change')?.inputs ?? {};
    for (const [name, input] of Object.entries(inputs)) {
      if (!input.required) continue;
      const { app } = setup();
      const payload: Record<string, unknown> = { ...full };
      delete payload[name];
      const result = await app.recordChange(payload);
      const receipt = result.receipt as { result: string; errors?: string[] };
      assert.equal(receipt.result, 'rejected', name);
      assert.ok(receipt.errors?.some((error) => error.includes(name)), `${name}: ${receipt.errors?.join(' | ')}`);
    }
  });

  it('record-change stores the optional description input', async () => {
    const { app } = setup();
    const result = await app.recordChange({ issueKey: 'ENG-42', summary: 'S', description: 'Longer text', riskLevel: 'low', confidence: 0.5, reasons: 'R' });
    assert.equal((result.receipt as { input: { description?: string } }).input.description, 'Longer text');
  });

  it('verify-receipts reads projectKey (project scope) and rejects a malformed one', async () => {
    const { app } = setup();
    const project = await app.verifyReceipts({ projectKey: 'ENG' });
    assert.equal(project.scope, 'project');
    const bad = await app.verifyReceipts({ projectKey: 'not a key!' });
    assert.equal(bad.ok, false);
  });

  it('decide-receipt reads receiptId, decision, and note', async () => {
    const { app } = setup();
    const recorded = await app.recordChange({ issueKey: 'ENG-42', summary: 'S', riskLevel: 'high', confidence: 0.8, reasons: 'R' });
    const id = (recorded.receipt as { receiptId: string }).receiptId;
    const context = { accountId: 'acc-1' };
    assert.equal((await app.decideFromPayload({ issueKey: 'ENG-42', decision: 'approve', context })).code, 'missing_receipt_id');
    assert.equal((await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: id, context })).code, 'missing_decision');
    assert.equal((await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: id, decision: 'approve', note: 'n'.repeat(501), context })).code, 'note_too_long');
    const ok = await app.decideFromPayload({ issueKey: 'ENG-42', receiptId: id, decision: 'approve', note: 'Looks right', context });
    assert.equal(ok.ok, true);
    assert.equal((ok.receipt as { review?: { note?: string } }).review?.note, 'Looks right');
  });
});

describe('export format input', () => {
  it('accepts json and csv with light coercion and defaults to json', () => {
    for (const [value, format] of [
      [undefined, 'json'],
      [null, 'json'],
      ['', 'json'],
      ['  ', 'json'],
      ['JSON', 'json'],
      ['.json', 'json'],
      ['application/json', 'json'],
      [' CSV ', 'csv'],
      ['.csv', 'csv'],
      ['text/csv', 'csv'],
    ] as const) {
      assert.deepEqual(parseExportFormat(value), { ok: true, format }, String(value));
    }
  });

  it('refuses other formats with a sanitized received value', () => {
    for (const value of ['xml', 'pdf', 'xlsx', 'csv please', 'json,csv']) {
      const parsed = parseExportFormat(value);
      assert.equal(parsed.ok, false, value);
      if (!parsed.ok) {
        assert.equal(parsed.code, 'invalid_format');
        assert.match(parsed.message, /nothing was exported/);
      }
    }
    const control = parseExportFormat('x\u0000ml\n');
    assert.equal(control.ok, false);
    if (!control.ok) assert.doesNotMatch(control.received, /[\u0000-\u001f]/);
    const long = parseExportFormat('z'.repeat(500));
    assert.equal(long.ok, false);
    if (!long.ok) assert.ok(long.received.length <= 40);
  });

  it('export-receipts refuses an unsupported format instead of silently returning JSON', async () => {
    const { app } = setup();
    await app.recordChange({ issueKey: 'ENG-42', summary: 'S', riskLevel: 'low', confidence: 0.5, reasons: 'R' });
    const result = await app.exportReceipts({ issueKey: 'ENG-42', format: 'xml' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'invalid_format');
    assert.equal(result.received, 'xml');
    assert.deepEqual(result.allowedFormats, ['json', 'csv']);
    assert.equal(result.content, undefined);
    const csv = await app.exportReceipts({ issueKey: 'ENG-42', format: 'CSV' });
    assert.equal(csv.ok, true);
    assert.equal(csv.format, 'csv');
    assert.equal(csv.filename, 'change-receipts-ENG-42.csv');
    const fallback = await app.exportReceipts({ issueKey: 'ENG-42' });
    assert.equal(fallback.format, 'json');
  });

  it('the project export refuses an unsupported format before scanning', async () => {
    const { app } = setup();
    const result = await app.exportProjectReceipts({ projectKey: 'ENG', format: 'pdf' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'invalid_format');
    const csv = await app.exportProjectReceipts({ projectKey: 'ENG', format: 'csv' });
    assert.equal(csv.ok, true);
    assert.equal(csv.format, 'csv');
  });

  it('a missing issue key is still reported before the format', async () => {
    const { app } = setup();
    const result = await app.exportReceipts({ format: 'xml' });
    assert.equal(result.code, 'missing_issue_key');
  });
});
