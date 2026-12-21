import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  CodeBlock,
  EmptyState,
  ErrorMessage,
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
import {
  fieldValue,
  formatConfidence,
  formatTimestamp,
  reasonsOf,
  reviewAppearance,
  riskAppearance,
  createLatestGate,
  decisionOutcome,
  decisionNoteError,
  trimmedDecisionNote,
  responseError,
  clearedNoteKey,
  listFailureTarget,
  peopleFromResponse,
  reviewOf,
  fixHintsById,
} from './shared';
import { ReviewerPeople, ReviewLine } from './people';
import { AskAgent, AskAgentAboutReceipt, useRovoAgent } from './ask-agent';
import { issueAgentPrompts, receiptAgentPrompt } from './agent-prompts';
import { useT, withI18n } from './i18n';

const App = () => {
  const context = useProductContext();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [issueKey, setIssueKey] = useState(null);
  const [receipts, setReceipts] = useState([]);
  const [hintsById, setHintsById] = useState({});
  const [stats, setStats] = useState(null);
  const [rateLimit, setRateLimit] = useState(null);
  const [rateLimitText, setRateLimitText] = useState(null);
  const [storage, setStorage] = useState(null);
  const [rotationNote, setRotationNote] = useState(null);
  const [decisionNote, setDecisionNote] = useState(null);
  const [busyIds, setBusyIds] = useState({});
  const [notesById, setNotesById] = useState({});
  const [actionError, setActionError] = useState(null);
  // A failed reload after the trail was shown once: banner above the last loaded receipts, not the full-page error.
  const [refreshError, setRefreshError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [applied, setApplied] = useState({});
  const [filterError, setFilterError] = useState(null);
  const [filterNote, setFilterNote] = useState(null);
  const [exportDoc, setExportDoc] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [verifyDoc, setVerifyDoc] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [access, setAccess] = useState(null);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const t = useT();
  const agent = useRovoAgent(context?.extension?.issue?.key ?? null);
  // Callbacks read the latest translator through a ref so the locale arriving does not re-run the initial load.
  const tRef = useRef(t);
  tRef.current = t;
  // Only the newest listReceipts response may update the panel.
  const listGate = useRef(null);
  if (!listGate.current) {
    listGate.current = createLatestGate();
  }
  // True once a list has been shown; decides whether a failed list request is a banner or the full-page error.
  const loadedOnce = useRef(false);
  // Only the newest Verify hash chain response may update the hash-chain result.
  const verifyGate = useRef(null);
  if (!verifyGate.current) {
    verifyGate.current = createLatestGate();
  }
  // Only the newest Export response for the current view may open the export modal.
  const exportGate = useRef(null);
  if (!exportGate.current) {
    exportGate.current = createLatestGate();
  }
  // Only the newest decisionAccess response for the current issue may update access.
  const accessGate = useRef(null);
  if (!accessGate.current) {
    accessGate.current = createLatestGate();
  }
  // Bumped whenever the panel moves to another issue. In-flight work started for the previous
  // issue (a decision, a retry) compares against it so its late answer cannot touch the new issue.
  const viewRef = useRef(0);
  // Synchronous per-receipt in-flight guard so rapid double-clicks before re-render cannot fire
  // two concurrent decisions for the same receipt, while independent receipts can still be decided together.
  const busyIdsRef = useRef(null);
  if (!busyIdsRef.current) {
    busyIdsRef.current = new Set();
  }
  // Synchronous guards against rapid double-clicks before React commits disabled state.
  const refreshingRef = useRef(false);
  const exportingRef = useRef(false);
  const verifyingRef = useRef(false);
  const checkingAccessRef = useRef(false);
  // Always holds the latest applied filter so a post-decision or retry reload never reverts to a stale closure filter.
  const appliedRef = useRef({});
  appliedRef.current = applied;

  const invalidateExport = () => {
    exportGate.current.begin();
    exportingRef.current = false;
    setExportDoc(null);
    setExporting(false);
  };

  const reportLoadFailure = (message) => {
    if (listFailureTarget(loadedOnce.current) === 'banner') {
      setRefreshError(message);
    } else {
      setError(message);
    }
  };

  // Read-only check: can this user approve or decline here? The server still enforces it on every decision.
  const checkAccess = useCallback((key) => {
    const token = accessGate.current.begin();
    checkingAccessRef.current = true;
    setCheckingAccess(true);
    return invoke('decisionAccess', { issueKey: key })
      .then((response) => {
        if (accessGate.current.isCurrent(token)) {
          setAccess(response?.ok ? response : null);
        }
      })
      .catch(() => {
        if (accessGate.current.isCurrent(token)) {
          setAccess(null);
        }
      })
      .finally(() => {
        if (accessGate.current.isCurrent(token)) {
          checkingAccessRef.current = false;
          setCheckingAccess(false);
        }
      });
  }, []);

  const recheckAccess = () => {
    if (!issueKey || checkingAccessRef.current || checkingAccess) {
      return;
    }
    checkAccess(issueKey);
  };

  // Resolves to 'ok' when this response updated the panel, 'filter' when the filter was refused,
  // 'failed' when the trail could not be read, and 'stale' when a newer request superseded it.
  const load = useCallback((key, filter, remember = false) => {
    const token = listGate.current.begin();
    return invoke('listReceipts', { issueKey: key, ...compactFilter(filter), surface: 'issue', remember })
      .then((response) => {
        if (!listGate.current.isCurrent(token)) {
          return 'stale';
        }
        if (response?.ok) {
          setReceipts(Array.isArray(response.receipts) ? response.receipts : []);
          setHintsById(fixHintsById(response));
          setStats(response.stats ?? null);
          setRateLimit(response.rateLimit ?? null);
          setRateLimitText(response.rateLimitMessage ?? null);
          setStorage(response.storage ?? null);
          setFilterError(null);
          setError(null);
          setRefreshError(null);
          loadedOnce.current = true;
          if (remember) {
            setFilterNote(
              response.filterSaved ? tRef.current('ui.panel.filtersSaved') : tRef.current('ui.common.filtersNotSaved'),
            );
          }
          return 'ok';
        }
        if (Array.isArray(response?.filterErrors) && response.filterErrors.length) {
          setFilterError(response.filterErrors.join(' '));
          setFilterNote(null);
          return 'filter';
        }
        reportLoadFailure(responseError(response, tRef.current('ui.panel.loadErrorFallback')));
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

  // Primitive context values: useProductContext() may hand back a new object for the same issue,
  // and that must not reload the panel (which would wipe filters the user just applied).
  const hasContext = Boolean(context);
  const contextIssueKey = context?.extension?.issue?.key ?? null;

  useEffect(() => {
    if (!hasContext) {
      return;
    }
    // Another issue (or no issue key): drop everything that belonged to the previous issue,
    // including requests still in flight for it.
    viewRef.current += 1;
    verifyGate.current.begin();
    exportGate.current.begin();
    listGate.current.begin();
    accessGate.current.begin();
    loadedOnce.current = false;
    setLoading(true);
    setError(null);
    setRefreshError(null);
    refreshingRef.current = false;
    setRefreshing(false);
    setReceipts([]);
    setHintsById({});
    setStats(null);
    setRateLimit(null);
    setRateLimitText(null);
    setStorage(null);
    setRotationNote(null);
    setDecisionNote(null);
    setActionError(null);
    setFilterError(null);
    setFilterNote(null);
    setVerifyDoc(null);
    verifyingRef.current = false;
    setVerifying(false);
    setExportDoc(null);
    exportingRef.current = false;
    setExporting(false);
    setNotesById({});
    busyIdsRef.current.clear();
    setBusyIds({});
    setAccess(null);
    checkingAccessRef.current = false;
    setCheckingAccess(false);
    appliedRef.current = {};
    setApplied({});
    const key = contextIssueKey;
    if (!key) {
      setIssueKey(null);
      setLoading(false);
      setError(tRef.current('ui.panel.noIssueKey'));
      return;
    }
    setIssueKey(key);
    checkAccess(key);
    let alive = true;
    // Claimed before getSavedFilters so a newer issue (or a newer list request) makes this flow stale.
    const token = listGate.current.begin();
    let startedLoad = false;
    invoke('getSavedFilters', { issueKey: key, surface: 'issue' })
      .catch(() => null)
      .then((saved) => {
        if (!alive || !listGate.current.isCurrent(token)) {
          return undefined;
        }
        const filter = saved?.ok && saved.filter ? compactFilter(saved.filter) : {};
        appliedRef.current = filter;
        setApplied(filter);
        if (saved?.ok && saved.filter) {
          setFilterNote(tRef.current('ui.panel.filtersRestored'));
        }
        startedLoad = true;
        return load(key, filter, false);
      })
      .finally(() => {
        // Only this issue's own initial flow may clear the spinner: once load() has started it owns
        // the list gate, so before that the saved-filters token must still be current.
        if (alive && (startedLoad || listGate.current.isCurrent(token))) {
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [hasContext, contextIssueKey, load, checkAccess]);

  const applyFilters = (next) => {
    if (!issueKey) {
      return;
    }
    // The shown filters change only once the filtered trail is actually shown, so a failed
    // reload keeps the filter summary in step with the receipts on screen.
    load(issueKey, next, true).then((status) => {
      if (status === 'ok') {
        setApplied(next);
        appliedRef.current = next;
        invalidateExport();
      }
    });
  };

  // Re-read the trail with the filters currently shown (used by the refresh-failed banner and the full-page error).
  const retryLoad = async () => {
    if (!issueKey || refreshingRef.current || refreshing) {
      return;
    }
    const view = viewRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await load(issueKey, appliedRef.current, false);
    } finally {
      if (viewRef.current === view) {
        refreshingRef.current = false;
        setRefreshing(false);
      }
    }
  };

  const clearFilters = async () => {
    if (!issueKey) {
      return;
    }
    const token = listGate.current.begin();
    let cleared = null;
    try {
      cleared = await invoke('clearSavedFilters', { issueKey, surface: 'issue' });
    } catch (caught) {
      cleared = null;
    }
    if (!listGate.current.isCurrent(token)) {
      return;
    }
    load(issueKey, {}, false).then((status) => {
      if (status === 'ok') {
        setApplied({});
        appliedRef.current = {};
        invalidateExport();
        // A refused or failed clear (ok: false, e.g. storage_unavailable) must not claim the saved filter is gone.
        setFilterNote(t(clearedNoteKey(cleared)));
      }
    });
  };

  const setNoteFor = (receiptId, value) => {
    setNotesById((prev) => ({ ...prev, [receiptId]: value }));
  };

  const decide = async (receiptId, action) => {
    if (!issueKey || busyIdsRef.current.has(receiptId)) {
      return;
    }
    const rawNote = notesById[receiptId];
    const noteErr = decisionNoteError(rawNote, t);
    if (noteErr) {
      setActionError(noteErr);
      return;
    }
    const note = trimmedDecisionNote(rawNote);
    const view = viewRef.current;
    busyIdsRef.current.add(receiptId);
    setBusyIds((prev) => ({ ...prev, [receiptId]: true }));
    setActionError(null);
    setRotationNote(null);
    setDecisionNote(null);
    try {
      const response = await invoke(action, { issueKey, receiptId, ...(note ? { note } : {}) });
      // The panel moved to another issue while this decision was in flight: its outcome belongs to the old issue.
      if (viewRef.current !== view) {
        return;
      }
      const outcome = decisionOutcome(response, t('ui.panel.reviewNotSaved'));
      if (response?.ok) {
        setNotesById((prev) => {
          if (!(receiptId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[receiptId];
          return next;
        });
      }
      if (outcome.rotation) {
        setRotationNote(outcome.rotation);
      }
      if (outcome.note) {
        setDecisionNote(outcome.note);
      }
      if (outcome.error) {
        setActionError(outcome.error);
      }
      if (outcome.recheckAccess) {
        checkAccess(issueKey);
      }
      // A stored decision reseals the review, so an earlier hash-chain result or in-flight export no longer describes this trail.
      // Only this receipt's own buttons are disabled while it is decided, so another receipt can be decided meanwhile.
      if (response?.ok && !response.alreadyDecided) {
        verifyGate.current.begin();
        verifyingRef.current = false;
        setVerifyDoc(null);
        setVerifying(false);
        invalidateExport();
      }
      await load(issueKey, appliedRef.current, false);
    } catch (caught) {
      if (viewRef.current === view) {
        setActionError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (viewRef.current === view) {
        busyIdsRef.current.delete(receiptId);
        setBusyIds((prev) => {
          if (!(receiptId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[receiptId];
          return next;
        });
      }
    }
  };

  const runExport = async (format) => {
    if (!issueKey || exportingRef.current || exporting) {
      return;
    }
    exportingRef.current = true;
    const token = exportGate.current.begin();
    setActionError(null);
    setExporting(true);
    try {
      const response = await invoke('exportReceipts', { issueKey, format, ...compactFilter(applied) });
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

  const runVerify = async () => {
    if (!issueKey || verifyingRef.current || verifying) {
      return;
    }
    verifyingRef.current = true;
    const token = verifyGate.current.begin();
    setActionError(null);
    setVerifying(true);
    try {
      const response = await invoke('verifyReceipts', { issueKey });
      if (!verifyGate.current.isCurrent(token)) {
        return;
      }
      if (!response?.ok && !response?.report) {
        // No chain was checked (for example storage_unavailable): show why, not a hash-chain result.
        setVerifyDoc(null);
        setActionError(responseError(response, t('ui.panel.verifyFailed')));
      } else {
        setVerifyDoc(response);
      }
    } catch (caught) {
      if (!verifyGate.current.isCurrent(token)) {
        return;
      }
      // A thrown verify (timeout, network) checked nothing either: do not leave an earlier
      // "Hash chain verified" banner on screen under the failure.
      setVerifyDoc(null);
      setActionError(caught instanceof Error ? caught.message : String(caught));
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
        <Spinner size="medium" label={t('ui.panel.loading')} />
        <Text>{t('ui.panel.loading')}</Text>
      </Inline>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title={t('ui.panel.loadError')}>
        <Text>{error}</Text>
        {issueKey ? (
          <Button appearance="default" onClick={retryLoad} isDisabled={refreshing}>
            {t('ui.common.retryLoad')}
          </Button>
        ) : null}
      </SectionMessage>
    );
  }

  const pendingCount = stats?.pending ?? receipts.filter((receipt) => receipt.review?.status === 'pending').length;

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Heading as="h2">{issueKey ? t('ui.panel.headingFor', { issueKey }) : t('ui.panel.heading')}</Heading>
        <Text>
          {receipts.length === 0
            ? t('ui.panel.noMatches')
            : `${t.plural('ui.panel.count', receipts.length)}${
                pendingCount > 0 ? t('ui.panel.pendingSuffix', { pending: pendingCount }) : ''
              }`}
        </Text>
      </Stack>

      {pendingCount > 0 ? (
        <SectionMessage appearance="warning" title={t('ui.panel.pendingTitle')}>
          <Text>{t('ui.panel.pendingBody')}</Text>
        </SectionMessage>
      ) : null}

      {pendingCount > 0 && access && access.canDecide === false ? (
        <Stack space="space.050">
          <SectionMessage appearance="information" title={t('ui.panel.accessTitle')}>
            <Text>{access.reason || access.message}</Text>
            {access.reviewer ? <Text>{t('ui.panel.allowedReviewers', { reviewer: access.reviewer })}</Text> : null}
            <ReviewerPeople people={peopleFromResponse(access)} label={t('ui.people.askReviewers')} />
          </SectionMessage>
          {access.retryable ? (
            <Inline>
              <Button appearance="subtle" onClick={recheckAccess} isDisabled={checkingAccess}>
                {t('ui.panel.checkAccessAgain')}
              </Button>
            </Inline>
          ) : null}
        </Stack>
      ) : null}

      {rateLimit?.limited ? (
        <Stack space="space.050">
          <SectionMessage appearance="warning" title={t('ui.panel.pausedTitle')}>
            <Text>{rateLimitText || t('ui.panel.pausedFallback')}</Text>
          </SectionMessage>
          <Inline>
            <Button appearance="subtle" onClick={retryLoad} isDisabled={refreshing}>
              {t('ui.panel.refreshLimit')}
            </Button>
          </Inline>
        </Stack>
      ) : rateLimit && rateLimit.used > 0 ? (
        <Text>
          {t('ui.panel.limitLine', {
            remaining: rateLimit.remaining,
            max: rateLimit.max,
            minutes: rateLimit.windowMinutes,
          })}
        </Text>
      ) : null}

      {storage && (storage.percent >= 60 || storage.stored >= storage.maxReceipts - 10) ? (
        <SectionMessage appearance="information" title={t('ui.panel.storageTitle')}>
          <Text>
            {t('ui.panel.storageBody', { stored: storage.stored, max: storage.maxReceipts, percent: storage.percent })}
          </Text>
        </SectionMessage>
      ) : null}

      {rotationNote ? (
        <SectionMessage appearance="warning" title={t('ui.panel.rotatedTitle')}>
          <Text>{rotationNote}</Text>
        </SectionMessage>
      ) : null}

      {decisionNote ? (
        <SectionMessage appearance="information" title={t('ui.panel.alreadyDecidedTitle')}>
          <Text>{decisionNote}</Text>
        </SectionMessage>
      ) : null}

      {refreshError ? (
        <SectionMessage appearance="error" title={t('ui.common.refreshFailedTitle')}>
          <Text>{refreshError}</Text>
          <Text>{t('ui.common.refreshFailedKeep')}</Text>
          <Button appearance="default" onClick={retryLoad} isDisabled={refreshing}>
            {t('ui.common.retryLoad')}
          </Button>
        </SectionMessage>
      ) : null}

      {actionError ? (
        <SectionMessage appearance="error" title={t('ui.common.actionFailed')}>
          <Text>{actionError}</Text>
        </SectionMessage>
      ) : null}

      {verifyDoc?.message ? (
        <SectionMessage appearance={verifyDoc.ok ? 'success' : 'error'} title={t('ui.panel.hashChainTitle')}>
          <Text>{verifyDoc.message}</Text>
        </SectionMessage>
      ) : null}

      <AskAgent agent={agent} prompts={issueAgentPrompts(issueKey, { pendingCount })} />

      <FilterControls
        idPrefix="cr-issue-filter"
        applied={applied}
        onApply={applyFilters}
        onClear={clearFilters}
        reviewStatuses={['pending', 'approved', 'declined', 'not_required']}
        searchPlaceholder={t('ui.panel.searchPlaceholder')}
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
        <Button appearance="subtle" onClick={runVerify} isDisabled={verifying}>
          {t('ui.panel.verifyChain')}
        </Button>
        {verifying ? <Spinner size="small" label={t('ui.project.verifying')} /> : null}
      </Inline>

      {receipts.length === 0 ? (
        <EmptyState
          header={t('ui.panel.emptyHeader')}
          description={t('ui.panel.emptyDescription')}
        />
      ) : (
        receipts.map((receipt) => {
          const input = receipt.input || {};
          const reasons = reasonsOf(receipt);
          const errors = Array.isArray(receipt.errors) ? receipt.errors : [];
          const reviewStatusValue = receipt.review?.status;
          const pending = reviewStatusValue === 'pending';
          return (
            <Stack key={receipt.receiptId} space="space.100">
              <Heading as="h3">{input.summary || t('ui.common.receiptId', { id: receipt.receiptId })}</Heading>
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={receipt.result === 'accepted' ? 'success' : 'removed'}>
                  {t.value('ui.common.result', receipt.result)}
                </Lozenge>
                {input.riskLevel ? (
                  <Lozenge appearance={riskAppearance(input.riskLevel)}>
                    {t('ui.common.riskLozenge', { level: t.value('ui.common.risk', input.riskLevel) })}
                  </Lozenge>
                ) : null}
                {reviewStatusValue && reviewStatusValue !== 'not_required' ? (
                  <Lozenge appearance={reviewAppearance(reviewStatusValue)}>
                    {t('ui.common.reviewLozenge', { status: t.value('ui.common.review', reviewStatusValue) })}
                  </Lozenge>
                ) : null}
                <Text>{formatTimestamp(receipt.timestamp)}</Text>
              </Inline>
              <Text>{t('ui.panel.confidence', { value: formatConfidence(input.confidence) })}</Text>
              {reasons.length > 0 ? <Text>{t('ui.panel.reasons', { list: reasons.join('; ') })}</Text> : null}
              {errors.length > 0 ? <Text>{t('ui.panel.errors', { list: errors.join('; ') })}</Text> : null}
              {receipt.result === 'rejected' && hintsById[receipt.receiptId] ? (
                <Text>{t('ui.panel.howToFix', { list: hintsById[receipt.receiptId].join(' ') })}</Text>
              ) : null}
              <ReviewLine review={reviewOf(receipt)} />
              <Text>{t('ui.common.receiptId', { id: receipt.receiptId })}</Text>
              <AskAgentAboutReceipt agent={agent} item={receiptAgentPrompt(issueKey, receipt)} />
              {pending ? (() => {
                const noteValue = notesById[receipt.receiptId] || '';
                const noteErr = decisionNoteError(noteValue, t);
                const noteFieldId = `cr-note-${receipt.receiptId}`;
                const receiptBusy = Boolean(busyIds[receipt.receiptId]);
                return (
                  <Stack space="space.100">
                    {access?.canDecide !== false ? (
                      <Stack space="space.050">
                        <Label labelFor={noteFieldId}>{t('ui.panel.decisionNoteLabel')}</Label>
                        <Textfield
                          id={noteFieldId}
                          name="decisionNote"
                          value={noteValue}
                          placeholder={t('ui.panel.decisionNotePlaceholder')}
                          isDisabled={receiptBusy}
                          isInvalid={Boolean(noteErr)}
                          onChange={(event) => setNoteFor(receipt.receiptId, fieldValue(event))}
                        />
                        {noteErr ? <ErrorMessage>{noteErr}</ErrorMessage> : null}
                      </Stack>
                    ) : null}
                    <Inline space="space.100">
                      <Button
                        appearance="primary"
                        isDisabled={receiptBusy || access?.canDecide === false || Boolean(noteErr)}
                        onClick={() => decide(receipt.receiptId, 'approveReceipt')}
                      >
                        {t('ui.panel.approve', { id: receipt.receiptId })}
                      </Button>
                      <Button
                        appearance="danger"
                        isDisabled={receiptBusy || access?.canDecide === false || Boolean(noteErr)}
                        onClick={() => decide(receipt.receiptId, 'declineReceipt')}
                      >
                        {t('ui.panel.decline', { id: receipt.receiptId })}
                      </Button>
                    </Inline>
                  </Stack>
                );
              })() : null}
            </Stack>
          );
        })
      )}

      <ModalTransition>
        {exportDoc ? (
          <Modal onClose={() => setExportDoc(null)}>
            <ModalHeader>
              <ModalTitle>{exportDoc.filename || t('ui.panel.exportTitle')}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>{t.plural('ui.common.exportCopy', exportDoc.count, { format: exportDoc.format })}</Text>
              {exportDoc.format === 'json' && exportDoc.verifyCommand ? (
                <Text>
                  {t('ui.common.exportVerifyHint', {
                    filename: exportDoc.filename || 'export.json',
                    command: exportDoc.verifyCommand,
                  })}
                </Text>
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
