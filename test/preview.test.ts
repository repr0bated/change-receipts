import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { previewPayloadFromRequest } from '../src/core/panel-request.js';
import { DEFAULT_POLICY } from '../src/core/policy.js';
import { matrixSummary, policyMatrix, previewProposal, reviewerSummary } from '../src/core/preview.js';
import { memoryStore, type KeyValueStore } from '../src/core/storage.js';

function countingStore() {
  const inner = memoryStore();
  const writes: string[] = [];
  const store: KeyValueStore = {
    ...inner,
    get: (key) => inner.get(key),
    set: async (key, value) => {
      writes.push(key);
      return inner.set(key, value);
    },
  };
  return { store, writes };
}

function setup() {
  const { store, writes } = countingStore();
  const comments: string[] = [];
  const app = createActions({
    store,
    postComment: async (issueKey) => {
      comments.push(issueKey);
      return { ok: true };
    },
    hasGlobalPermission: async () => true,
    now: () => 1_000_000,
    log: () => undefined,
  });
  return { app, store, writes, comments };
}

describe('policyMatrix', () => {
  it('marks high and critical pending under the default policy', () => {
    const rows = policyMatrix(DEFAULT_POLICY);
    assert.deepEqual(
      rows.map((row) => `${row.riskLevel}:${row.reviewStatus}`),
      ['low:not_required', 'medium:not_required', 'high:pending', 'critical:pending'],
    );
    assert.equal(matrixSummary(rows), 'high, critical receipts would stay pending until a reviewer decides.');
  });

  it('follows a medium or critical threshold', () => {
    const medium = policyMatrix({ ...DEFAULT_POLICY, approvalFromRisk: 'medium' });
    assert.deepEqual(
      medium.filter((row) => row.reviewStatus === 'pending').map((row) => row.riskLevel),
      ['medium', 'high', 'critical'],
    );
    const critical = policyMatrix({ ...DEFAULT_POLICY, approvalFromRisk: 'critical' });
    assert.deepEqual(
      critical.filter((row) => row.reviewStatus === 'pending').map((row) => row.riskLevel),
      ['critical'],
    );
  });
});

describe('reviewerSummary', () => {
  it('describes who may decide', () => {
    assert.equal(reviewerSummary(DEFAULT_POLICY), 'any signed-in user');
    assert.equal(
      reviewerSummary({ ...DEFAULT_POLICY, allowedAccountIds: ['a', 'b'], requirePermission: 'ADMINISTER_PROJECTS' }),
      '2 allow-listed accounts, and only if they can administer the project',
    );
  });
});

describe('previewProposal', () => {
  it('reports pending for a high-risk proposal without an issue key', () => {
    const preview = previewProposal(
      { summary: 'Rotate token', riskLevel: 'High', confidence: '80%', reasons: 'Shared token; Expires soon' },
      DEFAULT_POLICY,
      { projectKey: 'ENG' },
    );
    assert.equal(preview.dryRun, true);
    assert.equal(preview.result, 'accepted');
    assert.equal(preview.riskLevel, 'high');
    assert.equal(preview.reviewStatus, 'pending');
    assert.equal(preview.issueKeyChecked, false);
    assert.match(preview.message, /Nothing was recorded/);
  });

  it('reports schema errors for an invalid proposal and never marks it valid', () => {
    const preview = previewProposal({ summary: '', riskLevel: 'extreme', confidence: 4 }, DEFAULT_POLICY);
    assert.equal(preview.result, 'rejected');
    assert.equal(preview.reviewStatus, null);
    assert.ok(preview.errors.length > 0);
    assert.match(preview.message, /rejected receipt/);
  });

  it('checks a real issue key when one is given', () => {
    const preview = previewProposal(
      { issueKey: 'not-a-key', summary: 'x', riskLevel: 'low', confidence: 0.5, reasons: 'r' },
      DEFAULT_POLICY,
    );
    assert.equal(preview.issueKeyChecked, true);
    assert.equal(preview.result, 'rejected');
  });
});

describe('createActions previewPolicy', () => {
  it('uses the saved project policy and writes nothing', async () => {
    const { app, writes, comments } = setup();
    await app.savePolicy({ projectKey: 'ENG', approvalFromRisk: 'medium', context: { accountId: 'policy-admin' } });
    writes.length = 0;
    const preview = await app.previewPolicy({
      projectKey: 'ENG',
      summary: 'Tweak a config flag',
      riskLevel: 'medium',
      confidence: 0.7,
      reasons: 'Small blast radius',
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.source, 'project');
    assert.equal(preview.stored, false);
    assert.equal((preview.proposal as { reviewStatus: string }).reviewStatus, 'pending');
    assert.deepEqual(writes, []);
    assert.deepEqual(comments, []);
    const listed = await app.listProjectReceipts({ projectKey: 'ENG' });
    assert.equal(listed.count, 0);
  });

  it('previews an unsaved draft without saving it', async () => {
    const { app, writes } = setup();
    const preview = await app.previewPolicy({ projectKey: 'ENG', approvalFromRisk: 'critical' });
    assert.equal(preview.ok, true);
    assert.equal(preview.source, 'draft');
    assert.equal(preview.proposal, null);
    assert.match(String(preview.summary), /^critical receipts/);
    assert.deepEqual(writes, []);
    const saved = await app.getPolicy({ projectKey: 'ENG' });
    assert.equal(saved.source, 'builtin');
  });

  it('rejects an invalid draft and an invalid project key', async () => {
    const { app } = setup();
    const badDraft = await app.previewPolicy({ projectKey: 'ENG', approvalFromRisk: 'whenever' });
    assert.equal(badDraft.ok, false);
    const badProject = await app.previewPolicy({ projectKey: 'eng lower' });
    assert.equal(badProject.ok, false);
  });

  it('does not consume the record-change rate limit', async () => {
    const { app } = setup();
    for (let index = 0; index < 15; index += 1) {
      await app.previewPolicy({
        issueKey: 'ENG-9',
        summary: `Preview ${index}`,
        riskLevel: 'low',
        confidence: 0.5,
        reasons: 'Dry run',
      });
    }
    const recorded = await app.recordChange({
      issueKey: 'ENG-9',
      summary: 'Real record',
      riskLevel: 'low',
      confidence: 0.5,
      reasons: 'After previews',
    });
    assert.equal(recorded.ok, true);
  });
});

describe('previewPayloadFromRequest', () => {
  it('takes the project from page context and preview fields from the payload', () => {
    const payload = previewPayloadFromRequest({
      payload: { approvalFromRisk: 'medium', summary: 'S', riskLevel: 'high', confidence: 0.4, reasons: 'R' },
      context: { extension: { project: { key: 'OPS' } } },
    });
    assert.equal(payload.projectKey, 'OPS');
    assert.equal(payload.issueKey, undefined);
    assert.equal(payload.approvalFromRisk, 'medium');
    assert.equal(payload.summary, 'S');
  });
});
