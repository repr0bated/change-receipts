import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  BarChart,
  Button,
  CodeBlock,
  EmptyState,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { FilterControls, compactFilter } from './filters';
import { PolicyPreview } from './policy-preview';
import { ReviewLine } from './people';
import { AskAgent, useRovoAgent } from './ask-agent';
import { projectAgentPrompts } from './agent-prompts';
import {
  createLatestGate,
  fieldValue,
  formatTimestamp,
  policyFormFromResponse,
  policySaveBlock,
  reviewAppearance,
  riskAppearance,
  responseError,
  clearedNoteKey,
  listFailureTarget,
  reviewOf,
} from './shared';
import { useT, withI18n } from './i18n';

const App = () => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [projectKey, setProjectKey] = useState(null);
  const [policyAccess, setPolicyAccess] = useState(null);
  const [receipts, setReceipts] = useState([]);
  const [stats, setStats] = useState(null);
  const [trend, setTrend] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [scanMessage, setScanMessage] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [cursor, setCursor] = useState(undefined);
  const [batch, setBatch] = useState(1);
  const [batchLoading, setBatchLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [policy, setPolicy] = useState(null);
  const [policySource, setPolicySource] = useState(null);
  const [approvalFromRisk, setApprovalFromRisk] = useState('high');
  const [allowedAccountIds, setAllowedAccountIds] = useState('');
  const [requirePermission, setRequirePermission] = useState('none');
  const [policySavedMessage, setPolicySavedMessage] = useState(null);
  const [policyError, setPolicyError] = useState(null);
  const [actionError, setActionError] = useState(null);
  // A failed reload after the trail was shown once: banner above the last loaded receipts, not the full-page error.
  const [refreshError, setRefreshError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  // 'loading' | 'loaded' | 'failed'. Save policy stays off unless 'loaded' so a failed read never saves defaults over the stored policy.
  const [policyLoadState, setPolicyLoadState] = useState('loading');
  const [policyLoadError, setPolicyLoadError] = useState(null);
  const [policySaving, setPolicySaving] = useState(false);
  const [applied, setApplied] = useState({});
  const [filterError, setFilterError] = useState(null);
  const [filterNote, setFilterNote] = useState(null);
  const [exportDoc, setExportDoc] = useState(null);
  const [chain, setChain] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const t = useT();
  const agent = useRovoAgent(context?.extension?.project?.key ?? null);
  // Callbacks read the latest translator through a ref so the locale arriving does not re-run the initial load.
  const tRef = useRef(t);
  tRef.current = t;
  // Only the newest listProjectReceipts response may update the page (filters, batches).
  const listGate = useRef(null);
  if (!listGate.current) {
    listGate.current = createLatestGate();
  }
  // Only the newest getPolicy read may update the policy form; a stored save invalidates any in-flight read.
  const policyGate = useRef(null);
  if (!policyGate.current) {
    policyGate.current = createLatestGate();
  }
  // Only the newest Export response for the current filter/batch may open the export modal.
  const exportGate = useRef(null);
  if (!exportGate.current) {
    exportGate.current = createLatestGate();
  }
  // Only the newest project hash-chain verification response may update the chain banner.
  const verifyGate = useRef(null);
  if (!verifyGate.current) {
    verifyGate.current = createLatestGate();
  }
  // Only the newest policyAccess response for the current project may update policyAccess.
  const policyAccessGate = useRef(null);
  if (!policyAccessGate.current) {
    policyAccessGate.current = createLatestGate();
  }
  // Bumped whenever the page moves to another project. In-flight work started for the previous
  // project (a policy save, a retry) compares against it so its late answer cannot touch the new project.
  const viewRef = useRef(0);
  // Synchronous guards against rapid double-clicks before React commits disabled state.
  const policySavingRef = useRef(false);
  const batchLoadingRef = useRef(false);
  const batchOpRef = useRef(0);
  const refreshingRef = useRef(false);
  const exportingRef = useRef(false);
  const verifyingRef = useRef(false);

  const invalidateExport = () => {
    exportGate.current.begin();
    exportingRef.current = false;
    setExportDoc(null);
    setExporting(false);
  };
  // True once a list has been shown; decides whether a failed list request is a banner or the full-page error.
  const loadedOnce = useRef(false);

  const reportLoadFailure = (message) => {
    if (listFailureTarget(loadedOnce.current) === 'banner') {
      setRefreshError(message);
    } else {
      setError(message);
    }
  };

  // The policy form is filled once, on open. Filter and batch reloads must not
  // overwrite unsaved policy edits (or a just-saved policy) with an older read.
  const loadPolicy = useCallback((key) => {
    const token = policyGate.current.begin();
    setPolicyLoadState('loading');
    setPolicyLoadError(null);
    return invoke('getPolicy', { projectKey: key })
      .then((policyResult) => {
        if (!policyGate.current.isCurrent(token)) {
          return;
        }
        const parsed = policyFormFromResponse(policyResult);
        if (!parsed.ok) {
          setPolicyLoadError(parsed.error);
          setPolicyLoadState('failed');
          return;
        }
        setPolicy(parsed.policy);
        setPolicySource(parsed.source);
        setApprovalFromRisk(parsed.form.approvalFromRisk);
        setAllowedAccountIds(parsed.form.allowedAccountIds);
        setRequirePermission(parsed.form.requirePermission);
        setPolicyLoadState('loaded');
      })
      .catch((caught) => {
        if (!policyGate.current.isCurrent(token)) {
          return;
        }
        setPolicyLoadError(caught instanceof Error ? caught.message : String(caught));
        setPolicyLoadState('failed');
      });
  }, []);

  // Resolves to 'ok' when this response updated the page, 'filter' when the filter was refused,
  // 'failed' when the list could not be read, and 'stale' when a newer request superseded it.
  const load = useCallback((key, filter, batchCursor, remember = false) => {
    const token = listGate.current.begin();
    return invoke('listProjectReceipts', {
      projectKey: key,
      ...compactFilter(filter),
      cursor: batchCursor,
      surface: 'project',
      remember,
    })
      .then((list) => {
        if (!listGate.current.isCurrent(token)) {
          return 'stale';
        }
        if (list?.ok) {
          setReceipts(Array.isArray(list.receipts) ? list.receipts : []);
          setStats(list.stats ?? null);
          setTrend(list.trend && Array.isArray(list.trend.days) ? list.trend : null);
          setTruncated(Boolean(list.truncated));
          setScanMessage(typeof list.message === 'string' ? list.message : null);
          setNextCursor(typeof list.nextCursor === 'string' && list.nextCursor ? list.nextCursor : null);
          setFilterError(null);
          setError(null);
          setRefreshError(null);
          loadedOnce.current = true;
          if (remember) {
            setFilterNote(
              list.filterSaved ? tRef.current('ui.project.filtersSaved') : tRef.current('ui.common.filtersNotSaved'),
            );
          }
          return 'ok';
        }
        if (Array.isArray(list?.filterErrors) && list.filterErrors.length) {
          setFilterError(list.filterErrors.join(' '));
          setFilterNote(null);
          return 'filter';
        }
        reportLoadFailure(responseError(list, tRef.current('ui.project.loadErrorFallback')));
        return 'failed';
      })
      .catch((caught) => {
        if (!listGate.current.isCurrent(token)) {
          return 'stale';
        }
        reportLoadFailure(caught instanceof Error ? caught.message : String(caught));
        return 'failed';
      });
  }, []);

  // Primitive context values: useProductContext() may hand back a new object for the same project,
  // and that must not reload the page (which would wipe filters or unsaved policy edits).
  const hasContext = Boolean(context);
  const contextProjectKey = context?.extension?.project?.key ?? null;

  useEffect(() => {
    if (!hasContext) {
      return;
    }
    // Another project (or no project key): drop everything that belonged to the previous project,
    // including requests still in flight for it.
    viewRef.current += 1;
    verifyGate.current.begin();
    exportGate.current.begin();
    listGate.current.begin();
    policyGate.current.begin();
    policyAccessGate.current.begin();
    loadedOnce.current = false;
    setLoading(true);
    setError(null);
    setRefreshError(null);
    refreshingRef.current = false;
    setRefreshing(false);
    setReceipts([]);
    setStats(null);
    setTrend(null);
    setTruncated(false);
    setScanMessage(null);
    setNextCursor(null);
    setCursor(undefined);
    setBatch(1);
    batchOpRef.current += 1;
    batchLoadingRef.current = false;
    setBatchLoading(false);
    setPolicy(null);
    setPolicySource(null);
    setPolicySavedMessage(null);
    setPolicyError(null);
    policySavingRef.current = false;
    setPolicySaving(false);
    setPolicyLoadState('loading');
    setPolicyLoadError(null);
    setApprovalFromRisk('high');
    setAllowedAccountIds('');
    setRequirePermission('none');
    setActionError(null);
    setFilterError(null);
    setFilterNote(null);
    setChain(null);
    verifyingRef.current = false;
    setVerifying(false);
    setExportDoc(null);
    exportingRef.current = false;
    setExporting(false);
    setPolicyAccess(null);
    setApplied({});
    const key = contextProjectKey;
    if (!key) {
      setProjectKey(null);
      setLoading(false);
      setError(tRef.current('ui.project.noProjectKey'));
      return;
    }
    setProjectKey(key);
    // Read-only check so Save policy is disabled (with the reason) when the server would refuse it.
    const accessToken = policyAccessGate.current.begin();
    invoke('policyAccess', { projectKey: key })
      .then((response) => {
        if (policyAccessGate.current.isCurrent(accessToken)) {
          setPolicyAccess(response?.ok ? response : null);
        }
      })
      .catch(() => {
        if (policyAccessGate.current.isCurrent(accessToken)) {
          setPolicyAccess(null);
        }
      });
    const policyLoaded = loadPolicy(key);
    let alive = true;
    // Claimed before getSavedFilters so a newer project (or a newer list request) makes this flow stale.
    const token = listGate.current.begin();
    let startedLoad = false;
    invoke('getSavedFilters', { projectKey: key, surface: 'project' })
      .catch(() => null)
      .then((saved) => {
        if (!alive || !listGate.current.isCurrent(token)) {
          return undefined;
        }
        const filter = saved?.ok && saved.filter ? compactFilter(saved.filter) : {};
        setApplied(filter);
        if (saved?.ok && saved.filter) {
          setFilterNote(tRef.current('ui.project.filtersRestored'));
        }
        startedLoad = true;
        return Promise.all([load(key, filter, undefined, false), policyLoaded]);
      })
      .finally(() => {
        // Only this project's own initial flow may clear the spinner: once load() has started it owns
        // the list gate, so before that the saved-filters token must still be current.
        if (alive && (startedLoad || listGate.current.isCurrent(token))) {
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [hasContext, contextProjectKey, load, loadPolicy]);

  // Re-read the current batch with the filters currently shown (used by the refresh-failed banner and the full-page error).
  const retryLoad = async () => {
    if (!projectKey || refreshingRef.current || refreshing) {
      return;
    }
    const view = viewRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await load(projectKey, applied, cursor, false);
    } finally {
      if (viewRef.current === view) {
        refreshingRef.current = false;
        setRefreshing(false);
      }
    }
  };

  const applyFilters = (next) => {
    if (!projectKey) {
      return;
    }
    // The shown filters and batch change only once the new list is actually shown, so a failed
    // reload keeps the filter summary, batch label, and export cursor in step with the receipts on screen.
    load(projectKey, next, undefined, true).then((status) => {
      if (status === 'ok') {
        setApplied(next);
        setCursor(undefined);
        setBatch(1);
        invalidateExport();
      }
    });
  };

  const clearFilters = async () => {
    if (!projectKey) {
      return;
    }
    const token = listGate.current.begin();
    let cleared = null;
    try {
      cleared = await invoke('clearSavedFilters', { projectKey, surface: 'project' });
    } catch (caught) {
      cleared = null;
    }
    if (!listGate.current.isCurrent(token)) {
      return;
    }
    load(projectKey, {}, undefined, false).then((status) => {
      if (status === 'ok') {
        setApplied({});
        setCursor(undefined);
        setBatch(1);
        invalidateExport();
        // A refused or failed clear (ok: false, e.g. storage_unavailable) must not claim the saved filter is gone.
        setFilterNote(t(clearedNoteKey(cleared)));
      }
    });
  };

  const updateApprovalFromRisk = (level) => {
    if (policySavingRef.current) {
      return;
    }
    setApprovalFromRisk(level);
    setPolicySavedMessage(null);
    setPolicyError(null);
  };

  const updateRequirePermission = (permission) => {
    if (policySavingRef.current) {
      return;
    }
    setRequirePermission(permission);
    setPolicySavedMessage(null);
    setPolicyError(null);
  };

  const updateAllowedAccountIds = (value) => {
    if (policySavingRef.current) {
      return;
    }
    setAllowedAccountIds(value);
    setPolicySavedMessage(null);
    setPolicyError(null);
  };

  const policyBlock = policySaveBlock({ loadState: policyLoadState, access: policyAccess, saving: policySaving });

  const save = async () => {
    if (!projectKey || policySavingRef.current || policySaveBlock({ loadState: policyLoadState, access: policyAccess, saving: policySaving })) {
      return;
    }
    policySavingRef.current = true;
    setPolicySavedMessage(null);
    setPolicyError(null);
    const view = viewRef.current;
    setPolicySaving(true);
    try {
      const response = await invoke('savePolicy', {
        projectKey,
        approvalFromRisk,
        allowedAccountIds,
        requirePermission,
      });
      // The page moved to another project while this save was in flight: its result belongs to the old project.
      if (viewRef.current !== view) {
        return;
      }
      if (!response?.ok) {
        setPolicyError(responseError(response, t('ui.common.couldNotSavePolicy')));
        return;
      }
      policyGate.current.begin();
      const saved = policyFormFromResponse({ ok: true, policy: response.policy, source: 'project' });
      if (saved.ok) {
        setApprovalFromRisk(saved.form.approvalFromRisk);
        setAllowedAccountIds(saved.form.allowedAccountIds);
        setRequirePermission(saved.form.requirePermission);
      }
      setPolicy(response.policy);
      setPolicySource('project');
      setPolicySavedMessage(t('ui.project.policySaved'));
    } catch (caught) {
      if (viewRef.current === view) {
        setPolicyError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (viewRef.current === view) {
        policySavingRef.current = false;
        setPolicySaving(false);
      }
    }
  };

  const nextBatch = () => {
    if (!nextCursor || !projectKey || batchLoadingRef.current || batchLoading) {
      return;
    }
    const target = nextCursor;
    batchLoadingRef.current = true;
    const op = ++batchOpRef.current;
    setBatchLoading(true);
    load(projectKey, applied, target, false).then((status) => {
        if (status === 'ok') {
          setCursor(target);
          setBatch((value) => value + 1);
          invalidateExport();
        }
      })
      .finally(() => {
        if (batchOpRef.current === op) {
          batchLoadingRef.current = false;
          setBatchLoading(false);
        }
      });
  };

  const firstBatch = () => {
    if (!projectKey || batchLoadingRef.current || batchLoading) {
      return;
    }
    batchLoadingRef.current = true;
    const op = ++batchOpRef.current;
    setBatchLoading(true);
    load(projectKey, applied, undefined, false).then((status) => {
        if (status === 'ok') {
          setCursor(undefined);
          setBatch(1);
          invalidateExport();
        }
      })
      .finally(() => {
        if (batchOpRef.current === op) {
          batchLoadingRef.current = false;
          setBatchLoading(false);
        }
      });
  };

  const runExport = async (format) => {
    if (!projectKey || exportingRef.current || exporting) {
      return;
    }
    exportingRef.current = true;
    const token = exportGate.current.begin();
    setActionError(null);
    setExporting(true);
    try {
      const response = await invoke('exportProjectReceipts', { projectKey, format, ...compactFilter(applied), cursor });
      if (!exportGate.current.isCurrent(token)) {
        return;
      }
      if (!response?.ok) {
        setActionError(responseError(response, t('ui.common.exportFailed')));
        return;
      }
      setExportDoc(response);
    } catch (caught) {
      if (!exportGate.current.isCurrent(token)) {
        return;
      }
      setActionError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (exportGate.current.isCurrent(token)) {
        exportingRef.current = false;
        setExporting(false);
      }
    }
  };

  const runVerify = async (verifyCursor) => {
    if (!projectKey || verifyingRef.current || verifying) {
      return;
    }
    verifyingRef.current = true;
    const token = verifyGate.current.begin();
    setVerifying(true);
    try {
      const response = await invoke('verifyProjectReceipts', { projectKey, cursor: verifyCursor });
      if (!verifyGate.current.isCurrent(token)) {
        return;
      }
      if (!response || (response.ok === false && !Array.isArray(response.broken))) {
        setChain({ failed: true, message: responseError(response, t('ui.project.chainCheckFailed')) });
        return;
      }
      setChain((prev) => ({ ...response, batch: verifyCursor ? (prev?.batch ?? 1) + 1 : 1 }));
    } catch (caught) {
      if (!verifyGate.current.isCurrent(token)) {
        return;
      }
      setChain({ failed: true, message: caught instanceof Error ? caught.message : String(caught) });
    } finally {
      if (verifyGate.current.isCurrent(token)) {
        verifyingRef.current = false;
        setVerifying(false);
      }
    }
  };

  if (!context || loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label={t('ui.project.loading')} />
        <Text>{t('ui.project.loading')}</Text>
      </Inline>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title={t('ui.project.loadError')}>
        <Text>{error}</Text>
        {projectKey ? (
          <Button appearance="default" onClick={retryLoad} isDisabled={refreshing}>
            {t('ui.common.retryLoad')}
          </Button>
        ) : null}
      </SectionMessage>
    );
  }

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Heading as="h2">{projectKey ? t('ui.project.headingFor', { projectKey }) : t('ui.project.heading')}</Heading>
        <Text>{t('ui.project.intro')}</Text>
      </Stack>

      {refreshError ? (
        <SectionMessage appearance="error" title={t('ui.common.refreshFailedTitle')}>
          <Text>{refreshError}</Text>
          <Text>{t('ui.common.refreshFailedKeep')}</Text>
          <Button appearance="default" onClick={retryLoad} isDisabled={refreshing}>
            {t('ui.common.retryLoad')}
          </Button>
        </SectionMessage>
      ) : null}

      <AskAgent agent={agent} prompts={projectAgentPrompts(projectKey, { pendingCount: stats?.pending ?? 0 })} />

      {stats ? (
        <Stack space="space.100">
          <Heading as="h3">{t('ui.project.statsHeading')}</Heading>
          <Text>
            {t('ui.project.statsLine', {
              total: t.plural('ui.project.statsTotal', stats.total),
              accepted: stats.accepted,
              rejected: stats.rejected,
              pending: stats.pending,
              approved: stats.approved,
              declined: stats.declined,
            })}
          </Text>
          <Text>
            {t('ui.project.riskCounts', {
              low: stats.byRisk?.low ?? 0,
              medium: stats.byRisk?.medium ?? 0,
              high: stats.byRisk?.high ?? 0,
              critical: stats.byRisk?.critical ?? 0,
            })}
          </Text>
          {trend ? (
            <Stack space="space.050">
              <Heading as="h4">{t('ui.project.trendHeading')}</Heading>
              <Text>{trend.message}</Text>
              {trend.total > 0 ? (
                <BarChart
                  data={trend.days.map((day) => ({ date: day.date.slice(5), receipts: day.total }))}
                  xAccessor="date"
                  yAccessor="receipts"
                  height={220}
                  title={t('ui.project.trendChartTitle', { from: trend.from, to: trend.to })}
                />
              ) : (
                <Text>{t('ui.project.trendEmpty')}</Text>
              )}
            </Stack>
          ) : null}
        </Stack>
      ) : null}

      {scanMessage ? (
        <SectionMessage
          appearance={truncated ? 'warning' : 'information'}
          title={t(truncated ? 'ui.project.batchPartial' : 'ui.project.batch', { batch })}
        >
          <Text>{scanMessage}</Text>
          <Inline space="space.100" shouldWrap alignBlock="center">
            {nextCursor ? (
              <Button appearance="default" onClick={nextBatch} isDisabled={batchLoading}>
                {t('ui.project.nextBatch')}
              </Button>
            ) : null}
            {batch > 1 ? (
              <Button appearance="subtle" onClick={firstBatch} isDisabled={batchLoading}>
                {t('ui.project.firstBatch')}
              </Button>
            ) : null}
            {batchLoading ? <Spinner size="small" label={t('ui.project.loading')} /> : null}
          </Inline>
        </SectionMessage>
      ) : null}

      <Stack space="space.100">
        <Heading as="h3">{t('ui.project.chainHeading')}</Heading>
        <Text>{t('ui.project.chainIntro')}</Text>
        <Inline space="space.100" shouldWrap alignBlock="center">
          <Button appearance="default" onClick={() => runVerify(undefined)} isDisabled={verifying}>
            {chain ? t('ui.project.verifyAgain') : t('ui.project.verifyProject')}
          </Button>
          {chain?.nextCursor ? (
            <Button appearance="default" onClick={() => runVerify(chain.nextCursor)} isDisabled={verifying}>
              {t('ui.project.verifyNext')}
            </Button>
          ) : null}
          {verifying ? <Spinner size="small" label={t('ui.project.verifying')} /> : null}
        </Inline>
        {chain ? (
          <SectionMessage
            appearance={chain.failed || chain.ok === false ? 'error' : chain.truncated ? 'warning' : 'success'}
            title={
              chain.failed
                ? t('ui.project.chainCouldNotRun')
                : t(
                    chain.ok === false
                      ? 'ui.project.chainBroken'
                      : chain.truncated
                        ? 'ui.project.chainPartial'
                        : 'ui.project.chainOk',
                    { batch: chain.batch },
                  )
            }
          >
            <Text>{chain.message}</Text>
            {Array.isArray(chain.broken) && chain.broken.length ? (
              <Stack space="space.050">
                {chain.broken.map((item) => (
                  <Text key={item.issueKey}>
                    {t.plural('ui.project.brokenItem', item.problems, { issueKey: item.issueKey, kinds: item.kinds.join(', ') })}
                    {item.firstReceiptId ? t('ui.project.brokenFirstAt', { id: item.firstReceiptId }) : ''}
                  </Text>
                ))}
              </Stack>
            ) : null}
          </SectionMessage>
        ) : null}
      </Stack>

      <Stack space="space.100">
        <Heading as="h3">{t('ui.project.policyHeading')}</Heading>
        <Text>{t('ui.project.policyIntro', { source: policySource || 'builtin' })}</Text>
        {policyLoadState === 'failed' ? (
          <SectionMessage appearance="error" title={t('ui.common.policyLoadFailedTitle')}>
            <Text>{policyLoadError || t('ui.project.policyLoadErrorFallback')}</Text>
            <Text>{t('ui.common.policyLoadFailedSaveOff')}</Text>
            <Button onClick={() => loadPolicy(projectKey)}>{t('ui.common.retryLoadPolicy')}</Button>
          </SectionMessage>
        ) : null}
        {policyAccess && policyAccess.canEdit === false ? (
          <SectionMessage appearance="warning" title={t('ui.common.policyReadOnlyTitle')}>
            <Text>{policyAccess.reason || policyAccess.message}</Text>
          </SectionMessage>
        ) : null}
        {policyError ? (
          <SectionMessage appearance="error" title={t('ui.admin.errorTitle')}>
            <Text>{policyError}</Text>
          </SectionMessage>
        ) : null}
        {policySavedMessage ? (
          <SectionMessage appearance="success" title={t('ui.admin.savedTitle')}>
            <Text>{policySavedMessage}</Text>
          </SectionMessage>
        ) : null}
        <Inline space="space.100" shouldWrap>
          {['medium', 'high', 'critical'].map((level) => (
            <Button
              key={level}
              appearance={approvalFromRisk === level ? 'primary' : 'default'}
              isDisabled={policySaving}
              onClick={() => updateApprovalFromRisk(level)}
            >
              {t('ui.project.threshold', { level: t.value('ui.common.risk', level) })}
            </Button>
          ))}
        </Inline>
        <Inline space="space.100" shouldWrap>
          <Button
            appearance={requirePermission === 'none' ? 'primary' : 'default'}
            isDisabled={policySaving}
            onClick={() => updateRequirePermission('none')}
          >
            {t('ui.common.anySignedInUser')}
          </Button>
          <Button
            appearance={requirePermission === 'ADMINISTER_PROJECTS' ? 'primary' : 'default'}
            isDisabled={policySaving}
            onClick={() => updateRequirePermission('ADMINISTER_PROJECTS')}
          >
            {t('ui.common.projectAdminsOnly')}
          </Button>
        </Inline>
        <Label labelFor="cr-policy-allowed">{t('ui.project.allowedLabel')}</Label>
        <Textfield
          id="cr-policy-allowed"
          name="allowedAccountIds"
          value={allowedAccountIds}
          placeholder={t('ui.common.optionalAccountIds')}
          isDisabled={policySaving}
          onChange={(event) => updateAllowedAccountIds(fieldValue(event))}
        />
        <Button appearance="primary" onClick={save} isDisabled={policyBlock !== null}>
          {policySaving ? t('ui.common.savingPolicy') : t('ui.project.savePolicy')}
        </Button>
        {policy ? <Text>{t('ui.project.savedThreshold', { level: t.value('ui.common.risk', policy.approvalFromRisk) })}</Text> : null}
      </Stack>

      <PolicyPreview
        projectKey={projectKey}
        approvalFromRisk={approvalFromRisk}
        allowedAccountIds={allowedAccountIds}
        requirePermission={requirePermission}
      />

      <Stack space="space.100">
        <FilterControls
          idPrefix="cr-project-filter"
          applied={applied}
          onApply={applyFilters}
          onClear={clearFilters}
          reviewStatuses={['pending', 'approved', 'declined', 'not_required']}
          searchPlaceholder={t('ui.project.searchPlaceholder')}
          note={filterNote}
        />
        {filterError ? (
          <SectionMessage appearance="error" title={t('ui.common.filterNotApplied')}>
            <Text>{filterError}</Text>
          </SectionMessage>
        ) : null}
        <Inline space="space.100" shouldWrap>
          <Button appearance="subtle" isDisabled={exporting} onClick={() => runExport('json')}>
            {t('ui.common.exportJson')}
          </Button>
          <Button appearance="subtle" isDisabled={exporting} onClick={() => runExport('csv')}>
            {t('ui.common.exportCsv')}
          </Button>
        </Inline>
        {actionError ? (
          <SectionMessage appearance="error" title={t('ui.common.actionFailed')}>
            <Text>{actionError}</Text>
          </SectionMessage>
        ) : null}
      </Stack>

      {receipts.length === 0 ? (
        <EmptyState
          header={t('ui.project.emptyHeader')}
          description={t('ui.project.emptyDescription')}
        />
      ) : (
        receipts.map((receipt) => {
          const input = receipt.input || {};
          const issueKey = input.issueKey || t('ui.project.unknownIssue');
          return (
            <Stack key={`${issueKey}-${receipt.receiptId}`} space="space.050">
              <Heading as="h3">{issueKey}: {input.summary || receipt.receiptId}</Heading>
              <Inline space="space.100" shouldWrap alignBlock="center">
                <Lozenge appearance={receipt.result === 'accepted' ? 'success' : 'removed'}>
                  {t.value('ui.common.result', receipt.result)}
                </Lozenge>
                {input.riskLevel ? (
                  <Lozenge appearance={riskAppearance(input.riskLevel)}>
                    {t('ui.common.riskLozenge', { level: t.value('ui.common.risk', input.riskLevel) })}
                  </Lozenge>
                ) : null}
                {receipt.review?.status && receipt.review.status !== 'not_required' ? (
                  <Lozenge appearance={reviewAppearance(receipt.review.status)}>
                    {t('ui.common.reviewLozenge', { status: t.value('ui.common.review', receipt.review.status) })}
                  </Lozenge>
                ) : null}
                <Text>{formatTimestamp(receipt.timestamp)}</Text>
              </Inline>
              <ReviewLine review={reviewOf(receipt)} />
              <Text>{t('ui.common.receiptId', { id: receipt.receiptId })}</Text>
            </Stack>
          );
        })
      )}

      <ModalTransition>
        {exportDoc ? (
          <Modal onClose={() => setExportDoc(null)}>
            <ModalHeader>
              <ModalTitle>{exportDoc.filename || t('ui.project.exportTitle')}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>
                {t.plural('ui.project.exportCopy', exportDoc.count, {
                  format: exportDoc.format,
                  issues: t.plural('ui.project.exportIssues', exportDoc.issueCount ?? 0),
                })}
              </Text>
              {exportDoc.format === 'json' && exportDoc.verifyCommand ? (
                <Text>
                  {t('ui.common.exportVerifyHint', {
                    filename: exportDoc.filename || 'export.json',
                    command: exportDoc.verifyCommand,
                  })}
                </Text>
              ) : null}
              {exportDoc.truncated && exportDoc.message ? (
                <SectionMessage appearance="warning" title={t('ui.project.exportPartial')}>
                  <Text>{exportDoc.message}</Text>
                </SectionMessage>
              ) : null}
              <CodeBlock
                language={exportDoc.format === 'json' ? 'json' : 'text'}
                text={exportDoc.content || ''}
                shouldWrapLongLines
              />
            </ModalBody>
            <ModalFooter>
              <Button appearance="primary" onClick={() => setExportDoc(null)}>
                {t('ui.common.closeExport')}
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode>{withI18n(<App />)}</React.StrictMode>);
