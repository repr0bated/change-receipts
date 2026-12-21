import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createActions } from '../src/app.js';
import { DEFAULT_POLICY } from '../src/core/policy.js';
import { REVIEWER_DISPLAY_CAP, isDisplayableAccountId, reviewerPeople } from '../src/core/reviewers.js';
import { memoryStore } from '../src/core/storage.js';
import { createResolverHandler } from '../src/resolver.js';
import {
  PEOPLE_DISPLAY_CAP,
  isDisplayableAccountId as isDisplayableInUi,
  peopleFromResponse,
  reviewOf,
} from '../src/frontend/shared.js';

const src = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function setup() {
  const store = memoryStore();
  const writes: string[] = [];
  const counted = {
    ...store,
    set: async (key: string, value: unknown) => {
      writes.push(key);
      return store.set(key, value);
    },
  };
  const app = createActions({
    store: counted,
    postComment: async () => ({ ok: true }),
    hasGlobalPermission: async () => true,
    hasProjectPermission: async () => true,
    now: () => 1_000_000,
    log: () => undefined,
  } as Parameters<typeof createActions>[0]);
  return { app, writes };
}

const ALICE = '557058:aaaaaaaa-1111-2222-3333-444444444444';
const BOB = '5b10ac8d82e05b22cc7d4ef5';

describe('reviewerPeople (display only)', () => {
  it('is empty for the default policy and for no policy', () => {
    assert.deepEqual(reviewerPeople(DEFAULT_POLICY), { accountIds: [], more: 0 });
    assert.deepEqual(reviewerPeople(undefined), { accountIds: [], more: 0 });
    assert.deepEqual(reviewerPeople(null), { accountIds: [], more: 0 });
  });

  it('trims, deduplicates, keeps policy order, and drops ids User cannot render', () => {
    const people = reviewerPeople({
      ...DEFAULT_POLICY,
      allowedAccountIds: [` ${ALICE} `, BOB, ALICE, 'has space', '', 'x'.repeat(129)],
    });
    assert.deepEqual(people, { accountIds: [ALICE, BOB], more: 0 });
  });

  it('caps the people shown and counts the rest', () => {
    const ids = Array.from({ length: REVIEWER_DISPLAY_CAP + 5 }, (_, i) => `acct-${i}`);
    const people = reviewerPeople({ ...DEFAULT_POLICY, allowedAccountIds: ids });
    assert.equal(people.accountIds.length, REVIEWER_DISPLAY_CAP);
    assert.equal(people.accountIds[0], 'acct-0');
    assert.equal(people.more, 5);
    assert.deepEqual(reviewerPeople({ ...DEFAULT_POLICY, allowedAccountIds: ids }, 0), { accountIds: [], more: ids.length });
  });

  it('server and UI agree on what is displayable, and on the cap', () => {
    for (const value of [ALICE, BOB, 'a', '', ' ', 'a b', 'tab\there', 'x'.repeat(128), 'x'.repeat(129), null, 7]) {
      assert.equal(isDisplayableInUi(value), isDisplayableAccountId(value), String(value));
    }
    assert.equal(PEOPLE_DISPLAY_CAP, REVIEWER_DISPLAY_CAP);
  });

  it('is never used for the permission decision', () => {
    assert.doesNotMatch(src('src/core/permissions.ts'), /reviewers|reviewerPeople/);
  });
});

