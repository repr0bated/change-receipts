import React, { useEffect, useState } from 'react';
import { Button, DatePicker, ErrorMessage, Heading, Inline, Label, Stack, Text, Textfield } from '@forge/react';
import { fieldValue } from './shared';
import { englishT, useT } from './i18n';

const RISKS = ['low', 'medium', 'high', 'critical'];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Drop empty fields so the filter object matches schemas/receipt-filter.schema.json. */
export const compactFilter = (filter) => {
  const out = {};
  ['riskLevel', 'result', 'reviewStatus', 'decidedBy', 'query', 'fromDate', 'toDate'].forEach((field) => {
    const value = filter?.[field];
    if (typeof value === 'string' && value.trim()) {
      out[field] = value.trim();
    }
  });
  return out;
};

/** Client-side pre-check; the resolver re-validates strictly against the schema. */
export const dateRangeError = (fromDate, toDate, t = englishT) => {
  if (fromDate && !DATE_ONLY.test(fromDate)) {
    return t('ui.filters.fromInvalid');
  }
  if (toDate && !DATE_ONLY.test(toDate)) {
    return t('ui.filters.toInvalid');
  }
  if (fromDate && toDate && fromDate > toDate) {
    return t('ui.filters.rangeInverted', { from: fromDate, to: toDate });
  }
  return null;
};

export const describeFilter = (filter, t = englishT) => {
  const parts = [];
  const f = compactFilter(filter);
  if (f.result) parts.push(t.value('ui.common.result', f.result));
  if (f.riskLevel) parts.push(t('ui.filters.partRisk', { level: t.value('ui.common.risk', f.riskLevel) }));
  if (f.reviewStatus) parts.push(t('ui.filters.partReview', { status: t.value('ui.common.review', f.reviewStatus) }));
  if (f.decidedBy) parts.push(t('ui.filters.partReviewer', { reviewer: f.decidedBy }));
  if (f.fromDate || f.toDate) {
    parts.push(t('ui.filters.partDates', { from: f.fromDate || t('ui.filters.any'), to: f.toDate || t('ui.filters.any') }));
  }
  if (f.query) parts.push(t('ui.filters.partSearch', { query: f.query }));
  return parts.length ? parts.join(' · ') : t('ui.filters.none');
};

/**
 * Labelled, keyboard-usable filter controls shared by the issue panel and the project page.
 * Result/risk/review buttons apply at once; search, reviewer, and dates apply with "Apply filters".
 * The parent persists applied filters per user (resolver `remember: true`).
 */
