import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@so/i18n/languages';
import { onRecovery } from '../../../lib/connectivity';
import { quietly } from '../../../lib/quietly';
import type { HomeCopy } from './en';

export interface LoadedCopy {
  lang: SupportedLanguage;
  copy: HomeCopy;
}

/** One file per language, each its own chunk: a reader downloads only their own. */
const files = import.meta.glob<Record<string, HomeCopy>>(['./*.ts', '!./load.ts']);

const loaded = new Map<SupportedLanguage, LoadedCopy>();
const asked = new Map<SupportedLanguage, Promise<LoadedCopy>>();
/** The words that came last: what is on screen. */
let latest: LoadedCopy | undefined;

async function read(lang: SupportedLanguage): Promise<LoadedCopy> {
  const copy = (await files[`./${lang}.ts`]?.())?.[lang];
  // main.tsx turns a missing file into an import of nothing (see lazyPage in App.tsx).
  if (!copy) throw Object.assign(new Error(`The home copy for ${lang} did not load`), { name: 'ChunkLoadError' });
  latest = { lang, copy };
  loaded.set(lang, latest);
  return latest;
}

async function find(lang: SupportedLanguage): Promise<LoadedCopy> {
  // With words on screen the first miss is quiet: only a second one means an old page after a deploy, and reloads it.
  if (latest) await quietly(() => read(lang)).catch(() => undefined);
  try {
    return loaded.get(lang) ?? await read(lang);
  } catch (error) {
    if (latest) return latest;
    if (lang === 'en') throw error;
    return loadHomeCopy('en');
  }
}

/** The words that are already here, without waiting. */
export const homeCopyNow = (lang: SupportedLanguage) => loaded.get(lang);

/**
 * The home page's words in a language. When its file does not come: the words on screen, or else English. Every call
 * gets the same promise, a failed one too, because `use` would wait forever for an answer that is new each time.
 */
export function loadHomeCopy(code: string): Promise<LoadedCopy> {
  const lang = SUPPORTED_LANGUAGES.find((known) => known === code.split('-')[0]) ?? 'en';
  let answer = asked.get(lang);
  if (!answer) {
    answer = find(lang);
    asked.set(lang, answer);
  }
  return answer;
}

// What did not come without a connection is asked for again.
onRecovery(() => {
  for (const lang of asked.keys()) if (!loaded.has(lang)) asked.delete(lang);
});
