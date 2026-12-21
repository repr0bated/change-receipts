import React, { useEffect, useRef, useState } from 'react';
import { Button, Inline, SectionMessage, Stack, Text } from '@forge/react';
import { rovo } from '@forge/bridge';
import { checkRovoEnabled, openAgent } from './agent-prompts';
import { createLatestGate } from './shared';
import { useT } from './i18n';

/**
 * Shared state for every Ask-the-agent button on a page: is Rovo on, whether an open request is
 * currently in flight, and the last open error.
 *
 * `contextKey` (issueKey or projectKey) scopes transient error and in-flight state to the active
 * Jira view so navigating to another issue or project clears stale errors and ignores late failures.
 */
export const useRovoAgent = (contextKey = undefined) => {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState(null);
  const [opening, setOpening] = useState(false);
  const aliveRef = useRef(true);
  const openingRef = useRef(false);
  const openGate = useRef(null);
  if (!openGate.current) {
    openGate.current = createLatestGate();
  }

  useEffect(() => {
    aliveRef.current = true;
    checkRovoEnabled(rovo).then((value) => {
      if (aliveRef.current) {
        setEnabled(value);
      }
    });
    return () => {
      aliveRef.current = false;
      openGate.current.begin();
      openingRef.current = false;
    };
  }, []);

  useEffect(() => {
    openGate.current.begin();
    openingRef.current = false;
    setOpening(false);
    setError(null);
  }, [contextKey]);

  const ask = async (prompt) => {
    if (openingRef.current) {
      return;
    }
    openingRef.current = true;
    const token = openGate.current.begin();
    setOpening(true);
    setError(null);
    try {
      const result = await openAgent(rovo, prompt);
      if (!result.ok) {
        if (result.reason === 'rovo_disabled' && aliveRef.current) {
          setEnabled(false);
        }
        if (openGate.current.isCurrent(token)) {
          setError(result);
        }
      }
    } finally {
      if (openGate.current.isCurrent(token)) {
        openingRef.current = false;
        setOpening(false);
      }
    }
  };
  return { enabled, error, opening, ask };
};

/**
 * "Ask the Change Receipts agent" buttons. Each opens the app's own Rovo agent in the chat sidebar
 * with a pre-filled prompt for this issue or project. Hidden when Rovo is off for the site.
 * The agent only records, lists, exports, verifies, and decides receipts through the same
 * server-checked actions; nothing here changes the issue.
 */
export const AskAgent = ({ agent, prompts }) => {
  const t = useT();
  if (!agent || (!agent.enabled && !agent.error) || !Array.isArray(prompts) || prompts.length === 0) {
    return null;
  }
  return (
    <Stack space="space.050">
      {agent.enabled ? (
        <Stack space="space.050">
          <Text>{t('ui.agent.intro')}</Text>
          <Inline space="space.100" shouldWrap>
            {prompts.map((item) => (
              <Button
                key={item.id}
                appearance="subtle"
                isDisabled={Boolean(agent.opening)}
                onClick={() => agent.ask(item.prompt)}
              >
                {t(item.labelKey)}
              </Button>
            ))}
          </Inline>
        </Stack>
      ) : null}
      <AgentError agent={agent} />
    </Stack>
  );
};

/** One per-receipt Ask-the-agent button (rejected or pending receipts), or nothing. */
export const AskAgentAboutReceipt = ({ agent, item }) => {
  const t = useT();
  if (!agent?.enabled || !item) {
    return null;
  }
  return (
    <Inline>
      <Button
        appearance="subtle"
        isDisabled={Boolean(agent.opening)}
        onClick={() => agent.ask(item.prompt)}
      >
        {t(item.labelKey)}
      </Button>
    </Inline>
  );
};

/** The last Ask-the-agent failure, if any. */
export const AgentError = ({ agent }) => {
  const t = useT();
  if (!agent?.error) {
    return null;
  }
  return (
    <SectionMessage appearance="warning" title={t('ui.agent.errorTitle')}>
      <Text>
        {agent.error.reason === 'rovo_disabled'
          ? t('ui.agent.disabled')
          : t('ui.agent.openFailed', { message: agent.error.message || '' })}
      </Text>
    </SectionMessage>
  );
};
