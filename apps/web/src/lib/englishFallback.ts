import type { i18n as I18n } from 'i18next';

const NAMESPACE = 'translation';

/**
 * English under the visitor's own language, for a text their locale file may lack. `pnpm check` refuses a missing
 * key, so nothing on screen waits for it: i18next starts without a fallback and this adds one later. Calls share
 * one load; a failed one is tried again by the next call.
 */
export function englishFallback(i18n: I18n, load: () => Promise<{ default: Record<string, unknown> }>): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    pending ??= (async () => {
      // Already there when the visitor picked English meanwhile
      if (!i18n.hasResourceBundle('en', NAMESPACE)) i18n.addResourceBundle('en', NAMESPACE, (await load()).default);
      // i18next reads this option at every lookup and language change
      i18n.options.fallbackLng = ['en'];
    })().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}
