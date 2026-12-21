import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Heading, Inline, Label, Lozenge, SectionMessage, Stack, Text, Textfield } from '@forge/react';
import { invoke } from '@forge/bridge';
import { createLatestGate, fieldValue, peopleFromResponse, responseError, riskAppearance } from './shared';
import { ReviewerPeople } from './people';
import { useT } from './i18n';

const RISKS = ['low', 'medium', 'high', 'critical'];

/**
 * Dry-run policy preview (ROADMAP P2.10). Shows which risk levels the current (possibly unsaved)
 * policy would hold for review, and lets the user check a proposal without recording it.
 * Calls the `previewPolicy` resolver, which never writes storage or comments on an issue.
 */
export const PolicyPreview = ({ projectKey, approvalFromRisk, allowedAccountIds, requirePermission }) => {
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [summary, setSummary] = useState('');
  const [riskLevel, setRiskLevel] = useState('high');
  const [confidence, setConfidence] = useState('0.8');
  const [reasons, setReasons] = useState('');
  const [checking, setChecking] = useState(false);
  const [dryRun, setDryRun] = useState(null);
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  // Only the newest previewPolicy / dry-run response may update the component.
  const previewGate = useRef(null);
  if (!previewGate.current) {
    previewGate.current = createLatestGate();
  }
  const dryRunGate = useRef(null);
  if (!dryRunGate.current) {
    dryRunGate.current = createLatestGate();
  }
  const checkingRef = useRef(false);

  const loadPreview = useCallback(() => {
    const token = previewGate.current.begin();
    setPreviewLoading(true);
    return invoke('previewPolicy', {
      projectKey: projectKey || undefined,
      approvalFromRisk,
      allowedAccountIds,
      requirePermission,
    })
      .then((response) => {
        if (!previewGate.current.isCurrent(token)) {
          return;
        }
        if (response?.ok) {
          setPreview(response);
          setPreviewError(null);
        } else {
          setPreview(null);
          setPreviewError(responseError(response, tRef.current('ui.preview.previewFailed')));
        }
      })
      .catch((caught) => {
        if (!previewGate.current.isCurrent(token)) {
          return;
        }
        setPreview(null);
        setPreviewError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (previewGate.current.isCurrent(token)) {
          setPreviewLoading(false);
        }
      });
  }, [projectKey, approvalFromRisk, allowedAccountIds, requirePermission]);

  useEffect(() => {
    loadPreview();
    return () => {
      previewGate.current.begin();
    };
  }, [loadPreview]);

  // Any change to the policy draft or proposal inputs invalidates the last dry-run verdict
  // (and any in-flight check) so an earlier result is never shown for different inputs.
  useEffect(() => {
    dryRunGate.current.begin();
    checkingRef.current = false;
    setDryRun(null);
    setChecking(false);
    return () => {
      dryRunGate.current.begin();
      checkingRef.current = false;
    };
  }, [projectKey, approvalFromRisk, allowedAccountIds, requirePermission, summary, riskLevel, confidence, reasons]);

  const check = async () => {
    if (checkingRef.current || checking) {
      return;
    }
    checkingRef.current = true;
    const token = dryRunGate.current.begin();
    setChecking(true);
    try {
      const response = await invoke('previewPolicy', {
        projectKey: projectKey || undefined,
        approvalFromRisk,
        allowedAccountIds,
        requirePermission,
        summary,
        riskLevel,
        confidence,
        reasons,
      });
      if (!dryRunGate.current.isCurrent(token)) {
        return;
      }
      if (!response?.ok) {
        setDryRun({
          result: 'error',
          message: responseError(response, tRef.current('ui.preview.dryRunFailed')),
          errors: [],
        });
        return;
      }
      setDryRun(response.proposal || { result: 'error', message: response.message, errors: [] });
    } catch (caught) {
      if (!dryRunGate.current.isCurrent(token)) {
        return;
      }
      setDryRun({ result: 'error', message: caught instanceof Error ? caught.message : String(caught), errors: [] });
    } finally {
      if (dryRunGate.current.isCurrent(token)) {
        checkingRef.current = false;
        setChecking(false);
      }
    }
  };

  const dryRunAppearance = !dryRun
    ? 'information'
    : dryRun.result === 'rejected' || dryRun.result === 'error'
      ? 'error'
      : dryRun.reviewStatus === 'pending'
        ? 'warning'
        : 'success';

  return (
    <Stack space="space.100">
      <Heading as="h3">{t('ui.preview.heading')}</Heading>
      <Text>{t('ui.preview.intro')}</Text>
      {previewError ? (
        <SectionMessage appearance="error" title={t('ui.preview.errorTitle')}>
          <Text>{previewError}</Text>
          <Button appearance="default" onClick={loadPreview} isDisabled={previewLoading}>
            {t('ui.common.retryLoad')}
          </Button>
        </SectionMessage>
      ) : null}
      {preview?.matrix ? (
        <Stack space="space.050">
          <Inline space="space.100" shouldWrap alignBlock="center">
            {preview.matrix.map((row) => (
              <Lozenge key={row.riskLevel} appearance={row.reviewStatus === 'pending' ? 'moved' : 'success'}>
                {t(row.reviewStatus === 'pending' ? 'ui.preview.needsDecision' : 'ui.preview.noReview', {
                  level: t.value('ui.common.risk', row.riskLevel),
                })}
              </Lozenge>
            ))}
          </Inline>
          <Text>{preview.summary}</Text>
          <Text>{t('ui.preview.whoMayDecide', { reviewers: preview.reviewers })}</Text>
          <ReviewerPeople people={peopleFromResponse(preview)} label={t('ui.people.allowListed')} />
        </Stack>
      ) : null}

      <Heading as="h4">{t('ui.preview.checkHeading')}</Heading>
      <Label labelFor="dryRunSummary">{t('ui.preview.summary')}</Label>
      <Textfield
        id="dryRunSummary"
        name="dryRunSummary"
        value={summary}
        placeholder={t('ui.preview.summaryPlaceholder')}
        onChange={(event) => setSummary(fieldValue(event))}
      />
      <Inline space="space.100" shouldWrap>
        {RISKS.map((level) => (
          <Button
            key={level}
            appearance={riskLevel === level ? 'primary' : 'default'}
            onClick={() => setRiskLevel(level)}
          >
            {t('ui.preview.risk', { level: t.value('ui.common.risk', level) })}
          </Button>
        ))}
      </Inline>
      <Label labelFor="dryRunConfidence">{t('ui.preview.confidence')}</Label>
      <Textfield
        id="dryRunConfidence"
        name="dryRunConfidence"
        value={confidence}
        onChange={(event) => setConfidence(fieldValue(event))}
      />
      <Label labelFor="dryRunReasons">{t('ui.preview.reasons')}</Label>
      <Textfield
        id="dryRunReasons"
        name="dryRunReasons"
        value={reasons}
        placeholder={t('ui.preview.reasonsPlaceholder')}
        onChange={(event) => setReasons(fieldValue(event))}
      />
      <Inline space="space.100" alignBlock="center">
        <Button appearance="default" isDisabled={checking} onClick={check}>
          {t('ui.preview.check')}
        </Button>
        {dryRun?.riskLevel ? <Lozenge appearance={riskAppearance(dryRun.riskLevel)}>
            {t('ui.common.riskLozenge', { level: t.value('ui.common.risk', dryRun.riskLevel) })}
          </Lozenge> : null}
      </Inline>
      {dryRun ? (
        <SectionMessage appearance={dryRunAppearance} title={t(
            dryRun.result === 'accepted'
              ? 'ui.preview.wouldAccept'
              : dryRun.result === 'rejected'
                ? 'ui.preview.wouldReject'
                : 'ui.preview.failedTitle',
          )}>
          <Text>{dryRun.message}</Text>
          {Array.isArray(dryRun.errors) && dryRun.errors.length > 0 ? (
            <Stack space="space.025">
              {dryRun.errors.map((item, index) => (
                <Text key={`dry-run-error-${index}`}>• {item}</Text>
              ))}
            </Stack>
          ) : null}
        </SectionMessage>
      ) : null}
    </Stack>
  );
};
