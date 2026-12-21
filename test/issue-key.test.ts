import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isIssueKey, isProjectKey, issueKeyFromPayload, projectKeyFromIssueKey, projectKeyFromPayload } from '../src/core/issue-key.js';

describe('issueKeyFromPayload', () => {
  it('prefers an explicit issue key on the payload', () => {
    assert.equal(
      issueKeyFromPayload({
        issueKey: ' ENG-42 ',
        context: { jira: { issueKey: 'OTHER-1', projectKey: 'OTHER' } },
      }),
      'ENG-42',
    );
  });

  it('uses a string issue key from Jira context', () => {
    assert.equal(
      issueKeyFromPayload({ context: { jira: { issueKey: 'ENG-9', projectKey: 'ENG' } } }),
      'ENG-9',
    );
  });

  it('builds a key when Rovo provides a numeric issueKey and a projectKey', () => {
    assert.equal(
      issueKeyFromPayload({ context: { jira: { issueKey: 1, projectKey: 'FAA' } } }),
      'FAA-1',
    );
  });

  it('builds a key when the context issueKey is a numeric string', () => {
    assert.equal(
      issueKeyFromPayload({ context: { jira: { issueKey: '12', projectKey: 'ENG' } } }),
      'ENG-12',
    );
  });

  it('falls back to context when the payload issue key is not a real key', () => {
    assert.equal(
      issueKeyFromPayload({
        issueKey: 'not a key',
        context: { jira: { issueKey: 'ENG-7', projectKey: 'ENG' } },
      }),
      'ENG-7',
    );
  });
});

describe('isIssueKey', () => {
  it('accepts standard Jira keys and rejects loose text', () => {
    assert.equal(isIssueKey('ENG-42'), true);
    assert.equal(isIssueKey('ticket 12'), false);
    assert.equal(isIssueKey(''), false);
  });
});

describe('project keys', () => {
  it('derives a project key from an issue key and payload', () => {
    assert.equal(projectKeyFromIssueKey('ENG-42'), 'ENG');
    assert.equal(isProjectKey('ENG'), true);
    assert.equal(isProjectKey('ENG-42'), false);
    assert.equal(projectKeyFromPayload({ projectKey: 'OPS' }), 'OPS');
    assert.equal(projectKeyFromPayload({ issueKey: 'ENG-9' }), 'ENG');
  });
});
