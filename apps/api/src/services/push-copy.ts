import type { PrismaClient } from '@so/db';
import { linkLanguage, resources, type SupportedLanguage } from '@so/i18n';
import { sendPushNotification, type WebPushPayload } from './push.service.js';

/** Keys with a plain title and body; `networkReminder` has plural bodies and its own builder (network-growth.service). */
export type PushKey = Exclude<keyof typeof resources.en.push, 'networkReminder'>;

/**
 * The recipient's language as one of ours: the exact code, else its base before `-` or `_` (a legacy `ru-RU`),
 * else English. Never a prefix of a longer code: `fil` must not become `fi`.
 */
export function pushLanguage(lang: string | null | undefined): SupportedLanguage {
  return linkLanguage(lang) ?? linkLanguage(lang?.trim().split(/[-_]/)[0]?.toLowerCase()) ?? 'en';
}

/**
 * A push title and body from the `push` object of the recipient's locale, English when the key is missing there.
 * `{{name}}`-style placeholders take `vars`; a placeholder without a value stays as written.
 */
export function localizedPush(
  lang: string | null | undefined,
  key: PushKey,
  url: string,
  vars?: Record<string, string>,
): WebPushPayload {
  const copy = resources[pushLanguage(lang)].push?.[key] as { title?: string; body?: string } | undefined;
  const fallback = resources.en.push[key];
  const fill = (text: string) => (vars ? text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string) => vars[name] ?? all) : text);
  return { title: fill(copy?.title ?? fallback.title), body: fill(copy?.body ?? fallback.body), url };
}

// Serbian dates take the month in the genitive ("16. децембра"); ICU gives the nominative "децембар".
const SERBIAN_MONTHS_GENITIVE = [
  'јануара', 'фебруара', 'марта', 'априла', 'маја', 'јуна',
  'јула', 'августа', 'септембра', 'октобра', 'новембра', 'децембра',
];

/** A long date ("16 December 2028") in the recipient's language, as the push copy around it. */
export function pushDate(lang: string | null | undefined, date: Date): string {
  const language = pushLanguage(lang);
  // Serbian: genitive month and no closing period, which would double with the copy's own comma ("2028., јер")
  if (language === 'sr') return `${date.getUTCDate()}. ${SERBIAN_MONTHS_GENITIVE[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  return date.toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** One push per language: people who read the same language share one payload. */
export async function sendPushByLanguage(
  db: PrismaClient,
  users: ReadonlyArray<{ id: string; language: string | null }>,
  payload: (lang: SupportedLanguage) => WebPushPayload,
): Promise<void> {
  const buckets = new Map<SupportedLanguage, string[]>();
  for (const user of users) {
    const lang = pushLanguage(user.language);
    const ids = buckets.get(lang) ?? [];
    ids.push(user.id);
    buckets.set(lang, ids);
  }
  await Promise.all([...buckets.entries()].map(([lang, ids]) => sendPushNotification(db, ids, payload(lang))));
}

/** Same as `sendPushByLanguage` for bare ids: the languages are read first, deleted accounts are left out. */
export async function sendPushToUsers(
  db: PrismaClient,
  userIds: readonly string[],
  payload: (lang: SupportedLanguage) => WebPushPayload,
): Promise<void> {
  if (userIds.length === 0) return;
  const users = await db.user.findMany({
    where: { id: { in: [...userIds] }, deletedAt: null },
    select: { id: true, language: true },
  });
  await sendPushByLanguage(db, users, payload);
}
