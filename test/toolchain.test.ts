/**
 * Toolchain reproducibility (2.35.0). A judge or reviewer cloning the repo runs 'npm ci'; before
 * 2.35.0 that failed ("package.json and package-lock.json are not in sync": react-dom and
 * @colors/colors missing) because the lock had been written with legacy peer resolution while a
 * clean 'npm ci' used strict peers. Now .npmrc pins legacy-peer-deps, the lock was regenerated
 * from package.json, and the Forge CLI is 16.2.0. These checks keep package.json, the lock, and
 * node_modules agreeing so 'npm ci && npm test && npx forge lint' works from a clean checkout.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..');
const json = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const pkg = json('package.json') as {
  name: string; version: string;
  dependencies: Record<string, string>; devDependencies: Record<string, string>;
};
const lock = json('package-lock.json') as {
  name: string; version: string; lockfileVersion: number;
  packages: Record<string, { version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
};

const parse = (v: string) => v.replace(/^[\^~]/, '').split('.').map(Number);
const atLeast = (v: string, min: string) => {
  const a = parse(v); const b = parse(min);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; }
  return true;
};
/** Minimal caret/tilde/exact check, enough for the ranges this package.json uses. */
const satisfies = (version: string, range: string) => {
  const v = parse(version); const r = parse(range);
  if (range.startsWith('^')) return v[0] === r[0] && atLeast(version, range);
  if (range.startsWith('~')) return v[0] === r[0] && v[1] === r[1] && atLeast(version, range);
  return version === range;
};

describe('toolchain: clean npm ci', () => {
  it('.npmrc pins legacy-peer-deps so npm ci resolves peers the way the lock was written', () => {
    const rc = readFileSync(join(root, '.npmrc'), 'utf8');
    assert.match(rc, /^legacy-peer-deps\s*=\s*true\s*$/m);
    assert.doesNotMatch(rc, /_auth|token|password/i, '.npmrc must hold no credentials');
  });

  it('lock root names the package.json name and version', () => {
    assert.ok(lock.lockfileVersion >= 3);
    assert.equal(lock.name, pkg.name);
    assert.equal(lock.version, pkg.version);
    assert.equal(lock.packages[''].version, pkg.version);
  });

  it('lock root dependency ranges equal package.json exactly', () => {
    assert.deepEqual(lock.packages[''].dependencies ?? {}, pkg.dependencies);
    assert.deepEqual(lock.packages[''].devDependencies ?? {}, pkg.devDependencies);
  });

  it('every direct dependency is locked at a version its range allows', () => {
    for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      const entry = lock.packages['node_modules/' + name];
      assert.ok(entry?.version, name + ' missing from package-lock.json');
      assert.ok(satisfies(entry.version, range), name + ' locked at ' + entry.version + ', outside ' + range);
    }
  });

  it('Forge CLI is 16.2.0 or newer in package.json and the lock', () => {
    assert.ok(atLeast(pkg.devDependencies['@forge/cli'], '16.2.0'));
    assert.ok(atLeast(lock.packages['node_modules/@forge/cli'].version!, '16.2.0'));
  });

  it('the lock records the optional @colors/colors entry whose absence broke npm ci', () => {
    assert.ok(lock.packages['node_modules/@colors/colors'], '@colors/colors must be in the lock');
  });

  it('installed direct dependencies match the lock (run npm ci if this fails)', () => {
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (!existsSync(join(root, 'node_modules', name, 'package.json'))) continue;
      assert.equal(json(join('node_modules', name, 'package.json')).version, lock.packages['node_modules/' + name].version, name);
    }
  });

  it('README and deploy script use npm ci, not npm install', () => {
    assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /^npm ci$/m);
    const deploy = readFileSync(join(root, 'scripts/deploy.sh'), 'utf8');
    assert.match(deploy, /^npm ci$/m);
    assert.doesNotMatch(deploy, /^npm install$/m);
  });
});