export const FilterControls = ({ idPrefix, applied, onApply, onClear, reviewStatuses, searchPlaceholder, note }) => {
  const [query, setQuery] = useState(applied?.query || '');
  const [decidedBy, setDecidedBy] = useState(applied?.decidedBy || '');
  const [fromDate, setFromDate] = useState(applied?.fromDate || '');
  const [toDate, setToDate] = useState(applied?.toDate || '');
  const [localError, setLocalError] = useState(null);
  const t = useT();

  useEffect(() => {
    setQuery(applied?.query || '');
    setDecidedBy(applied?.decidedBy || '');
    setFromDate(applied?.fromDate || '');
    setToDate(applied?.toDate || '');
    setLocalError(null);
  }, [applied]);

  const updateFromDate = (value) => {
    setFromDate(typeof value === 'string' ? value : '');
    setLocalError(null);
  };

  const updateToDate = (value) => {
    setToDate(typeof value === 'string' ? value : '');
    setLocalError(null);
  };

  const clear = () => {
    setLocalError(null);
    onClear();
  };

  const apply = (overrides = {}) => {
    const next = compactFilter({ ...applied, query, decidedBy, fromDate, toDate, ...overrides });
    const problem = dateRangeError(next.fromDate, next.toDate, t);
    setLocalError(problem);
    if (problem) {
      return;
    }
    onApply(next);
  };

  const pick = (field, value) => apply({ [field]: value });
  const id = (name) => `${idPrefix}-${name}`;

  return (
    <Stack space="space.100">
      <Heading as="h3">{t('ui.filters.heading')}</Heading>
      <Text>{t('ui.filters.active', { description: describeFilter(applied, t) })}</Text>
      {note ? <Text>{note}</Text> : null}

      <Label labelFor={id('query')}>{t('ui.filters.search')}</Label>
      <Textfield
        id={id('query')}
        name="query"
        value={query}
        placeholder={searchPlaceholder}
        onChange={(event) => setQuery(fieldValue(event))}
      />

      <Label labelFor={id('reviewer')}>{t('ui.filters.reviewer')}</Label>
      <Textfield
        id={id('reviewer')}
        name="decidedBy"
        value={decidedBy}
        placeholder={t('ui.filters.reviewerPlaceholder')}
        onChange={(event) => setDecidedBy(fieldValue(event))}
      />

      <Inline space="space.200" shouldWrap>
        <Stack space="space.050">
          <Label labelFor={id('from')}>{t('ui.filters.fromDate')}</Label>
          <DatePicker
            id={id('from')}
            name="fromDate"
            value={fromDate}
            dateFormat="YYYY-MM-DD"
            placeholder="YYYY-MM-DD"
            maxDate={toDate || undefined}
            isInvalid={Boolean(localError && fromDate)}
            onChange={updateFromDate}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor={id('to')}>{t('ui.filters.toDate')}</Label>
          <DatePicker
            id={id('to')}
            name="toDate"
            value={toDate}
            dateFormat="YYYY-MM-DD"
            placeholder="YYYY-MM-DD"
            minDate={fromDate || undefined}
            isInvalid={Boolean(localError && toDate)}
            onChange={updateToDate}
          />
        </Stack>
      </Inline>
      {localError ? <ErrorMessage>{localError}</ErrorMessage> : null}

      <Inline space="space.100" shouldWrap>
        <Button appearance="primary" onClick={() => apply()}>
          {t('ui.filters.apply')}
        </Button>
        <Button appearance="subtle" onClick={clear}>
          {t('ui.filters.clear')}
        </Button>
      </Inline>

      <Text>{t('ui.filters.result')}</Text>
      <Inline space="space.100" shouldWrap>
        <Button appearance={!applied?.result ? 'primary' : 'default'} onClick={() => pick('result', '')}>
          {t('ui.filters.allResults')}
        </Button>
        <Button appearance={applied?.result === 'accepted' ? 'primary' : 'default'} onClick={() => pick('result', 'accepted')}>
          {t('ui.filters.accepted')}
        </Button>
        <Button appearance={applied?.result === 'rejected' ? 'primary' : 'default'} onClick={() => pick('result', 'rejected')}>
          {t('ui.filters.rejected')}
        </Button>
      </Inline>

      <Text>{t('ui.filters.risk')}</Text>
      <Inline space="space.100" shouldWrap>
        <Button appearance={!applied?.riskLevel ? 'primary' : 'default'} onClick={() => pick('riskLevel', '')}>
          {t('ui.filters.allRisks')}
        </Button>
        {RISKS.map((level) => (
          <Button
            key={level}
            appearance={applied?.riskLevel === level ? 'primary' : 'default'}
            onClick={() => pick('riskLevel', level)}
          >
            {t.value('ui.common.risk', level)}
          </Button>
        ))}
      </Inline>

      <Text>{t('ui.filters.reviewStatus')}</Text>
      <Inline space="space.100" shouldWrap>
        <Button appearance={!applied?.reviewStatus ? 'primary' : 'default'} onClick={() => pick('reviewStatus', '')}>
          {t('ui.filters.allReviews')}
        </Button>
        {reviewStatuses.map((status) => (
          <Button
            key={status}
            appearance={applied?.reviewStatus === status ? 'primary' : 'default'}
            onClick={() => pick('reviewStatus', status)}
          >
            {t.value('ui.common.review', status)}
          </Button>
        ))}
      </Inline>
    </Stack>
  );
};
