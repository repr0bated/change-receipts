/**
 * "Ask the agent" prompts for the issue panel and project page (2.32.0).
 *
 * The panels open the Change Receipts Rovo agent in the Rovo chat sidebar with a pre-filled prompt
 * (Forge bridge `rovo.open`, supported in all Jira modules). Pure, no React or Forge imports, so it
 * is unit-tested in Node.
 *
 * Safety rules (tested in test/ask-agent.test.ts):
 * - Keys come only from the Forge product context and must match the Jira key patterns; anything
 *   else yields no prompts, so no user text is ever spliced into a prompt.
 * - A receipt id is used only if it is a plain id (letters, digits, hyphens, at most 64 chars).
 * - No prompt tells the agent to approve, decline, or record on its own. The record prompt asks the
 *   agent to collect the fields first; the approve/decline step stays with a person (panel or an
 *   explicit chat reply), and the server still checks who is allowed on every decision.
 * - Prompts are message text sent to the agent (like Rovo inputs), not UI chrome, so they stay in
 *   English; button labels are translated through the catalog.
 */

/** Must match `modules.rovo:agent[0]` in manifest.yml (key and name, each at most 30 chars). */
export const AGENT_KEY = 'change-receipts-agent';
export const AGENT_NAME = 'Change Receipts';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-[0-9]+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/;
const RECEIPT_ID = /^[A-Za-z0-9-]{1,64}$/;
/** Longest prompt we send; Rovo accepts more, but a short prompt keeps the chat readable. */
export const MAX_PROMPT_LENGTH = 300;

const safeIssueKey = (value) => (typeof value === 'string' && value.length <= 60 && ISSUE_KEY.test(value) ? value : null);
const safeProjectKey = (value) =>
  typeof value === 'string' && value.length <= 40 && PROJECT_KEY.test(value) ? value : null;
const safeReceiptId = (value) => (typeof value === 'string' && RECEIPT_ID.test(value) ? value : null);

/**
 * Prompts for the issue panel. `pendingCount` adds the "pending receipts" prompt only when something
 * is pending. Returns `[{ id, labelKey, prompt }]`, or `[]` for a missing or malformed key.
 */
export const issueAgentPrompts = (issueKey, { pendingCount = 0 } = {}) => {
  const key = safeIssueKey(issueKey);
  if (!key) {
    return [];
  }
  const prompts = [
    {
      id: 'record',
      labelKey: 'ui.agent.record',
      prompt: `I want to record a change proposal on ${key}. Ask me for the summary, risk level, confidence, and reasons before you record anything.`,
    },
    {
      id: 'trail',
      labelKey: 'ui.agent.trail',
      prompt: `Show the receipt trail for ${key}, newest first, with result, review status, risk, and confidence.`,
    },
  ];
  if (typeof pendingCount === 'number' && pendingCount > 0) {
    prompts.push({
      id: 'pending',
      labelKey: 'ui.agent.pending',
      prompt: `List the pending receipts on ${key} and explain what each one is waiting for. Do not approve or decline anything.`,
    });
  }
  prompts.push({
    id: 'verify',
    labelKey: 'ui.agent.verify',
    prompt: `Verify the receipt hash chain on ${key} and explain the result.`,
  });
  return prompts;
};

/**
 * Prompt for one receipt on the issue panel: why it was rejected, or what a pending one is waiting
 * for. Returns null when there is nothing useful to ask or the key or id is not safe.
 */
export const receiptAgentPrompt = (issueKey, receipt) => {
  const key = safeIssueKey(issueKey);
  const id = safeReceiptId(receipt?.receiptId);
  if (!key || !id) {
    return null;
  }
  if (receipt.result === 'rejected') {
    return {
      id: 'explain-rejected',
      labelKey: 'ui.agent.explainRejected',
      prompt: `Explain why receipt ${id} on ${key} was rejected. Quote its validation errors and tell me how to fix the proposal. Do not record anything.`,
    };
  }
  if (receipt.review?.status === 'pending') {
    return {
      id: 'explain-pending',
      labelKey: 'ui.agent.explainPending',
      prompt: `Show receipt ${id} on ${key} and explain why it is waiting for a decision. Do not approve or decline it.`,
    };
  }
  return null;
};

/** Prompts for the project page. Returns `[]` for a missing or malformed key. */
export const projectAgentPrompts = (projectKey, { pendingCount = 0 } = {}) => {
  const key = safeProjectKey(projectKey);
  if (!key) {
    return [];
  }
  const prompts = [
    {
      id: 'project-summary',
      labelKey: 'ui.agent.projectSummary',
      prompt: `Summarize the change receipts in project ${key}: counts by result, risk, and review status, and the most recent receipts.`,
    },
  ];
  if (typeof pendingCount === 'number' && pendingCount > 0) {
    prompts.push({
      id: 'project-pending',
      labelKey: 'ui.agent.projectPending',
      prompt: `List the pending receipts in project ${key}, grouped by issue. Do not approve or decline anything.`,
    });
  }
  prompts.push({
    id: 'project-verify',
    labelKey: 'ui.agent.projectVerify',
    prompt: `Verify every receipt chain in project ${key} and tell me which issues, if any, are not consistent.`,
  });
  return prompts;
};

/** The exact payload for `rovo.open` (Forge agent of this app). */
export const rovoOpenPayload = (prompt) => ({
  type: 'forge',
  agentKey: AGENT_KEY,
  agentName: AGENT_NAME,
  prompt: typeof prompt === 'string' ? prompt.slice(0, MAX_PROMPT_LENGTH) : undefined,
});

/**
 * Open the agent through an injected bridge (`{ isEnabled, open }` from `@forge/bridge` `rovo`).
 * Resolves to `{ ok: true }` or `{ ok: false, reason }` and never throws, so a panel button cannot
 * break the panel. `reason` is `rovo_disabled` or `open_failed` (with `message`).
 */
export const openAgent = async (rovoApi, prompt) => {
  if (!rovoApi || typeof rovoApi.open !== 'function') {
    return { ok: false, reason: 'open_failed', message: 'Rovo chat is not available here.' };
  }
  try {
    if (typeof rovoApi.isEnabled === 'function' && (await rovoApi.isEnabled()) === false) {
      return { ok: false, reason: 'rovo_disabled' };
    }
    await rovoApi.open(rovoOpenPayload(prompt));
    return { ok: true };
  } catch (caught) {
    return { ok: false, reason: 'open_failed', message: caught instanceof Error ? caught.message : String(caught) };
  }
};

/** Whether to show the Ask-the-agent buttons: hidden only when Rovo is known to be off. */
export const checkRovoEnabled = async (rovoApi) => {
  if (!rovoApi || typeof rovoApi.isEnabled !== 'function') {
    return false;
  }
  try {
    return (await rovoApi.isEnabled()) !== false;
  } catch {
    // Unknown: keep the buttons; a click reports a clear message if Rovo cannot open.
    return true;
  }
};
