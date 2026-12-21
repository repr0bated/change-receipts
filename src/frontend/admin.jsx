import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  HelperMessage,
  Inline,
  Label,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { PolicyPreview } from './policy-preview';
import { createLatestGate, fieldValue, policyFormFromResponse, policySaveBlock, responseError } from './shared';
import { useT, withI18n } from './i18n';

const App = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [approvalFromRisk, setApprovalFromRisk] = useState('high');
  const [allowedAccountIds, setAllowedAccountIds] = useState('');
  const [requirePermission, setRequirePermission] = useState('none');
  const [source, setSource] = useState(null);
  const [access, setAccess] = useState(null);
  // 'loading' | 'loaded' | 'failed'. Save stays off unless 'loaded' so a failed read never saves defaults over the stored policy.
  const [loadState, setLoadState] = useState('loading');
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const t = useT();
  // Synchronous guard against rapid double-clicks before React commits the disabled state.
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  // Only the newest getPolicy / policyAccess read may update the form; a stored save invalidates any in-flight read.
  const policyGate = useRef(null);
  if (!policyGate.current) {
    policyGate.current = createLatestGate();
  }
  const policyAccessGate = useRef(null);
  if (!policyAccessGate.current) {
    policyAccessGate.current = createLatestGate();
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      savingRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Read-only check: the Save button is disabled (and the reason shown) when the server would refuse it.
    const token = policyAccessGate.current.begin();
    invoke('policyAccess', {})
      .then((response) => {
        if (policyAccessGate.current.isCurrent(token)) {
          setAccess(response?.ok ? response : null);
        }
      })
      .catch(() => {
        if (policyAccessGate.current.isCurrent(token)) {
          setAccess(null);
        }
      });
    return () => {
      policyAccessGate.current.begin();
    };
  }, []);

  const applyForm = (form) => {
    setApprovalFromRisk(form.approvalFromRisk);
    setAllowedAccountIds(form.allowedAccountIds);
    setRequirePermission(form.requirePermission);
  };

  const loadPolicy = useCallback(() => {
    const token = policyGate.current.begin();
    setLoadState('loading');
    setLoadError(null);
    return invoke('getPolicy', {})
      .then((response) => {
        if (!policyGate.current.isCurrent(token)) {
          return;
        }
        const parsed = policyFormFromResponse(response);
        if (!parsed.ok) {
          setLoadError(parsed.error);
          setLoadState('failed');
          return;
        }
        applyForm(parsed.form);
        setSource(parsed.source);
        setLoadState('loaded');
      })
      .catch((caught) => {
        if (!policyGate.current.isCurrent(token)) {
          return;
        }
        setLoadError(caught instanceof Error ? caught.message : String(caught));
        setLoadState('failed');
      })
      .finally(() => {
        if (policyGate.current.isCurrent(token)) {
          setLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    loadPolicy();
    return () => {
      policyGate.current.begin();
    };
  }, [loadPolicy]);

  const updateApprovalFromRisk = (level) => {
    if (savingRef.current) {
      return;
    }
    setApprovalFromRisk(level);
    setMessage(null);
    setError(null);
  };

  const updateRequirePermission = (permission) => {
    if (savingRef.current) {
      return;
    }
    setRequirePermission(permission);
    setMessage(null);
    setError(null);
  };

  const updateAllowedAccountIds = (value) => {
    if (savingRef.current) {
      return;
    }
    setAllowedAccountIds(value);
    setMessage(null);
    setError(null);
  };

  const saveBlock = policySaveBlock({ loadState, access, saving });

  const save = async () => {
    if (savingRef.current || policySaveBlock({ loadState, access, saving })) {
      return;
    }
    savingRef.current = true;
    setMessage(null);
    setError(null);
    setSaving(true);
    try {
      const response = await invoke('savePolicy', {
        approvalFromRisk,
        allowedAccountIds,
        requirePermission,
      });
      if (!mountedRef.current) {
        return;
      }
      if (!response?.ok) {
        setError(responseError(response, t('ui.common.couldNotSavePolicy')));
        return;
      }
      policyGate.current.begin();
      const saved = policyFormFromResponse({ ok: true, policy: response.policy, source: 'default' });
      if (saved.ok) {
        applyForm(saved.form);
      }
      setSource('default');
      setMessage(t('ui.admin.saved'));
    } catch (caught) {
      if (mountedRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label={t('ui.admin.loading')} />
        <Text>{t('ui.admin.loading')}</Text>
      </Inline>
    );
  }

  return (
    <Stack space="space.200">
      <Heading as="h2">{t('ui.admin.heading')}</Heading>
      <Text>{t('ui.admin.intro')}</Text>
      {source ? <Text>{t('ui.common.currentSource', { source })}</Text> : null}
      {error ? (
        <SectionMessage appearance="error" title={t('ui.admin.errorTitle')}>
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {loadState === 'failed' ? (
        <SectionMessage appearance="error" title={t('ui.common.policyLoadFailedTitle')}>
          <Text>{loadError || t('ui.admin.loadErrorFallback')}</Text>
          <Text>{t('ui.common.policyLoadFailedSaveOff')}</Text>
          <Button onClick={loadPolicy}>{t('ui.common.retryLoadPolicy')}</Button>
        </SectionMessage>
      ) : null}
      {access && access.canEdit === false ? (
        <SectionMessage appearance="warning" title={t('ui.common.policyReadOnlyTitle')}>
          <Text>{access.reason || access.message}</Text>
        </SectionMessage>
      ) : null}
      {message ? (
        <SectionMessage appearance="success" title={t('ui.admin.savedTitle')}>
          <Text>{message}</Text>
        </SectionMessage>
      ) : null}
      <Heading as="h3">{t('ui.admin.thresholdHeading')}</Heading>
      <Text>{t('ui.admin.thresholdIntro')}</Text>
      <Inline space="space.100" shouldWrap>
        {['medium', 'high', 'critical'].map((level) => (
          <Button
            key={level}
            appearance={approvalFromRisk === level ? 'primary' : 'default'}
            isDisabled={saving}
            onClick={() => updateApprovalFromRisk(level)}
          >
            {t.value('ui.common.risk', level)}
          </Button>
        ))}
      </Inline>
      <Heading as="h3">{t('ui.admin.whoHeading')}</Heading>
      <Inline space="space.100" shouldWrap>
        <Button
          appearance={requirePermission === 'none' ? 'primary' : 'default'}
          isDisabled={saving}
          onClick={() => updateRequirePermission('none')}
        >
          {t('ui.common.anySignedInUser')}
        </Button>
        <Button
          appearance={requirePermission === 'ADMINISTER_PROJECTS' ? 'primary' : 'default'}
          isDisabled={saving}
          onClick={() => updateRequirePermission('ADMINISTER_PROJECTS')}
        >
          {t('ui.common.projectAdminsOnly')}
        </Button>
      </Inline>
      <Label labelFor="cr-admin-allowed">{t('ui.admin.allowedLabel')}</Label>
      <Textfield
        id="cr-admin-allowed"
        name="allowedAccountIds"
        value={allowedAccountIds}
        placeholder={t('ui.common.optionalAccountIds')}
        isDisabled={saving}
        onChange={(event) => updateAllowedAccountIds(fieldValue(event))}
      />
      <HelperMessage>{t('ui.admin.allowedHint')}</HelperMessage>
      <Button appearance="primary" onClick={save} isDisabled={saveBlock !== null}>
        {saving ? t('ui.common.savingPolicy') : t('ui.admin.save')}
      </Button>
      <PolicyPreview
        approvalFromRisk={approvalFromRisk}
        allowedAccountIds={allowedAccountIds}
        requirePermission={requirePermission}
      />
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode>{withI18n(<App />)}</React.StrictMode>);
