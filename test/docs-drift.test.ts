/**
 * Docs-drift guard (13 Dec 2026): the public and status docs must keep matching the code.
 *
 * - package.json `version` == every "Current version: X.Y.Z" claim in STATUS.md, LIVE_STATUS.md,
 *   SUBMISSION.md, and README.md (each of those docs must make that claim), and the LIVE_STATUS.md
 *   Development/Production deployment rows name that version.
 * - Every Rovo action key and every rovo:mcp tool in manifest.yml is named in README.md and SUBMISSION.md.
 * - Every action in manifest.yml maps to a JSON Schema in schemas/ that covers its data inputs.
 * - LICENSE is Apache-2.0 with a Jeremy Hobson copyright, and package.json agrees.
 * - SUBMISSION.md has no company/startup framing and mentions 3tched at most once (prior art);
 *   README.md, DEMO_PLAN.md, and the agent prompt do not mention it at all.
 * - SUBMISSION.md covers every field the Codegeist 2026 rules ask for.
 * - UI copy never offers a recording path the UI does not have (only Rovo / MCP record receipts).
 *
 * Fix the docs when this fails; do not loosen the checks.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

type Input = { type?: string };
type Action = { key: string; inputs?: Record<string, Input> };
type Manifest = {
  modules: {
    action: Action[];
    'rovo:agent': Array<{ key: string; prompt: string; actions: string[] }>;
    'rovo:mcp': Array<{ key: string; name: string; tools: string[] }>;
  };
};

const manifest = parse(read('manifest.yml')) as Manifest;
const pkg = JSON.parse(read('package.json')) as { version: string; license: string; author: string };
const actionKeys = manifest.modules.action.map((action) => action.key);
const mcpTools = manifest.modules['rovo:mcp'].flatMap((mcp) => mcp.tools);
const agentActions = manifest.modules['rovo:agent'].flatMap((agent) => agent.actions);

const VERSION_CLAIM = /Current version:\s*\**\s*v?(\d+\.\d+\.\d+)/g;
const VERSION_DOCS = ['STATUS.md', 'LIVE_STATUS.md', 'SUBMISSION.md', 'README.md'];

describe('docs drift: version', () => {
  for (const doc of VERSION_DOCS) {
    it(`${doc} claims the package.json version (${pkg.version}) as current`, () => {
      const claims = [...read(doc).matchAll(VERSION_CLAIM)].map((m) => m[1]);
      assert.ok(claims.length > 0, `${doc} must state "Current version: ${pkg.version}"`);
      for (const claim of claims) {
        assert.equal(claim, pkg.version, `${doc} claims ${claim} as current; package.json is ${pkg.version}`);
      }
    });
  }

  it('LIVE_STATUS.md deployment record rows name the package.json version', () => {
    const live = read('LIVE_STATUS.md');
    for (const env of ['Development', 'Production']) {
      const row = new RegExp('^\\| ' + env + ' \\| environment id[^\\n]*?version \\*\\*(\\d+\\.\\d+\\.\\d+)\\*\\*', 'm').exec(live);
      assert.ok(row, 'LIVE_STATUS.md must have a "| ' + env + ' | environment id ... version **X.Y.Z**" row');
      assert.equal(row[1], pkg.version, env + ' row says ' + row[1] + '; package.json is ' + pkg.version + ' (update the row after each deploy)');
    }
  });

  it('STATUS.md headline "Version **X** is on development" matches package.json', () => {
    const headline = /Version \*\*(\d+\.\d+\.\d+)\*\* is on development/.exec(read('STATUS.md'));
    if (headline) assert.equal(headline[1], pkg.version);
  });
});

describe('docs drift: Rovo actions and MCP tools', () => {
  it('the agent and the MCP module list exactly the manifest actions', () => {
    assert.deepEqual([...agentActions].sort(), [...actionKeys].sort());
    assert.deepEqual([...mcpTools].sort(), [...actionKeys].sort());
  });

  for (const doc of ['README.md', 'SUBMISSION.md']) {
    it(`${doc} names every Rovo action key and rovo:mcp tool`, () => {
      const text = read(doc);
      for (const key of new Set([...actionKeys, ...mcpTools, ...agentActions])) {
        assert.match(text, new RegExp(`\\b${key}\\b`), `${doc} does not mention ${key}`);
      }
      for (const mcp of manifest.modules['rovo:mcp']) {
        assert.ok(text.includes('rovo:mcp'), `${doc} does not mention rovo:mcp`);
        assert.ok(text.includes(mcp.name), `${doc} does not name the MCP server "${mcp.name}"`);
      }
      assert.ok(text.includes('rovo:agent'), `${doc} does not mention rovo:agent`);
    });

    it(`${doc} does not claim a different number of actions than the manifest has`, () => {
      const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
      const text = read(doc);
      for (const m of text.matchAll(/\b(?:same|all|the)\s+(\w+)\s+(?:Rovo\s+)?actions\b/gi)) {
        const n = words.indexOf(m[1].toLowerCase());
        const digits = /^\d+$/.test(m[1]) ? Number(m[1]) : n;
        if (digits >= 0) {
          assert.equal(digits, actionKeys.length, `${doc} says "${m[0]}" but the manifest has ${actionKeys.length} actions`);
        }
      }
    });
  }
});

/**
 * Which schema in schemas/ governs each action's data inputs. Routing inputs (which issue, which
 * project, which page, which receipt, output format) are not data and are listed separately.
 * Adding an action to manifest.yml without adding it here fails the test.
 */
