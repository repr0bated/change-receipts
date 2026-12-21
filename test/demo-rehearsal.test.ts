/**
 * Offline rehearsal of the DEMO_PLAN.md script. It reads the exact prompts from
 * scripts/demo-fixtures.json, pulls out the field values the Rovo agent is told to send,
 * and runs every scene through the real action layer (memory store, fake Jira comments).
 * If a later change makes the app disagree with what the video will claim, this fails
 * before anything is recorded. It does not replace the live check in scripts/verify-live.sh.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { memoryStore } from '../src/core/storage.js';
import { storageKeyForSavedFilters } from '../src/core/saved-filters.js';
import { createResolverHandler } from '../src/resolver.js';

type Fixtures = {
  issue: { summary: string; description: string };
  prompts: { validHighRisk: string; invalid: string; list: string; repeat: string };
  expected: {
    validHighRisk: string[];
    invalid: string[];
    panel: string[];
    projectPage: string[];
    projectFilters: string[];
    policyPreview: string[];
  };
  surfaces: { issueKey: string; projectKey: string; otherIssueKey: string; otherProjectKey: string };
};

const fixtures = JSON.parse(
  readFileSync(new URL('../scripts/demo-fixtures.json', import.meta.url), 'utf8'),
) as Fixtures;
const demoPlan = readFileSync(new URL('../DEMO_PLAN.md', import.meta.url), 'utf8');

const ISSUE = fixtures.surfaces.issueKey;
const PROJECT = fixtures.surfaces.projectKey;
const REVIEWER = 'demo-reviewer-account';

/** The labelled fields in a demo prompt, as the agent is instructed to pass them to record-change. */
function fieldsFromPrompt(prompt: string): { summary: string; riskLevel: string; confidence: number; reasons: string } {
  const match = /Summary:\s*(.+?)\.\s*Risk:\s*(\S+?)\.\s*Confidence:\s*([0-9.]+?)\.\s*Reasons:\s*(.+?)\.?\s*$/.exec(prompt);
  assert.ok(match, `demo prompt is not in the Summary/Risk/Confidence/Reasons shape: ${prompt}`);
  return { summary: match[1]!, riskLevel: match[2]!, confidence: Number(match[3]), reasons: match[4]! };
}

function setup() {
  const comments: Array<{ issueKey: string; text: string }> = [];
  let clock = Date.UTC(2026, 11, 14, 15, 0, 0);
  // Every KVS write key, so a scene can prove it stored nothing (dry run) or exactly one thing.
  const writes: string[] = [];
  const inner = memoryStore();
  const store = {
    ...inner,
    set: async (key: string, value: unknown) => {
      writes.push(key);
      return inner.set(key, value);
    },
  };
  const app = createActions({
    store,
    postComment: async (issueKey, text) => {
      comments.push({ issueKey, text });
      return { ok: true };
    },
    hasProjectPermission: async () => false,
    now: () => (clock += 1_000),
    log: () => undefined,
  });
  // The agent runs in the issue view, so the issue key comes from the Rovo context, not the prompt.
  const inView = { context: { jira: { issueKey: ISSUE } } };
  return { app, comments, inView, writes };
}

type AnyReceipt = {
  receiptId: string;
  result: string;
  input: Record<string, unknown>;
  event?: { riskLevel: string; confidence: number; reasons: string[] };
  errors?: string[];
  review?: { status: string; decidedBy?: string };
};

const NO_APPLY_CLAIM = /\b(applied|transitioned|assigned|updated the issue|changed the issue)\b/i;

