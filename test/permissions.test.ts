import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canDecide } from '../src/core/permissions.js';
import { DEFAULT_POLICY } from '../src/core/policy.js';

describe('canDecide', () => {
  it('requires a signed-in account', () => {
    const denied = canDecide({});
    assert.equal(denied.allowed, false);
    assert.match(denied.reason ?? '', /signed-in/);
  });

  it('allows any account when no allow-list or extra permission is set', () => {
    assert.equal(canDecide({ accountId: 'user-1' }, DEFAULT_POLICY).allowed, true);
  });

  it('enforces an allow-list and a required Jira permission', () => {
    const allow = { ...DEFAULT_POLICY, allowedAccountIds: ['allowed-1'] };
    assert.equal(canDecide({ accountId: 'other' }, allow).allowed, false);
    assert.equal(canDecide({ accountId: 'allowed-1' }, allow).allowed, true);

    const adminOnly = { ...DEFAULT_POLICY, requirePermission: 'ADMINISTER_PROJECTS' as const };
    assert.equal(canDecide({ accountId: 'user-1' }, adminOnly).allowed, false);
    assert.equal(canDecide({ accountId: 'user-1', hasProjectPermission: true }, adminOnly).allowed, true);
  });
});
