import { Fragment, type ReactNode } from 'react';
import type { SupportedLanguage } from '@so/i18n/languages';
import { en, type HomeCopy, type Plural } from './en';
import { ru } from './ru';

/**
 * The home page speaks the languages its words have been approved in; everyone else reads English. It is apart from the
 * app's 28 locale files, so a language is added here by adding its file.
 */
const COPIES = { en, ru } satisfies Partial<Record<SupportedLanguage, HomeCopy>>;
export type HomeLanguage = keyof typeof COPIES;
export const HOME_LANGUAGES = Object.keys(COPIES) as HomeLanguage[];
export const homeLanguage = (code: string): HomeLanguage => (code in COPIES ? (code as HomeLanguage) : 'en');

export interface Words {
  lang: HomeLanguage;
  copy: HomeCopy;
  number: (value: number) => string;
  /** "$1,000" in English, "1 000 $" in the others, as in the app. */
  money: (value: number) => string;
  plural: (forms: Plural, count: number) => string;
}

export function homeWords(lang: HomeLanguage): Words {
  const nf = new Intl.NumberFormat(lang === 'en' ? 'en-US' : lang);
  const rules = new Intl.PluralRules(lang);
  // Russian leaves four digits ungrouped; sums and counts change under the reader's eyes here and should keep their shape.
  const number = (value: number) => (lang === 'en' ? nf.format(value) : String(value).replace(/\B(?=(\d{3})+$)/g, '\u00a0'));
  return {
    lang,
    copy: COPIES[lang],
    number,
    money: (value) => (lang === 'en' ? `$${number(value)}` : `${number(value)}\u00a0$`),
    plural: (forms, count) => fill(forms[rules.select(count)] ?? forms.other, { count: number(count) }),
  };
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