describe('demo rehearsal (DEMO_PLAN.md + scripts/demo-fixtures.json)', () => {
  it('keeps the prompts in DEMO_PLAN.md and the fixtures file identical', () => {
    for (const prompt of Object.values(fixtures.prompts)) {
      assert.ok(demoPlan.includes(prompt), `DEMO_PLAN.md is missing the fixture prompt: ${prompt}`);
    }
    assert.ok(demoPlan.includes(fixtures.issue.summary));
    assert.ok(demoPlan.includes(fixtures.issue.description));
  });

  it('runs every scene and matches the expected output the video will show', async () => {
    const { app, comments, inView } = setup();

    // Scene 2: valid high-risk proposal -> accepted, pending, comment, no claim of applying anything.
    const valid = fieldsFromPrompt(fixtures.prompts.validHighRisk);
    const first = await app.recordChange({ ...inView, ...valid });
    assert.equal(first.ok, true);
    const accepted = first.receipt as AnyReceipt;
    assert.equal(accepted.result, 'accepted');
    assert.equal(accepted.input.issueKey, ISSUE);
    assert.equal(accepted.event?.riskLevel, 'high');
    assert.equal(accepted.event?.confidence, 0.8);
    assert.deepEqual(accepted.event?.reasons, ['The token is shared', 'Staging is reachable from the laptop network']);
    assert.equal(accepted.review?.status, 'pending');
    assert.equal(comments.length, 1);
    assert.match(comments[0]!.text, /Result: accepted/);
    assert.match(comments[0]!.text, /Review: pending — approve or decline this in the Change Receipts issue panel\./);
    assert.doesNotMatch(comments[0]!.text, NO_APPLY_CLAIM);

    // Scene 3: invalid proposal -> rejected with riskLevel AND confidence errors, no invented event.
    const invalid = fieldsFromPrompt(fixtures.prompts.invalid);
    assert.equal(invalid.confidence, 1.4);
    const second = await app.recordChange({ ...inView, ...invalid });
    const rejected = second.receipt as AnyReceipt;
    assert.equal(rejected.result, 'rejected');
    assert.equal(rejected.event, undefined);
    assert.equal(rejected.review, undefined);
    assert.equal(rejected.input.confidence, 1.4, 'confidence 1.4 must not be coerced into a valid percent');
    const errors = rejected.errors ?? [];
    assert.ok(errors.some((e) => e.startsWith('/riskLevel') && e.includes('(allowed: low, medium, high, critical)')), errors.join(' | '));
    assert.ok(errors.some((e) => e.startsWith('/confidence') && e.includes('<= 1')), errors.join(' | '));
    assert.equal(comments.length, 2);
    assert.match(comments[1]!.text, /Result: rejected/);
    assert.match(comments[1]!.text, /Errors: .*riskLevel.*confidence/);
    // 2.33.0: the agent also gets plain-language fix hints for both errors (DEMO_PLAN expected output).
    assert.deepEqual(second.fixHints, [
      'Use a risk level of low, medium, high, or critical (you sent "urgent").',
      'Use a confidence from 0 to 1, for example 0.8 (a percent such as 80% also works) (you sent "1.4").',
    ]);
    assert.match(String(second.message), /How to fix: Use a risk level/);
    assert.match(demoPlan, /How to fix/);

    // Scene 4: list -> both receipts, newest first (rejected first).
    const listed = await app.listReceipts({ ...inView });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 2);
    assert.equal(listed.pendingCount, 1);
    const ids = (listed.receipts as AnyReceipt[]).map((r) => r.receiptId);
    assert.deepEqual(ids, [rejected.receiptId, accepted.receiptId]);

    // Optional repeat -> the existing accepted receipt, no new comment, nothing new stored.
    const repeat = await app.recordChange({ ...inView, ...valid });
    assert.equal(repeat.deduplicated, true);
    assert.equal((repeat.receipt as AnyReceipt).receiptId, accepted.receiptId);
    assert.equal(comments.length, 2);
    assert.equal((await app.listReceipts({ ...inView })).count, 2);

    // Panel Approve -> approved, follow-up comment, chain still verifies.
    const decided = await app.decideFromPayload({
      ...inView,
      receiptId: accepted.receiptId,
      decision: 'approve',
      context: { ...inView.context, accountId: REVIEWER },
    });
    assert.equal(decided.ok, true, JSON.stringify(decided.errors ?? null));
    assert.equal((decided.receipt as AnyReceipt).review?.status, 'approved');
    assert.equal((decided.receipt as AnyReceipt).review?.decidedBy, REVIEWER);
    assert.equal(comments.length, 3);
    assert.match(comments[2]!.text, /Review: approved/);
    assert.doesNotMatch(comments[2]!.text, NO_APPLY_CLAIM);
    const after = await app.listReceipts({ ...inView });
    assert.equal(after.pendingCount, 0);

    const verified = await app.verifyReceipts({ ...inView });
    assert.equal(verified.ok, true);

    // Project page glance: both receipts, nothing pending after the approval.
    const project = await app.listProjectReceipts({ projectKey: 'DEMO' });
    assert.equal(project.ok, true);
    assert.equal(project.count, 2);
    assert.equal((project.stats as { pending: number }).pending, 0);
    const projectVerify = await app.verifyReceipts({ projectKey: 'DEMO' });
    assert.equal(projectVerify.ok, true);
  });

  it('runs the panel and project-page clicks through the real UI resolver (Forge dispatch shape)', async () => {
    const { app, comments, inView } = setup();
    // The same resolver code that ships (src/resolver.ts), over the in-memory action layer.
    const handler = createResolverHandler(app);
    const { otherIssueKey, otherProjectKey } = fixtures.surfaces;
    type Extension = { issue?: { key: string }; project?: { key: string } };
    // Forge sets context.extension from the module in view and the account id from the invocation
    // principal; @forge/resolver overwrites any client-supplied context.accountId with the latter.
    const call = (functionKey: string, payload: Record<string, unknown>, extension: Extension, accountId?: string) =>
      handler(
        { call: { functionKey, payload }, context: { extension, accountId: 'forged-by-client' } },
        accountId ? { principal: { accountId } } : undefined,
      ) as Promise<Record<string, unknown>>;
    const issuePanel: Extension = { issue: { key: ISSUE }, project: { key: PROJECT } };
    const projectPage: Extension = { project: { key: PROJECT } };
    // `null` means no signed-in principal (a default parameter would swallow `undefined`).
    const panel = (functionKey: string, payload: Record<string, unknown> = {}, accountId: string | null = REVIEWER) =>
      call(functionKey, { issueKey: ISSUE, ...payload }, issuePanel, accountId ?? undefined);
    const page = (functionKey: string, payload: Record<string, unknown> = {}) =>
      call(functionKey, payload, projectPage, REVIEWER);

    // Scenes 2-3 happen in the agent; the panel then reads the same trail.
    const valid = fieldsFromPrompt(fixtures.prompts.validHighRisk);
    const accepted = (await app.recordChange({ ...inView, ...valid })).receipt as AnyReceipt;
    await app.recordChange({ ...inView, ...fieldsFromPrompt(fixtures.prompts.invalid) });
    assert.equal(comments.length, 2);

    const listed = await panel('listReceipts', { surface: 'issue' });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 2);
    assert.equal(listed.pendingCount, 1);

    // Reviewer access is explained before the click; nobody signed in cannot decide.
    const access = await panel('decisionAccess');
    assert.equal(access.ok, true);
    assert.equal(access.canDecide, true);
    assert.equal(access.projectKey, PROJECT);
    const anonymous = await panel('decisionAccess', {}, null);
    assert.equal(anonymous.canDecide, false);
    assert.equal(anonymous.code, 'not_signed_in');

    // Scope pinning in the demo context: another issue or project from the client is refused,
    // and an Approve from the project page (no issue in view) is refused. Nothing is stored.
    const crossIssue = await panel('approveReceipt', { issueKey: otherIssueKey, receiptId: accepted.receiptId });
    assert.equal(crossIssue.ok, false);
    assert.equal(crossIssue.code, 'context_mismatch');
    assert.equal(crossIssue.stored, false);
    const crossProject = await panel('decisionAccess', { projectKey: otherProjectKey });
    assert.equal(crossProject.code, 'context_mismatch');
    const fromProjectPage = await page('approveReceipt', { issueKey: ISSUE, receiptId: accepted.receiptId });
    assert.equal(fromProjectPage.code, 'no_issue_context');
    const noPrincipal = await panel('approveReceipt', { receiptId: accepted.receiptId }, null);
    assert.equal(noPrincipal.ok, false, 'a client-supplied context.accountId must not count as a reviewer');
    const noId = await panel('approveReceipt', { receiptId: '  ' });
    assert.equal(noId.ok, false);
    assert.equal(noId.code, 'missing_receipt_id');
    assert.equal(noId.storageWritten, false);
    assert.match(String(noId.message), new RegExp(accepted.receiptId.slice(0, 8)));
    assert.equal(comments.length, 2);
    assert.equal((await panel('listReceipts')).pendingCount, 1);

    // Scene 4: Approve pending receipt in the panel.
    const approved = await panel('approveReceipt', { receiptId: accepted.receiptId });
    assert.equal(approved.ok, true, JSON.stringify(approved.errors ?? null));
    const review = (approved.receipt as AnyReceipt).review;
    assert.equal(review?.status, 'approved');
    assert.equal(review?.decidedBy, REVIEWER);
    assert.equal(comments.length, 3);
    assert.match(comments[2]!.text, /Review: approved/);
    assert.doesNotMatch(comments[2]!.text, NO_APPLY_CLAIM);

    // A double click (or a late Decline) does not change the decision or comment again.
    const again = await panel('declineReceipt', { receiptId: accepted.receiptId });
    assert.equal(again.ok, false);
    assert.equal(comments.length, 3);
    const afterPanel = await panel('listReceipts');
    assert.equal(afterPanel.pendingCount, 0);

    // Panel export and verify.
    const csv = await panel('exportReceipts', { format: 'csv' });
    assert.equal(csv.ok, true);
    assert.equal(csv.format, 'csv');
    assert.equal(csv.count, 2);
    assert.match(String(csv.content), new RegExp(accepted.receiptId));
    const json = await panel('exportReceipts', { format: '' });
    assert.equal(json.format, 'json');
    assert.equal((await panel('exportReceipts', { format: 'xml' })).code, 'invalid_format');
    const verified = await panel('verifyReceipts');
    assert.equal(verified.ok, true);

    // Project page glance: counts, trend, export, verify, and pinning to the project in view.
    const project = await page('listProjectReceipts', { surface: 'project' });
    assert.equal(project.ok, true);
    assert.equal(project.count, 2);
    assert.equal(project.pendingCount, 0);
    assert.equal((project.stats as { pending: number }).pending, 0);
    const trend = project.trend as { total: number; days: Array<{ date: string; total: number }>; partial: boolean };
    assert.equal(trend.total, 2);
    assert.equal(trend.partial, false);
    assert.deepEqual(trend.days.filter((day) => day.total > 0), [
      { date: '2026-12-14', total: 2, accepted: 1, rejected: 1, pending: 0 },
    ]);
    const projectCsv = await page('exportProjectReceipts', { format: 'csv' });
    assert.equal(projectCsv.ok, true);
    assert.equal(projectCsv.count, 2);
    assert.equal(projectCsv.truncated, false);
    const projectVerify = await page('verifyProjectReceipts');
    assert.equal(projectVerify.ok, true);
    const otherProject = await page('listProjectReceipts', { projectKey: otherProjectKey });
    assert.equal(otherProject.code, 'context_mismatch');
    assert.deepEqual(otherProject.receipts, []);
    assert.equal((await page('exportProjectReceipts', { projectKey: otherProjectKey })).code, 'context_mismatch');
    assert.equal((await page('verifyProjectReceipts', { projectKey: otherProjectKey })).code, 'context_mismatch');
    // The panel's issue-scoped resolvers refuse the project page (no issue in view).
    assert.equal((await page('listReceipts', { issueKey: ISSUE })).code, 'no_issue_context');
  });

  it('rehearses the project-page segment: trend, Verify project chains, remembered filters, policy dry run', async () => {
    const { app, comments, inView, writes } = setup();
    const handler = createResolverHandler(app);
    const projectPage = { project: { key: PROJECT } };
    // Same dispatch shape as the project page (src/frontend/project.jsx, policy-preview.jsx).
    const page = (functionKey: string, payload: Record<string, unknown> = {}) =>
      handler(
        { call: { functionKey, payload: { projectKey: PROJECT, ...payload } }, context: { extension: projectPage } },
        { principal: { accountId: REVIEWER } },
      ) as Promise<Record<string, unknown>>;

    // Scenes 2-4: the valid and invalid prompts, then Approve in the panel.
    const accepted = (await app.recordChange({ ...inView, ...fieldsFromPrompt(fixtures.prompts.validHighRisk) })).receipt as AnyReceipt;
    const rejected = (await app.recordChange({ ...inView, ...fieldsFromPrompt(fixtures.prompts.invalid) })).receipt as AnyReceipt;
    const decided = await app.decideFromPayload({
      ...inView,
      receiptId: accepted.receiptId,
      decision: 'approve',
      context: { ...inView.context, accountId: REVIEWER },
    });
    assert.equal(decided.ok, true);
    assert.equal(comments.length, 3);
    const recordingDay = '2026-12-14';

    // Open the project page: no saved filter yet, so it loads unfiltered.
    const firstOpen = await page('getSavedFilters', { surface: 'project' });
    assert.equal(firstOpen.ok, true);
    assert.equal(firstOpen.filter, null);
    const opened = await page('listProjectReceipts', { surface: 'project' });
    assert.equal(opened.count, 2);
    // Stats line: 2 receipts · 1 accepted · 1 rejected · 0 pending · 1 approved.
    const stats = opened.stats as Record<string, number>;
    assert.deepEqual(
      [stats.total, stats.accepted, stats.rejected, stats.pending, stats.approved, stats.declined],
      [2, 1, 1, 0, 1, 0],
    );
    // "Receipts per day (UTC)": both receipts on the recording day, not partial.
    const trend = opened.trend as { total: number; partial: boolean; days: Array<{ date: string; total: number }> };
    assert.equal(trend.total, 2);
    assert.equal(trend.partial, false);
    assert.deepEqual(
      trend.days.filter((day) => day.total > 0).map((day) => [day.date, day.total]),
      [[recordingDay, 2]],
    );

    // "Verify project chains": consistent, one batch, nothing rewritten.
    const writesBeforeVerify = writes.length;
    const chains = await page('verifyProjectReceipts');
    assert.equal(chains.ok, true);
    assert.notEqual(chains.truncated, true);
    assert.ok(!Array.isArray(chains.broken) || chains.broken.length === 0);
    assert.equal(writes.length, writesBeforeVerify, 'verify is read-only');

    // Reviewer + From/To filter, Apply filters (remember): only the receipt that reviewer approved.
    // Since 2.31.0 the panel shows the reviewer as a person (no account id to copy), so the demo types "me".
    const reviewerPart = 'me';
    const filter = { decidedBy: reviewerPart, fromDate: recordingDay, toDate: recordingDay };
    const filtered = await page('listProjectReceipts', { ...filter, surface: 'project', remember: true });
    assert.equal(filtered.ok, true);
    assert.equal(filtered.count, 1);
    assert.equal((filtered.receipts as AnyReceipt[])[0]!.receiptId, accepted.receiptId);
    assert.equal(filtered.filterSaved, true);
    assert.deepEqual(writes.slice(writesBeforeVerify), [storageKeyForSavedFilters(REVIEWER, 'project', PROJECT)]);
    // The trend follows the filter: the approved receipt on the recording day.
    assert.equal((filtered.trend as { total: number }).total, 1);

    // Reload the page: the last-used filter comes back and the list is filtered again.
    const reloaded = await page('getSavedFilters', { surface: 'project' });
    assert.equal(reloaded.ok, true);
    assert.equal(reloaded.saved, true);
    const restored = reloaded.filter as Record<string, string>;
    assert.equal(restored.decidedBy, reviewerPart);
    assert.equal(restored.fromDate, recordingDay);
    assert.equal(restored.toDate, recordingDay);
    const afterReload = await page('listProjectReceipts', { ...restored, surface: 'project' });
    assert.equal(afterReload.count, 1);

    // A backwards date range is refused with a message, not silently swapped.
    const backwards = await page('listProjectReceipts', { fromDate: '2026-12-15', toDate: recordingDay, surface: 'project' });
    assert.equal(backwards.ok, false);

    // Clear filters: the full trail (rejected receipt included) is back.
    const cleared = await page('clearSavedFilters', { surface: 'project' });
    assert.equal(cleared.ok, true);
    assert.equal((await page('getSavedFilters', { surface: 'project' })).filter, null);
    const unfiltered = await page('listProjectReceipts', { surface: 'project' });
    assert.deepEqual(
      (unfiltered.receipts as AnyReceipt[]).map((r) => r.receiptId).sort(),
      [accepted.receiptId, rejected.receiptId].sort(),
    );

    // Policy preview (dry run) with the project form's default values: high and critical need a decision.
    const writesBeforePreview = writes.length;
    const draft = { approvalFromRisk: 'high', allowedAccountIds: '', requirePermission: 'none' };
    const preview = await page('previewPolicy', draft);
    assert.equal(preview.ok, true);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.stored, false);
    assert.equal(preview.commented, false);
    assert.deepEqual(
      (preview.matrix as Array<{ riskLevel: string; reviewStatus: string }>).map((row) => [row.riskLevel, row.reviewStatus]),
      [
        ['low', 'not_required'],
        ['medium', 'not_required'],
        ['high', 'pending'],
        ['critical', 'pending'],
      ],
    );
    assert.equal(preview.reviewers, 'any signed-in user');

    // "Check without recording" with the prompt 1 values: would be accepted and stay pending.
    const valid = fieldsFromPrompt(fixtures.prompts.validHighRisk);
    const check = await page('previewPolicy', { ...draft, ...valid, confidence: String(valid.confidence) });
    const proposal = check.proposal as { result: string; reviewStatus: string; message: string };
    assert.equal(proposal.result, 'accepted');
    assert.equal(proposal.reviewStatus, 'pending');
    assert.match(proposal.message, /Nothing was recorded/);
    // With the prompt 2 values: would be rejected with the same riskLevel and confidence errors.
    const invalid = fieldsFromPrompt(fixtures.prompts.invalid);
    const badCheck = await page('previewPolicy', { ...draft, ...invalid, confidence: String(invalid.confidence) });
    const badProposal = badCheck.proposal as { result: string; errors: string[] };
    assert.equal(badProposal.result, 'rejected');
    assert.ok(badProposal.errors.some((e) => e.startsWith('/riskLevel')), badProposal.errors.join(' | '));
    assert.ok(badProposal.errors.some((e) => e.startsWith('/confidence')), badProposal.errors.join(' | '));
    // Previewing a stricter threshold (unsaved) shows high no longer waiting, and still saves nothing.
    const stricter = await page('previewPolicy', { ...draft, approvalFromRisk: 'critical', ...valid, confidence: String(valid.confidence) });
    assert.equal((stricter.proposal as { reviewStatus: string }).reviewStatus, 'not_required');
    assert.equal(stricter.source, 'draft');
    // The dry runs stored nothing, commented nothing, and left the trail and the saved policy alone.
    assert.equal(writes.length, writesBeforePreview, 'previews never write');
    assert.equal(comments.length, 3);
    assert.equal((await app.listReceipts({ ...inView })).count, 2);
    assert.equal((await page('getPolicy')).source, 'builtin', 'no policy was saved by the dry runs');
  });

  it('stamps receipts and reviews with the same clock as the trend window and rate limit', async () => {
    const { app, inView } = setup();
    const recorded = (await app.recordChange({ ...inView, ...fieldsFromPrompt(fixtures.prompts.validHighRisk) })).receipt as AnyReceipt & {
      timestamp: string;
    };
    assert.match(recorded.timestamp, /^2026-12-14T15:00:/);
    const decided = await app.decideFromPayload({
      ...inView,
      receiptId: recorded.receiptId,
      decision: 'decline',
      context: { ...inView.context, accountId: REVIEWER },
    });
    const review = (decided.receipt as { review?: { decidedAt?: string } }).review;
    assert.match(String(review?.decidedAt), /^2026-12-14T15:00:/);
  });

  it('keeps the timed script under five minutes, contiguous, and the narration speakable in each slot', () => {
    const toSeconds = (stamp: string) => {
      const [m, sec] = stamp.split(':').map(Number);
      return m! * 60 + sec!;
    };
    const scenes = [...demoPlan.matchAll(/^### Scene (\d+) — .+\((\d:\d\d)–(\d:\d\d)\)$/gm)].map((m) => ({
      scene: Number(m[1]),
      start: toSeconds(m[2]!),
      end: toSeconds(m[3]!),
    }));
    assert.ok(scenes.length >= 6, 'timed script has the scenes');
    assert.equal(scenes[0]!.start, 0);
    scenes.forEach((scene, index) => {
      assert.equal(scene.scene, index + 1);
      assert.ok(scene.end > scene.start);
      if (index > 0) assert.equal(scene.start, scenes[index - 1]!.end, `scene ${scene.scene} starts where the last ended`);
    });
    assert.ok(scenes.at(-1)!.end <= 4 * 60 + 45, 'ends by 4:45, leaving buffer under 5:00');

    // The narration has one block per scene with the same times, short enough to read at ~150 wpm.
    const narration = demoPlan.slice(demoPlan.indexOf('## Narration'));
    const blocks = [...narration.matchAll(/^\*\*(\d:\d\d)–(\d:\d\d) — Scene (\d+)\*\*$/gm)];
    assert.equal(blocks.length, scenes.length);
    blocks.forEach((block, index) => {
      const scene = scenes[index]!;
      assert.equal(Number(block[3]), scene.scene);
      assert.equal(toSeconds(block[1]!), scene.start);
      assert.equal(toSeconds(block[2]!), scene.end);
      const from = block.index! + block[0].length;
      const to = index + 1 < blocks.length ? blocks[index + 1]!.index! : narration.length;
      const words = narration.slice(from, to).split(/\s+/).filter(Boolean).length;
      assert.ok(words <= ((scene.end - scene.start) * 150) / 60, `scene ${scene.scene}: ${words} words is too many for its slot`);
    });
    // The new project-page scenes are in the script, with the exact UI labels.
    for (const label of ['Receipts per day (UTC)', 'Verify project chains', 'Apply filters', 'Clear filters', 'Policy preview (dry run)', 'Check without recording']) {
      assert.ok(demoPlan.includes(label), `DEMO_PLAN.md mentions ${label}`);
    }
    // Public copy rule (AGENTS.md): no prior-art name, company, or startup framing in the spoken text.
    const spoken = narration.slice(blocks[0]!.index!);
    assert.doesNotMatch(spoken, /3tched|startup|company/i);
  });

  it('keeps the fixture expectations in step with the rehearsal', () => {
    assert.ok(fixtures.expected.validHighRisk.includes('review pending'));
    assert.ok(fixtures.expected.invalid.some((line) => line.startsWith('confidence error')));
    assert.ok(fixtures.expected.invalid.some((line) => line.startsWith('riskLevel error')));
    assert.ok(fixtures.expected.panel.some((line) => line.startsWith('another issue key: context_mismatch')));
    assert.ok(fixtures.expected.projectPage.some((line) => line.startsWith('trend: 2 receipts')));
    assert.ok(fixtures.expected.projectFilters.some((line) => line.startsWith('reviewer + recording day: 1 receipt')));
    assert.ok(fixtures.expected.projectFilters.some((line) => line.startsWith('reload: last-used filters restored')));
    assert.ok(fixtures.expected.policyPreview.some((line) => line.startsWith('matrix: high and critical need a decision')));
    assert.ok(fixtures.expected.policyPreview.some((line) => line.startsWith('check without recording (prompt 1): would be accepted, pending')));
    assert.equal(fixtures.surfaces.projectKey, ISSUE.split('-')[0]);
  });
});