const ACTION_SCHEMAS: Record<string, { schema: string; path: string[]; routing: string[] }> = {
  'record-change': { schema: 'change-proposal.schema.json', path: [], routing: [] },
  'list-receipts': { schema: 'receipt-filter.schema.json', path: [], routing: ['issueKey'] },
  'export-receipts': { schema: 'receipt-filter.schema.json', path: [], routing: ['issueKey', 'format'] },
  'list-project-receipts': { schema: 'receipt-filter.schema.json', path: [], routing: ['projectKey', 'cursor'] },
  // decision approve/decline becomes review.status approved/declined; note is review.note.
  'decide-receipt': { schema: 'receipt.schema.json', path: ['properties', 'review'], routing: ['issueKey', 'receiptId', 'decision'] },
  // verify reads only routing inputs and checks receipt.integrity (prevHash/hash/reviewHash).
  'verify-receipts': { schema: 'receipt.schema.json', path: ['properties', 'integrity'], routing: ['issueKey', 'projectKey', 'cursor'] },
};

describe('docs drift: every action has a matching JSON Schema', () => {
  it('every manifest action is mapped, and nothing else is', () => {
    assert.deepEqual(Object.keys(ACTION_SCHEMAS).sort(), [...actionKeys].sort());
  });

  for (const action of manifest.modules.action) {
    it(`${action.key} inputs are covered by its schema`, () => {
      const entry = ACTION_SCHEMAS[action.key];
      assert.ok(entry, `no schema mapping for ${action.key}`);
      const file = join('schemas', entry.schema);
      assert.ok(existsSync(join(root, file)), `${file} is missing`);
      let node = JSON.parse(read(file)) as Record<string, unknown>;
      for (const step of entry.path) node = node[step] as Record<string, unknown>;
      const properties = (node.properties ?? {}) as Record<string, unknown>;
      assert.ok(Object.keys(properties).length > 0, `${file} ${entry.path.join('.')} has no properties`);
      for (const input of Object.keys(action.inputs ?? {})) {
        if (entry.routing.includes(input)) continue;
        assert.ok(input in properties, `${action.key} input "${input}" is not a property of ${file} ${entry.path.join('.')}`);
      }
      for (const routing of entry.routing) {
        assert.ok(routing in (action.inputs ?? {}), `${action.key} no longer has routing input ${routing}; update ACTION_SCHEMAS`);
      }
    });
  }

  it('decide-receipt decisions land on review.status values in the receipt schema', () => {
    const receipt = JSON.parse(read('schemas/receipt.schema.json'));
    const statuses: string[] = receipt.properties.review.properties.status.enum;
    assert.ok(statuses.includes('approved') && statuses.includes('declined'));
  });
});

