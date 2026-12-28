import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { linkLanguage, RTL_LANGUAGES } from '@so/i18n/languages';
import { englishFallback } from './englishFallback';
import { languageOfTag } from './regionLanguages';
import { takeLinkLanguage, wasLinkLanguageApplied } from './linkLanguageOnce';

/**
 * Locales are loaded on demand: each `locales/<lang>.json` becomes its own chunk, and the app downloads only the
 * user's language before the first screen, English (the fallback) after it. Adding a language = adding one JSON file;
 * nothing else to register.
 */
const loaders = import.meta.glob<{ default: Record<string, unknown> }>('../../../../packages/i18n/locales/*.json');

const localeLoaders: Record<string, () => Promise<{ default: Record<string, unknown> }>> = {};
for (const [path, load] of Object.entries(loaders)) {
  const code = path.slice(path.lastIndexOf('/') + 1, -'.json'.length);
  localeLoaders[code] = load;
}

/** Languages that have a locale file, in a stable order. */
export const availableLanguages = Object.keys(localeLoaders).sort();

// The saved choice for this page as well, for a device whose storage is blocked
let savedInMemory: string | undefined;

/** Save the visitor's language on this device: the picker, a link's `?lang=`, a newcomer's invite language. */
export function saveLanguage(code: string) {
  savedInMemory = code;
  try { localStorage.setItem('language', code); } catch { /* storage unavailable */ }
}

/** A link's `?lang=` the first time this session sees that value (lib/linkLanguageOnce.ts), saved as the choice. */
function rememberLinkLanguage(search: string) {
  const linked = takeLinkLanguage(linkLanguage(new URLSearchParams(search).get('lang')));
  if (linked) saveLanguage(linked);
  return linked;
}

export function applyLinkLanguage(search: string) {
  const linked = rememberLinkLanguage(search);
  if (linked && linked !== i18n.language) void i18n.changeLanguage(linked);
}

/** The link's language unless this session has already applied that value (then the saved choice decides). */
export function freshLinkLanguage(value: string | null) {
  const linked = linkLanguage(value);
  return linked && !wasLinkLanguageApplied(linked) ? linked : undefined;
}

export function readSavedLanguage() {
  try {
    return linkLanguage(localStorage.getItem('language')) ?? linkLanguage(savedInMemory);
  } catch {
    return linkLanguage(savedInMemory);
  }
}

function detectLanguage(): string {
  // An explicit link takes precedence and is remembered like the language picker (once per value in a session).
  const linked = rememberLinkLanguage(window.location.search);
  if (linked) return linked;

  // 1. Explicit user choice persisted in localStorage
  const stored = readSavedLanguage();
  if (stored) return stored;

  // 2. Browser-preferred languages, first match by the 2-letter code
  const candidates = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of candidates) {
    if (!tag) continue;
    const short = languageOfTag(tag);
    if (localeLoaders[short]) return short;
  }

  // 3. Fallback
  return 'en';
}

const lazyLocales: BackendModule = {
  type: 'backend',
  init: () => {},
  read(language, _namespace, callback) {
    const load = localeLoaders[language];
    if (!load) {
      callback(null, {});
      return;
    }
    load()
      .then((module) => callback(null, module.default))
      .catch((error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), null));
  },
};

function applyDirection(language: string) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language;
  document.documentElement.dir = RTL_LANGUAGES.includes(language) ? 'rtl' : 'ltr';
}

i18n.on('languageChanged', applyDirection);

const firstLanguage = detectLanguage();

/** The language on screen, or the one the start is loading. */
export const languageInUse = () => i18n.language || firstLanguage;

/** Loads English under the current language (lib/englishFallback.ts). The start does it once the first screen is up. */
export const loadEnglishFallback = englishFallback(i18n, () => localeLoaders.en!());

// A language whose file did not come is shown in English
i18n.on('failedLoading', (language) => {
  if (language === 'en' || i18n.options.fallbackLng) return;
  void loadEnglishFallback().then(() => i18n.changeLanguage(i18n.language), () => undefined);
});

/** Resolves once the user's language is loaded, or English in its place. Await it before the first render. */
export const i18nReady = i18n
  .use(lazyLocales)
  .use(initReactI18next)
  .init({
    lng: firstLanguage,
    // For other languages English comes later (loadEnglishFallback): named here, it would be waited for
    fallbackLng: firstLanguage === 'en' ? 'en' : false,
    supportedLngs: availableLanguages,
    load: 'languageOnly',
    interpolation: { escapeValue: false },
    // Screens render after `i18nReady`; a language switch keeps the old texts until the new chunk arrives.
    react: { useSuspense: false },
  })
  .then(async () => {
    if (i18n.hasResourceBundle(firstLanguage, 'translation')) return;
    await loadEnglishFallback();
    await i18n.changeLanguage(firstLanguage);
  });

export default i18n;
