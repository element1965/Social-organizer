import { Fragment, use, useDeferredValue, useMemo, type ReactNode } from 'react';
import { RTL_LANGUAGES, type SupportedLanguage } from '@so/i18n/languages';
import type { HomeCopy, Plural } from './en';
import { homeCopyNow, loadHomeCopy, type LoadedCopy } from './load';

export interface Words {
  lang: SupportedLanguage;
  dir: 'ltr' | 'rtl';
  /** Between two parts of one heading: Chinese, Japanese and Thai do not part words with spaces. */
  gap: '' | ' ';
  copy: HomeCopy;
  number: (value: number) => string;
  /** "$1,000" in English, "1 000 $" in the others, as in the app. */
  money: (value: number) => string;
  plural: (forms: Plural, count: number) => string;
}

function homeWords({ lang, copy }: LoadedCopy): Words {
  const english = lang === 'en';
  const rtl = RTL_LANGUAGES.includes(lang);
  const rules = new Intl.PluralRules(lang);
  // Many languages leave four digits ungrouped; sums and counts change under the reader's eyes here and should keep their shape.
  const number = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, english ? ',' : '\u00a0');
  // Between Arabic or Hebrew words a sum would be read as "$ 000 1" without its own direction.
  const money = (value: number) => (english ? `$${number(value)}` : rtl ? `\u2066${number(value)}\u00a0$\u2069` : `${number(value)}\u00a0$`);
  return {
    lang,
    dir: rtl ? 'rtl' : 'ltr',
    gap: ['zh', 'ja', 'th'].includes(lang) ? '' : ' ',
    copy,
    number,
    money,
    plural: (forms, count) => fill(forms[rules.select(count)] ?? forms.other, { count: number(count) }),
  };
}

/** The page's words. While another language is on its way the page stays in the one it has. */
export function useHomeWords(current: SupportedLanguage): Words {
  const lang = useDeferredValue(current);
  const loaded = homeCopyNow(lang) ?? use(loadHomeCopy(lang));
  return useMemo(() => homeWords(loaded), [loaded]);
}

/** Puts values in place of `{name}`. */
export const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);

/** A string of the copy with its `<b>` and, where the page gives an address, its `<a>`. */
export function Rich({ text, link }: { text: string; link?: (children: ReactNode) => ReactNode }) {
  return text.split(/(<b>.*?<\/b>|<a>.*?<\/a>)/).map((part, i) => {
    const inner = part.slice(3, -4);
    if (part.startsWith('<b>')) return <b key={i}>{inner}</b>;
    if (part.startsWith('<a>')) return <Fragment key={i}>{link ? link(inner) : inner}</Fragment>;
    return part;
  });
}
