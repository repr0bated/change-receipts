import React, { useMemo } from 'react';
import { I18nProvider, useTranslation } from '@forge/react';
// Generated from locales/en-US.json by `npm run generate`. A direct .json import from outside src/ was not
// bundled as a plain catalog object by Forge's UI Kit bundler (seen live on 2.51.0).
import { enUS as en } from '../generated/en-us';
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
