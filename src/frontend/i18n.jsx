import React, { useMemo } from 'react';
import { I18nProvider, useTranslation } from '@forge/react';
import en from '../../locales/en-US.json';
import { createT } from './i18n-core';

/** English translator from the bundled catalog, for code outside React components. */
export const englishT = createT(en);

/** Translator for UI Kit chrome: Forge i18n when ready (viewer's Jira locale), bundled English otherwise. */
export const useT = () => {
  const { t, ready } = useTranslation();
  return useMemo(() => createT(en, ready ? t : null), [t, ready]);
};

/** Wrap a UI Kit app so `useT` follows the viewer's locale. */
export const withI18n = (node) => <I18nProvider>{node}</I18nProvider>;