describe('decisionAccess and previewPolicy return reviewers as account ids', () => {
  it('decisionAccess lists the allow-listed reviewers so the panel can show who to ask', async () => {
    const { app, writes } = setup();
    await app.savePolicy({
      projectKey: 'OPS',
      approvalFromRisk: 'high',
      allowedAccountIds: `${ALICE}, ${BOB}`,
      context: { accountId: 'policy-admin' },
    });
    writes.length = 0;
    const access = await app.decisionAccess({ issueKey: 'OPS-1', context: { accountId: 'someone-else' } });
    assert.equal(access.canDecide, false);
    assert.equal(access.code, 'not_on_allow_list');
    assert.deepEqual(access.reviewerAccountIds, [ALICE, BOB]);
    assert.equal(access.reviewerAccountIdsMore, 0);
    assert.match(String(access.reviewer), /2 allow-listed accounts/);
    assert.deepEqual(writes, []);
  });

  it('decisionAccess returns an empty list when anyone signed in may decide', async () => {
    const { app } = setup();
    const access = await app.decisionAccess({ projectKey: 'OPS', context: { accountId: 'a' } });
    assert.deepEqual(access.reviewerAccountIds, []);
    assert.equal(access.reviewerAccountIdsMore, 0);
  });

  it('previewPolicy reflects the unsaved draft ids as people and writes nothing', async () => {
    const { app, writes } = setup();
    const preview = await app.previewPolicy({ projectKey: 'ENG', approvalFromRisk: 'high', allowedAccountIds: `${BOB};${BOB}\n${ALICE}` });
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.reviewerAccountIds, [BOB, ALICE]);
    assert.deepEqual(writes, []);
    const saved = await app.previewPolicy({ projectKey: 'ENG' });
    assert.deepEqual(saved.reviewerAccountIds, []);
  });
});

describe('peopleFromResponse', () => {
  it('reads ids and the remaining count, defensively', () => {
    assert.deepEqual(peopleFromResponse({ reviewerAccountIds: [ALICE, ALICE, ' ', 'a b', 3, BOB], reviewerAccountIdsMore: 4 }), {
      ids: [ALICE, BOB],
      more: 4,
    });
    assert.deepEqual(peopleFromResponse(null), { ids: [], more: 0 });
    assert.deepEqual(peopleFromResponse({ reviewerAccountIds: 'nope', reviewerAccountIdsMore: -2 }), { ids: [], more: 0 });
  });

  it('caps what it renders even if the server sent more', () => {
    const ids = Array.from({ length: PEOPLE_DISPLAY_CAP + 3 }, (_, i) => `id-${i}`);
    const people = peopleFromResponse({ reviewerAccountIds: ids, reviewerAccountIdsMore: 1 });
    assert.equal(people.ids.length, PEOPLE_DISPLAY_CAP);
    assert.equal(people.more, 4);
  });
});

describe('reviewOf', () => {
  it('returns who decided, when, and the note for approved and declined receipts', () => {
    const review = reviewOf({
      review: { status: 'declined', decidedBy: ALICE, decidedAt: '2026-12-16T11:00:00.000Z', note: '  Too risky before the freeze ' },
    });
    assert.deepEqual(review, {
      status: 'declined',
      accountId: ALICE,
      rawReviewer: ALICE,
      decidedAt: '2026-12-16T11:00:00.000Z',
      note: 'Too risky before the freeze',
    });
  });

  it('shows nothing for pending, not-required, rejected, or missing reviews', () => {
    assert.equal(reviewOf({ review: { status: 'pending' } }), null);
    assert.equal(reviewOf({ review: { status: 'not_required' } }), null);
    assert.equal(reviewOf({ result: 'rejected' }), null);
    assert.equal(reviewOf(null), null);
  });

  it('falls back to text when the stored reviewer is not a renderable account id', () => {
    const review = reviewOf({ review: { status: 'approved', decidedBy: 'odd value' } });
    assert.equal(review?.accountId, null);
    assert.equal(review?.rawReviewer, 'odd value');
    assert.equal(review?.decidedAt, null);
    assert.equal(review?.note, null);
  });
});

describe('UI wiring: reviewers render as people, not account ids', () => {
  const people = src('src/frontend/people.jsx');
  const panel = src('src/frontend/index.jsx');
  const project = src('src/frontend/project.jsx');
  const preview = src('src/frontend/policy-preview.jsx');

  it('people.jsx renders UI Kit User and UserGroup', () => {
    assert.match(people, /import \{[^}]*\bUser\b[^}]*\bUserGroup\b[^}]*\} from '@forge\/react'/);
    assert.match(people, /<UserGroup>/);
    assert.match(people, /<User key=\{accountId\} accountId=\{accountId\} \/>/);
    assert.match(people, /<User accountId=\{review\.accountId\} \/>/);
  });

  it('the issue panel shows the decision as a person and who to ask when you cannot decide', () => {
    assert.match(panel, /<ReviewLine review=\{reviewOf\(receipt\)\} \/>/);
    assert.match(panel, /<ReviewerPeople people=\{peopleFromResponse\(access\)\} label=\{t\('ui\.people\.askReviewers'\)\} \/>/);
    assert.doesNotMatch(panel, /reviewer: receipt\.review\.decidedBy/);
  });

  it('the project trail shows who decided each receipt', () => {
    assert.match(project, /<ReviewLine review=\{reviewOf\(receipt\)\} \/>/);
  });

  it('the policy preview (project page and Configure page) shows the allow-list as people', () => {
    assert.match(preview, /<ReviewerPeople people=\{peopleFromResponse\(preview\)\} label=\{t\('ui\.people\.allowListed'\)\} \/>/);
    assert.match(src('src/frontend/admin.jsx'), /<PolicyPreview/);
  });
});

