import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterPayloadFromRequest,
  issueKeyFromRequest,
  projectKeyFromRequest,
  type PanelRequest,
} from '../src/core/panel-request.js';

describe('issueKeyFromRequest', () => {
  it('prefers the payload key and falls back to the issue panel context', () => {
    const request: PanelRequest = {
      payload: { issueKey: ' ENG-7 ' },
      context: { extension: { issue: { key: 'ENG-1' } } },
    };
    assert.equal(issueKeyFromRequest(request), 'ENG-7');
    assert.equal(issueKeyFromRequest({ context: { extension: { issue: { key: 'ENG-1' } } } }), 'ENG-1');
    assert.equal(issueKeyFromRequest({}), undefined);
  });
});

describe('projectKeyFromRequest', () => {
  it('reads the project key from payload or project page context', () => {
    assert.equal(
      projectKeyFromRequest({ context: { extension: { project: { key: 'ENG' } } } }),
      'ENG',
    );
    assert.equal(projectKeyFromRequest({ payload: { projectKey: 'OPS' } }), 'OPS');
  });
});

describe('filterPayloadFromRequest', () => {
  it('forwards a project pagination cursor from the project page', () => {
    assert.equal(filterPayloadFromRequest({ payload: { cursor: 'receipts:ENG-9' } }).cursor, 'receipts:ENG-9');
  });

  it('forwards filter fields used by list and export resolvers', () => {
    const filters = filterPayloadFromRequest({
      payload: { riskLevel: 'high', result: 'accepted', reviewStatus: 'pending', query: 'token', format: 'csv' },
    });
    assert.deepEqual(filters, {
      riskLevel: 'high',
      result: 'accepted',
      reviewStatus: 'pending',
      decidedBy: undefined,
      query: 'token',
      fromDate: undefined,
      toDate: undefined,
      format: 'csv',
      cursor: undefined,
      context: { accountId: undefined },
    });
  });

  it('takes the caller for reviewer "me" only from the resolver context, never the payload', () => {
    const filters = filterPayloadFromRequest({
      payload: { decidedBy: 'me', context: { accountId: 'from-payload' } } as Record<string, unknown>,
      context: { accountId: 'from-forge' },
    });
    assert.deepEqual(filters.context, { accountId: 'from-forge' });
    assert.equal(filters.decidedBy, 'me');
  });
});