describe('docs drift: license and voice', () => {
  it('LICENSE is Apache-2.0 with Jeremy Hobson copyright, and package.json agrees', () => {
    const license = read('LICENSE');
    assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
    assert.match(license, /^Copyright 2026 Jeremy Hobson$/m);
    assert.doesNotMatch(license, /Copyright \d{4} (?!Jeremy Hobson)\S+/);
    assert.equal(pkg.license, 'Apache-2.0');
    assert.equal(pkg.author, 'Jeremy Hobson');
  });

  const BANNED = [
    /start-?up/i,
    /\bYC\b/,
    /Y ?Combinator/i,
    /\bcompany\b/i,
    /\bcompanies\b/i,
    /\bInc\b\.?/,
    /\bLLC\b/,
    /\bLtd\b/,
    /\bCorp(oration)?\b/,
    /\bco-?founders?\b/i,
    /\bfounders?\b/i,
    /\binvestors?\b/i,
    /\bventure\b/i,
    /\bseed round\b/i,
    /\bour team\b/i,
  ];

  it('SUBMISSION.md has no company, startup, or YC framing', () => {
    const text = read('SUBMISSION.md');
    for (const pattern of BANNED) {
      assert.doesNotMatch(text, pattern, `SUBMISSION.md matches banned framing ${pattern}`);
    }
  });

  it('README.md has no company, startup, or YC framing', () => {
    const text = read('README.md');
    for (const pattern of BANNED) {
      assert.doesNotMatch(text, pattern, `README.md matches banned framing ${pattern}`);
    }
  });

  it('3tched appears at most once in SUBMISSION.md and not in README, DEMO_PLAN, or the agent prompt', () => {
    assert.ok((read('SUBMISSION.md').match(/3tched/gi) ?? []).length <= 1);
    assert.doesNotMatch(read('README.md'), /3tched/i);
    assert.doesNotMatch(read('DEMO_PLAN.md'), /3tched/i);
    for (const agent of manifest.modules['rovo:agent']) assert.doesNotMatch(agent.prompt, /3tched/i);
  });

  it('SUBMISSION.md is personal work under Jeremy Hobson / repr0bated, Apache-2.0', () => {
    const text = read('SUBMISSION.md');
    assert.match(text, /Jeremy Hobson/);
    assert.match(text, /repr0bated/);
    assert.match(text, /Apache-2\.0/);
    assert.match(text, /\bI\b/, 'SUBMISSION.md should be first person');
  });
});

describe('docs drift: Codegeist 2026 submission fields', () => {
  it('SUBMISSION.md has every field the rules ask for', () => {
    const text = read('SUBMISSION.md');
    const headings = new Set(text.split('\n').map((line) => line.trim()));
    for (const field of [
      'Title',
      'Tagline',
      'One-paragraph description',
      'Category',
      'Bonus categories',
      'Bonus reason',
      'Technology requirement',
      'Installation link',
      'Demo video',
      'Testing instructions for judges',
      'Built with',
    ]) {
      assert.ok(headings.has(field), `SUBMISSION.md is missing the "${field}" field`);
    }
  });

  it('SUBMISSION.md uses the official category name and names only bonus prizes the manifest supports', () => {
    const text = read('SUBMISSION.md');
    assert.match(text, /^Apps for Software Teams$/m);
    assert.match(text, /^Best Agents - Rovo\/Assignable agents$/m);
    assert.match(text, /^Best app with Atlassian MCP$/m);
    assert.doesNotMatch(text, /^Best apps with Teamwork Graph integration$/m);
    assert.doesNotMatch(text, /^Best Marketplace published app$/m);
  });

  it('the judge MCP endpoint in README and SUBMISSION is this app id', () => {
    const appId = /app\/([0-9a-f-]{36})/.exec(read('manifest.yml'))?.[1];
    assert.ok(appId);
    for (const doc of ['README.md', 'SUBMISSION.md']) {
      const urls = [...read(doc).matchAll(/https:\/\/mcp\.atlassian\.com\/forge\/([0-9a-f-]+)/g)].map((m) => m[1]);
      assert.ok(urls.length > 0, `${doc} should give judges the MCP endpoint`);
      for (const id of urls) assert.equal(id, appId, `${doc} MCP endpoint uses ${id}`);
    }
  });

  it('docs do not say the app is undeployed (it has been on development and production since 5 Dec 2026)', () => {
    for (const doc of ['README.md', 'SUBMISSION.md']) {
      assert.doesNotMatch(read(doc), /has not been (registered|deployed)/i, `${doc} says the app is not deployed`);
    }
  });
});

describe('UI copy matches the UI', () => {
  it('no UI resolver records a receipt, so no UI string offers to record from a panel or page', () => {
    const resolver = read('src/resolver.ts');
    const defined = [...resolver.matchAll(/resolver\.define\('([A-Za-z]+)'/g)].map((m) => m[1]);
    assert.ok(defined.length > 0);
    assert.ok(!defined.some((name) => /record/i.test(name)), 'a UI resolver records now; update this test and the copy');
    const leaves: string[] = [];
    const walk = (node: unknown) => {
      if (typeof node === 'string') leaves.push(node);
      else if (node && typeof node === 'object') Object.values(node).forEach(walk);
    };
    walk(JSON.parse(read('locales/en-US.json')));
    for (const text of leaves.filter((leaf) => /\brecord\b/i.test(leaf) && !/record limit/i.test(leaf))) {
      assert.match(text, /Rovo agent/, `UI copy offers recording without pointing to the Rovo agent: "${text}"`);
      assert.doesNotMatch(text, /(from|in|on) the (Change Receipts )?(issue panel|project page)/i, `UI copy offers recording in the UI: "${text}"`);
    }
  });
});