describe('UI resolvers: reviewer filter "me" (fixed in 2.31.0)', () => {
  async function seeded() {
    const { app } = setup();
    const handler = createResolverHandler(app as Parameters<typeof createResolverHandler>[0]);
    await app.savePolicy({ projectKey: 'OPS', approvalFromRisk: 'high', context: { accountId: 'policy-admin' } });
    const recorded = await app.recordChange({
      issueKey: 'OPS-1',
      summary: 'Rotate the staging token',
      riskLevel: 'high',
      confidence: 0.8,
      reasons: 'Shared token',
    });
    const receiptId = (recorded.receipt as { receiptId: string }).receiptId;
    await app.recordChange({ issueKey: 'OPS-1', summary: 'Low risk tweak', riskLevel: 'low', confidence: 0.9, reasons: 'Tiny' });
    const decided = await app.decideFromPayload({ issueKey: 'OPS-1', receiptId, decision: 'approve', context: { accountId: ALICE } });
    assert.equal(decided.ok, true);
    const call = (functionKey: string, payload: Record<string, unknown>, extension: Record<string, unknown>, accountId?: string) =>
      handler(
        { call: { functionKey, payload }, context: { extension, accountId: 'forged-by-client' } },
        accountId ? { principal: { accountId } } : undefined,
      ) as Promise<Record<string, unknown>>;
    return { call, receiptId };
  }
  const issuePanel = { issue: { key: 'OPS-1' }, project: { key: 'OPS' } };
  const projectPage = { project: { key: 'OPS' } };

  it('the issue panel and project page list only the receipts the signed-in caller decided', async () => {
    const { call, receiptId } = await seeded();
    const mine = await call('listReceipts', { issueKey: 'OPS-1', decidedBy: 'me' }, issuePanel, ALICE);
    assert.equal(mine.ok, true);
    assert.equal(mine.count, 1);
    assert.equal((mine.receipts as Array<{ receiptId: string }>)[0]!.receiptId, receiptId);
    const projectMine = await call('listProjectReceipts', { projectKey: 'OPS', decidedBy: 'me' }, projectPage, ALICE);
    assert.equal(projectMine.ok, true);
    assert.equal(projectMine.count, 1);
    const someoneElse = await call('listProjectReceipts', { projectKey: 'OPS', decidedBy: 'me' }, projectPage, BOB);
    assert.equal(someoneElse.ok, true);
    assert.equal(someoneElse.count, 0);
  });

  it('exports honour "me" too, and a forged client accountId is ignored', async () => {
    const { call } = await seeded();
    const csv = await call('exportProjectReceipts', { projectKey: 'OPS', decidedBy: 'me', format: 'csv' }, projectPage, ALICE);
    assert.equal(csv.ok, true);
    assert.equal(csv.count, 1);
    const issueJson = await call('exportReceipts', { issueKey: 'OPS-1', decidedBy: 'me' }, issuePanel, ALICE);
    assert.equal(issueJson.ok, true);
    assert.equal(issueJson.count, 1);
  });

  it('without a signed-in caller "me" is refused with a message, not matched', async () => {
    const { call } = await seeded();
    const anonymous = await call('listProjectReceipts', { projectKey: 'OPS', decidedBy: 'me' }, projectPage);
    assert.equal(anonymous.ok, false);
    assert.match(String(anonymous.message), /needs a signed-in caller/);
  });
});
