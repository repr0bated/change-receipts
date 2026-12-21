/**
 * Pure i18n helpers for the UI Kit chrome (ROADMAP P3.13). No React, no Forge imports, so they are unit-tested in Node.
 *
 * - Catalog: nested JSON in locales/<locale>.json (Forge `translations` in manifest.yml). English (en-US) is the default.
 * - Forge's own `t(key, defaultValue)` has no interpolation, so `{name}` placeholders are filled here.
 * - Only app chrome is translated. User text (summaries, reasons, errors, ids) is passed in as a value and never
 *   used as a key or template, and Jira comments stay server-built ADF with sanitized Unicode text.
 */

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

/** A bare dotted translation key such as `ui.project.headingFor`. */
const KEY_LIKE = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/;

const isObject = (value) => value !== null && typeof value === 'object';

/** True when an object looks like one of our catalogs (top-level `ui` or `app` sections). */
const isCatalog = (value) => isObject(value) && (isObject(value.ui) || isObject(value.app));

/**
 * Defensive unwrap of a module namespace object. Some bundlers hand back `{ default: catalog }`
 * instead of the catalog itself; if the value has a `default` catalog and no `ui`/`app` of its own,
 * follow `default` (including a wrapper of a wrapper) until a catalog is reached. Anything else is returned unchanged.
 */
export const unwrapCatalog = (catalog) => {
  let node = catalog;
  for (let depth = 0; depth < 2; depth += 1) {
    if (!isObject(node) || isCatalog(node) || !isObject(node.default)) {
      break;
    }
    node = node.default;
  }
  return node;
};

/** Dot-path lookup in a nested catalog. Returns the string or null. */
export const lookup = (catalog, key) => {
  catalog = unwrapCatalog(catalog);
  if (!catalog || typeof key !== 'string' || !key) {
    return null;
  }
  if (typeof catalog[key] === 'string') {
    return catalog[key];
  }
  let node = catalog;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(node, part)) {
      return null;
    }
    node = node[part];
  }
  return typeof node === 'string' ? node : null;
};

/** Fill `{name}` placeholders. Unknown or null values leave the placeholder visible so a missing value is obvious. */
export const format = (template, vars) => {
  if (typeof template !== 'string') {
    return '';
  }
  if (!vars || typeof vars !== 'object') {
    return template;
  }
  return template.replace(PLACEHOLDER, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) && vars[name] !== null && vars[name] !== undefined
      ? String(vars[name])
      : match,
  );
};

/** English plural rule: exactly 1 → `.one`, anything else → `.other`. */
export const pluralKey = (key, count) => `${key}.${count === 1 ? 'one' : 'other'}`;

/** Placeholder names used in a template, sorted and unique. */
export const placeholdersOf = (template) =>
  typeof template === 'string' ? [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]))].sort() : [];

/** Every leaf key of a nested catalog as dot paths. */
export const catalogKeys = (catalog, prefix = '') => {
  const keys = [];
  for (const [name, value] of Object.entries(catalog || {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    if (value && typeof value === 'object') {
      keys.push(...catalogKeys(value, path));
    } else {
      keys.push(path);
    }
  }
  return keys;
};

/**
 * Build `t(key, vars)` and `t.plural(key, count, vars)`.
 * `catalog` is the bundled English catalog (always available, so the UI never shows raw keys while Forge loads
 * translations or if loading fails). `forgeT` is Forge's translation function once ready, or null.
 *
 * @param {object} catalog
 * @param {((key: string, fallback: string) => string) | null} [forgeT]
 */
export const createT = (rawCatalog, forgeT = null) => {
  const catalog = unwrapCatalog(rawCatalog);
  const t = (key, vars) => {
    const fallback = lookup(catalog, key) ?? key;
    let raw = fallback;
    if (typeof forgeT === 'function') {
      try {
        const translated = forgeT(key, fallback);
        // Forge can report "ready" yet hand back the key itself when it could not resolve the key
        // (seen live on the production project page, 21 Dec 2026: labels rendered as "ui.project.headingFor").
        // Treat the raw key, a blank string, or a non-string as unresolved and use the bundled English.
        const unresolved =
          typeof translated !== 'string' ||
          translated.trim().length === 0 ||
          translated === key ||
          // Another unresolved key (e.g. the plural base "ui.project.statsTotal" for "...statsTotal.other").
          // No English catalog value is a bare dotted key, so this never hides a real translation.
          (KEY_LIKE.test(translated.trim()) && lookup(catalog, translated.trim()) === null &&
            /^(ui|app)\./.test(translated.trim()));
        raw = unresolved ? fallback : translated;
      } catch {
        raw = fallback;
      }
    }
    return format(raw, vars);
  };
  t.plural = (key, count, vars) => t(pluralKey(key, count), { count, ...(vars || {}) });
  /** Display label for a known data value (risk, result, review status); unknown values pass through unchanged. */
  t.value = (prefix, value) => {
    const raw = value === null || value === undefined ? '' : String(value);
    return raw && lookup(catalog, `${prefix}.${raw}`) !== null ? t(`${prefix}.${raw}`) : raw;
  };
  return t;
};
