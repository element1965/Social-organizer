import { WEB_APP_URL, SUPPORT_CHAT_ID } from '../deployment.js';
import { webhookSecretFor } from './telegram-webhook.js';
import { tgEscape } from './tg-html.js';
import { getDb, type PrismaClient } from '@so/db';
import { groupNumber } from '@so/shared';
import { SUPPORTED_LANGUAGES, resources } from '@so/i18n';
import { translateWithCache } from './translate.service.js';
import { isRetiredChainMessage } from './mvp-scope.js';
import { touchTelegramUser } from './activity.service.js';
import { networkReach } from './network.service.js';
import { pushLanguage } from './push-copy.js';
import { invalidateGraph } from './graph-cache.service.js';
import type { DeliveryGate, ProviderOutcome } from './provider-outcome.js';

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

/** Counter + info for users removed during a broadcast (blocked bot / deactivated) */
export const blockedCounter = {
  count: 0,
  removed: [] as RemovedUserInfo[],
  reset() { this.count = 0; this.removed = []; },
};

export interface RemovedUserInfo {
  name: string;
  platformId: string;
  userId: string;
  contacts: Array<{ type: string; value: string }>;
}

/** Remove a user who blocked the bot, unless the bot is not their only way in.
 *  Someone who can sign in with Google, Apple or a proven e-mail, or gets app push, only stops getting messages.
 *  If the user has confirmed connections or invitees — soft delete (mute) to keep their network intact (SO-15).
 *  Otherwise — hard delete with full cleanup (no traces left).
 *  Returns info about the removed user (for logging purposes). */
export async function removeBlockedUser(chatId: string | number): Promise<RemovedUserInfo | null> {
  const platformId = String(chatId);
  try {
    const db = getDb();
    const account = await db.platformAccount.findFirst({
      where: { platform: 'TELEGRAM', platformId },
      select: { userId: true },
    });
    if (account?.userId) {
      const userId = account.userId;
      if (await hasAnotherWayIn(db, userId)) return null;
      const { countConnections } = await import('./connection-request.service.js');
      // Fetch user info before deletion for logging
      const [user, contacts, usedInviteCount, connectionCount] = await Promise.all([
        db.user.findUnique({ where: { id: userId }, select: { name: true } }),
        db.userContact.findMany({ where: { userId }, select: { type: true, value: true } }),
        db.inviteLink.count({ where: { inviterId: userId, usedById: { not: null } } }),
        countConnections(db, userId),
      ]);

      // Same scenario rule as user.delete (SO-15): confirmed connections or invitees → soft delete
      if (usedInviteCount > 0 || connectionCount > 0) {
        // Has connections or invitees — soft delete (mute) so their network stays intact
        await db.user.update({
          where: { id: userId },
          data: {
            deletedAt: new Date(),
            // A muted person gives nothing; the network's budget sync reads this column
            budgetUpdatedAt: new Date(),
            name: 'Deleted user',
            bio: null,
            phone: null,
            photoUrl: null,
          },
        });
        console.log(`[TG Bot] Soft-deleted (muted) user ${platformId} (${user?.name}, userId: ${userId}) — ${connectionCount} connections, ${usedInviteCount} invitees`);
      } else {
        // No invitees — full delete with no traces, by the same steps as the person's own deletion: Needs they
        // took part in are locked and their goals recounted
        const { deleteUserAccount } = await import('./account-deletion.service.js');
        if (!(await deleteUserAccount(db, userId, { quiet: true }))) return null;
        console.log(`[TG Bot] Hard-deleted blocked user ${platformId} (${user?.name}, userId: ${userId})`);
      }

      // The graph re-reads this one person instead of the whole table
      invalidateGraph([userId]);

      blockedCounter.count += 1;
      const info: RemovedUserInfo = {
        name: user?.name ?? 'Unknown',
        platformId,
        userId,
        contacts,
      };
      blockedCounter.removed.push(info);
      return info;
    } else {
      // No user found — just clean up orphaned records
      const deleted = await db.platformAccount.deleteMany({
        where: { platform: 'TELEGRAM', platformId },
      });
      await db.botStart.deleteMany({ where: { chatId: platformId } });
      if (deleted.count > 0) blockedCounter.count += deleted.count;
      console.log(`[TG Bot] Removed orphaned platform account & botStart ${platformId}`);
      return null;
    }
  } catch (err) {
    console.error(`[TG Bot] Failed to remove blocked user ${platformId}:`, err);
    return null;
  }
}

async function hasAnotherWayIn(db: PrismaClient, userId: string): Promise<boolean> {
  const person = await db.user.findUnique({
    where: { id: userId },
    select: {
      emailVerifiedAt: true,
      platformAccounts: { where: { platform: { not: 'TELEGRAM' } }, select: { id: true }, take: 1 },
      _count: { select: { pushSubscriptions: true, nativePushTokens: true } },
    },
  });
  if (!person) return false;
  return !!person.emailVerifiedAt || person.platformAccounts.length > 0
    || person._count.pushSubscriptions + person._count.nativePushTokens > 0;
}

/** Check if the bot can reach a chat (user hasn't blocked the bot).
 *  Returns true if chat is accessible, false if blocked/deactivated/not found. */
export async function checkChatExists(chatId: string | number): Promise<boolean> {
  // No token = misconfiguration, not a blocked user: never treat it as "unreachable".
  if (!TELEGRAM_BOT_TOKEN) return true;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getChat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId }),
    });
    const json = (await res.json()) as TgApiResponse;
    if (json.ok) return true;
    // Only 403 (bot was blocked / user is deactivated) means the user is gone. "chat not found" (400)
    // also comes for people who use the app but never pressed Start in the bot, and 429 / 5xx are
    // transient: since 26.09.2026 the midnight run deleted ~30 active users this way.
    if (isBlockedError(res.status, json.description)) return false;
    console.warn(`[TG Bot] getChat ${chatId} failed (${res.status}: ${json.description ?? 'no description'}) — treating as reachable`);
    return true;
  } catch {
    // Network error — assume chat exists (don't delete on transient failures)
    return true;
  }
}

/**
 * Only an explicit "blocked" or "deactivated" answer means the person is gone. Telegram also answers
 * 403 "bot can't initiate conversation with a user" and 400 "chat not found" to people who signed in
 * (Login Widget, a mini app opened from a link) but never pressed Start in the bot: they are active
 * users the bot simply cannot write to first. On 11.11.2026 a newcomer was muted this way by the
 * first notification after their invite was confirmed.
 */
function isBlockedError(status: number, description?: string): boolean {
  if (status !== 403 || !description) return false;
  const d = description.toLowerCase();
  return d.includes('bot was blocked') || d.includes('user is deactivated');
}

/** Why a send failed, for the log only: the status and Telegram's short description (never the text). */
function logSendFailure(chatId: string | number, status: number, description?: string) {
  console.warn(`[TG] send to ${chatId} failed (${status}: ${description ?? 'no description'})`);
}

export interface TgReplyMarkup {
  inline_keyboard: Array<Array<{ text: string; url?: string; web_app?: { url: string }; callback_data?: string }>>;
}

interface TgApiResponse {
  ok: boolean;
  description?: string;
  result?: unknown;
  parameters?: { retry_after?: number };
}

interface TgUpdate {
  message?: {
    message_id?: number;
    chat: { id: number };
    text?: string;
    caption?: string;
    photo?: Array<{ file_id: string }>;
    video?: { file_id: string };
    document?: { file_id: string; file_name?: string };
    voice?: { file_id: string };
    sticker?: { file_id: string };
    from?: {
      id?: number;
      first_name?: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };
  };
  callback_query?: {
    id: string;
    from: { id: number; language_code?: string };
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
}

export { SUPPORT_CHAT_ID };

// ---- Contact from the landing page: t.me/<bot>?start=team[_topic] ----
// A person who opens the bot from the landing's "write to the team" gets a short prompt and topic buttons,
// not the app's welcome, and is not added to the "never opened the app" reminders. Their messages reach the
// support chat tagged with the topic. Forwarding is rate-limited per chat, and the support chat can mute a
// chat with "/mute <chatId>" ("/unmute <chatId>" undoes it). The state lives in memory and resets on restart.
const TEAM_TOPICS = ['community', 'story', 'research'] as const;
type TeamTopic = (typeof TEAM_TOPICS)[number] | 'other';
const TEAM_TOPIC_RU: Record<TeamTopic, string> = { community: 'сообщество', story: 'рассказать о проекте', research: 'исследование или код', other: 'без темы' };
const TEAM_CONTACT_TTL_MS = 24 * 3_600_000;
const FORWARD_LIMIT_HOUR = 5;
const FORWARD_LIMIT_DAY = 20;
const teamContacts = new Map<string, { topic: TeamTopic; at: number }>();
const forwardLog = new Map<string, number[]>();
const limitNoticeAt = new Map<string, number>();
const mutedChats = new Set<string>();

const TEAM_TEXT: Record<'ru' | 'en', {
  intro: string; topics: Record<(typeof TEAM_TOPICS)[number], string>; picked: (t: string) => string; thanks: string; limit: string;
}> = {
  ru: {
    intro: 'Здравствуйте! Это команда Social Organizer. Выберите тему или сразу напишите сообщение, мы ответим здесь.\n\nКоманда отвечает только из этого бота и никогда не просит деньги, коды входа или данные карты.',
    topics: { community: 'Сообщество', story: 'Рассказать о проекте', research: 'Исследование или код' },
    picked: (t) => `Тема: ${t}. Напишите сообщение, мы ответим здесь.`,
    thanks: 'Спасибо! Команда получила сообщение и ответит здесь.',
    limit: 'Мы получили ваши сообщения и ответим, как только сможем.',
  },
  en: {
    intro: 'Hello! This is the Social Organizer team. Pick a topic or just write your message, and we will reply here.\n\nThe team replies only from this bot and never asks for money, sign-in codes or card details.',
    topics: { community: 'Community', story: 'Tell others', research: 'Research or code' },
    picked: (t) => `Topic: ${t}. Write your message and we will reply here.`,
    thanks: 'Thank you! The team has your message and will reply here.',
    limit: 'We have your messages and will reply as soon as we can.',
  },
};
function teamText(lang?: string) {
  return ['ru', 'uk', 'be', 'kk'].includes((lang || '').slice(0, 2)) ? TEAM_TEXT.ru : TEAM_TEXT.en;
}
function isTeamTopic(v: string): v is (typeof TEAM_TOPICS)[number] {
  return (TEAM_TOPICS as readonly string[]).includes(v);
}
/** True when this chat may forward one more message to the support chat (5 an hour, 20 a day). */
function allowForward(chatKey: string): boolean {
  const now = Date.now();
  if (forwardLog.size > 5000) { for (const [k, v] of forwardLog) if (!v.length || now - v[v.length - 1]! > 86_400_000) forwardLog.delete(k); }
  const log = (forwardLog.get(chatKey) ?? []).filter((t) => now - t < 86_400_000);
  const lastHour = log.filter((t) => now - t < 3_600_000).length;
  if (lastHour >= FORWARD_LIMIT_HOUR || log.length >= FORWARD_LIMIT_DAY) { forwardLog.set(chatKey, log); return false; }
  log.push(now); forwardLog.set(chatKey, log); return true;
}

/** Track a /start press — save chatId for follow-up if user never opens the app */
async function trackBotStart(chatId: string, name: string, lang: string, inviteToken?: string, username?: string): Promise<void> {
  const db = getDb();
  // Skip if user already has an account
  const existing = await db.platformAccount.findFirst({
    where: { platform: 'TELEGRAM', platformId: chatId },
    select: { id: true },
  });
  if (existing) return;

  await db.botStart.upsert({
    where: { chatId },
    create: { chatId, name: name || null, username: username || null, language: lang, inviteToken: inviteToken || null },
    update: { name: name || undefined, username: username || undefined, language: lang, inviteToken: inviteToken || undefined },
  });
}

/**
 * Find the inviter's Telegram chatId and name from an invite token.
 * Token can be: InviteLink hex token, userId, or referralSlug.
 */
export async function findInviterTg(token: string): Promise<{ chatId: string; name: string } | null> {
  const db = getDb();
  const select = { name: true, platformAccounts: { where: { platform: 'TELEGRAM' as const }, select: { platformId: true } } };

  // 1. Try InviteLink
  const invite = await db.inviteLink.findUnique({
    where: { token },
    select: { inviter: { select } },
  });
  if (invite?.inviter?.platformAccounts[0]) {
    return { chatId: invite.inviter.platformAccounts[0].platformId, name: invite.inviter.name };
  }

  // 2. Try userId
  let user = await db.user.findUnique({ where: { id: token }, select });
  if (user?.platformAccounts[0]) {
    return { chatId: user.platformAccounts[0].platformId, name: user.name };
  }

  // 3. Try referralSlug
  user = await db.user.findUnique({ where: { referralSlug: token.toLowerCase() }, select });
  if (user?.platformAccounts[0]) {
    return { chatId: user.platformAccounts[0].platformId, name: user.name };
  }

  return null;
}

/** Inviter notification messages when their invitee started bot but never opened the app */
export const INVITER_NOTIFY_MESSAGES = [
  {
    level: 0,
    text: '👋 {inviteeName}{inviteeContact} запустил бот по вашему приглашению, но ещё не открыл приложение. Подскажите — нужно нажать кнопку «Open» внизу чата с ботом.',
  },
  {
    level: 1,
    text: '⏰ Прошли сутки, а {inviteeName}{inviteeContact} так и не открыл приложение. Возможно, нужна ваша помощь — напишите или позвоните, помогите разобраться с входом!',
  },
] as const;

/** Reminder messages for users who pressed /start but never opened the app */
export const BOT_START_REMINDERS = [
  {
    level: 1,
    text: '👋 Вы ещё не открыли приложение. Нажмите кнопку, это займёт минуту.',
    buttonText: 'Открыть приложение',
  },
  {
    level: 2,
    text: '🤝 {inviterName} приглашает подтвердить личное знакомство. Откройте приложение, регистрация займёт минуту.',
    buttonText: 'Открыть приглашение',
  },
  {
    level: 3,
    text: '🔔 Последнее напоминание. Приглашение от {inviterName} ещё действует. Откройте приложение, чтобы подтвердить знакомство.',
    buttonText: 'Открыть',
  },
] as const;

/** Onboarding reminder messages (Russian base text — translated per user language by worker) */
export const ONBOARDING_REMINDERS = [
  {
    level: 1,
    text: '👋 Почти готово. Предложите человеку, которого знаете лично, подтвердить ваше знакомство.',
    buttonText: 'Открыть приложение',
  },
  {
    level: 2,
    text: '🤝 {inviterName} ждёт вас. Завершите настройку профиля, это займёт минуту.',
    buttonText: 'Завершить профиль',
  },
  {
    level: 3,
    text: '🔗 Приглашение от {inviterName} ещё действует. Откройте приложение, чтобы подтвердить, что вы знакомы лично.',
    buttonText: 'Открыть приглашение',
  },
] as const;

/**
 * Low-level wrapper: send a message via Telegram Bot API with 429 retry.
 * By default a "blocked / deactivated" answer removes the user (removeBlockedUser).
 * `keepOnBlocked` turns that off: the send just fails (used by the inactivity notices,
 * which must never delete anyone by themselves).
 */
export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
  replyMarkup?: TgReplyMarkup,
  opts: { keepOnBlocked?: boolean } = {},
): Promise<boolean> {
  return (await sendTelegramMessageOutcome({ telegramId: chatId, text, replyMarkup }, undefined, opts)) === 'sent';
}

/** A guarded send makes one provider attempt. The pending delivery owns retries, including 429s. */
export async function sendTelegramMessageOutcome(
  { telegramId, text, replyMarkup }: { telegramId: string | number; text: string; replyMarkup?: TgReplyMarkup },
  beforeHandoff?: DeliveryGate,
  { keepOnBlocked, durable = !!beforeHandoff }: { keepOnBlocked?: boolean; durable?: boolean } = {},
): Promise<ProviderOutcome> {
  if (!TELEGRAM_BOT_TOKEN) return 'retired';

  const body = JSON.stringify({ chat_id: telegramId, text, parse_mode: 'HTML', reply_markup: replyMarkup });
  const post = async () => {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: durable ? AbortSignal.timeout(15_000) : undefined,
    });
    return { status: res.status, json: (await res.json()) as TgApiResponse };
  };

  if (beforeHandoff && !(await beforeHandoff())) return 'retired';
  let { status, json } = await post();
  if (!json.ok && !durable && status === 429 && json.parameters?.retry_after) {
    const seconds = json.parameters.retry_after;
    console.warn(`[TG Bot] 429 rate limited, waiting ${seconds}s`);
    await new Promise((r) => setTimeout(r, seconds * 1000));
    ({ status, json } = await post());
  }

  if (json.ok) return 'sent';
  if (status === 403 || status === 400) logSendFailure(telegramId, status, json.description);
  if (isBlockedError(status, json.description) && !keepOnBlocked) await removeBlockedUser(telegramId);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'retired';

  console.error(`[TG Bot] sendMessage failed: ${json.description}`);
  return 'retry';
}

/** Forward a message from one chat to another */
async function forwardTelegramMessage(
  fromChatId: string | number,
  toChatId: string | number,
  messageId: number,
): Promise<boolean> {
  if (!TELEGRAM_BOT_TOKEN) return false;

  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/forwardMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: toChatId,
        from_chat_id: fromChatId,
        message_id: messageId,
      }),
    });
    const json = (await res.json()) as TgApiResponse;
    if (!json.ok) {
      console.error(`[TG Bot] forwardMessage failed: ${json.description}`);
    }
    return json.ok;
  } catch (err) {
    console.error('[TG Bot] forwardMessage error:', err);
    return false;
  }
}

/**
 * Sends a photo, a video or a document by file_id or URL. As for text, a 429 is waited out once, and a person who
 * blocked the bot is handed to removeBlockedUser.
 */
async function sendTelegramMediaOutcome(
  kind: 'photo' | 'video' | 'document',
  chatId: string | number,
  media: string,
  caption?: string,
  replyMarkup?: TgReplyMarkup,
): Promise<ProviderOutcome> {
  if (!TELEGRAM_BOT_TOKEN) return 'retired';

  const method = { photo: 'sendPhoto', video: 'sendVideo', document: 'sendDocument' }[kind];
  const body = JSON.stringify({
    chat_id: chatId,
    [kind]: media,
    parse_mode: 'HTML',
    ...(kind === 'video' ? { supports_streaming: true } : {}),
    ...(caption ? { caption } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  const post = async () => {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      // Telegram may first download the file from its address
      signal: AbortSignal.timeout(120_000),
    });
    return { status: res.status, json: (await res.json()) as TgApiResponse };
  };

  let { status, json } = await post();
  if (!json.ok && status === 429 && json.parameters?.retry_after) {
    console.warn(`[TG Bot] 429 rate limited, waiting ${json.parameters.retry_after}s`);
    await new Promise((r) => setTimeout(r, json.parameters!.retry_after! * 1000));
    ({ status, json } = await post());
  }

  if (json.ok) return 'sent';
  if (status === 403 || status === 400) logSendFailure(chatId, status, json.description);
  if (isBlockedError(status, json.description)) await removeBlockedUser(chatId);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'retired';
  console.error(`[TG Bot] ${method} failed: ${json.description}`);
  return 'retry';
}

/** Send a photo via Telegram Bot API */
export async function sendTelegramPhoto(
  chatId: string | number,
  photoUrl: string,
  caption?: string,
  replyMarkup?: TgReplyMarkup,
): Promise<boolean> {
  return (await sendTelegramMediaOutcome('photo', chatId, photoUrl, caption, replyMarkup)) === 'sent';
}

/** Check if URL is a video hosting page (YouTube, Vimeo, etc.) rather than a direct video file */
function isVideoHostingUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return host.includes('youtube.com') || host.includes('youtu.be')
      || host.includes('vimeo.com') || host.includes('dailymotion.com')
      || host.includes('tiktok.com') || host.includes('rutube.ru');
  } catch {
    return false;
  }
}

/** Send a video via Telegram Bot API.
 *  For video hosting URLs (YouTube, Vimeo, etc.) falls back to sendMessage
 *  which renders a rich link preview with embedded player. */
export async function sendTelegramVideo(
  chatId: string | number,
  videoUrl: string,
  caption?: string,
  replyMarkup?: TgReplyMarkup,
): Promise<boolean> {
  return (await sendTelegramPostOutcome(chatId, { text: caption ?? '', mediaType: 'video', media: videoUrl }, replyMarkup)) === 'sent';
}

/** Send a document/file via Telegram Bot API using file_id or URL */
export async function sendTelegramDocument(
  chatId: string | number,
  document: string,
  caption?: string,
  replyMarkup?: TgReplyMarkup,
): Promise<boolean> {
  return (await sendTelegramMediaOutcome('document', chatId, document, caption, replyMarkup)) === 'sent';
}

/** One message of a mailing or a chain: text, or a photo or video with the text as its caption. */
export async function sendTelegramPostOutcome(
  chatId: string | number,
  { text, mediaType, media }: { text: string; mediaType: string; media?: string | null },
  replyMarkup?: TgReplyMarkup,
): Promise<ProviderOutcome> {
  if (mediaType === 'photo' && media) return sendTelegramMediaOutcome('photo', chatId, media, text, replyMarkup);
  if (mediaType === 'video' && media) {
    // sendVideo expects a file: for a page of a video site Telegram draws a rich preview of the link instead
    if (!isVideoHostingUrl(media)) return sendTelegramMediaOutcome('video', chatId, media, text, replyMarkup);
    return sendTelegramMessageOutcome({ telegramId: chatId, text: text ? `${text}\n\n${media}` : media, replyMarkup });
  }
  return sendTelegramMessageOutcome({ telegramId: chatId, text, replyMarkup });
}

/** An answer of the team. Admins may use Telegram's HTML; text that is not valid HTML ("I <3 this") goes as it is. */
export async function sendSupportReply(
  chatId: string | number,
  text: string,
  media?: { kind: 'photo' | 'video' | 'document'; fileId: string },
): Promise<boolean> {
  const send = (body: string) => media
    ? sendTelegramMediaOutcome(media.kind, chatId, media.fileId, body || undefined)
    : sendTelegramMessageOutcome({ telegramId: chatId, text: `📩 ${body}` });
  const outcome = await send(text);
  if (outcome !== 'retired' || tgEscape(text) === text) return outcome === 'sent';
  return (await send(tgEscape(text))) === 'sent';
}

// Bot /start message translations for all 27 supported languages
const SITE = WEB_APP_URL.replace(/\/$/, '') + '/';
/**
 * The landing in the reader's language. The language in the address also gives Telegram a fresh link preview:
 * it keeps the preview of an address for a long time, and the bare address still showed the old English card.
 */
function siteFor(lang: string): string {
  return `${SITE}?lang=${(SUPPORTED_LANGUAGES as readonly string[]).includes(lang) ? lang : 'en'}`;
}
interface BotLocale {
  invite: (name: string, inviterName: string, stats: InviteStats | null, lang: string) => string;
  acceptBtn: string;
  welcome: (name: string, lang: string) => string;
  /** The inviter opened their own invite link: the app's "This is your link" words (invite.ownTitle/ownText). */
  own: (name: string, lang: string) => string;
  openBtn: string;
}

type OwnLinkWords = { invite?: { ownTitle?: string; ownText?: string } };
/** The app's own-link words in a language, English when missing, escaped for Telegram HTML. */
function ownLinkWords(lang: string): { title: string; text: string } {
  const en = (resources.en as OwnLinkWords).invite ?? {};
  const loc = ((resources as Record<string, OwnLinkWords>)[lang] ?? {}).invite ?? {};
  return { title: tgEscape(loc.ownTitle ?? en.ownTitle ?? ''), text: tgEscape(loc.ownText ?? en.ownText ?? '') };
}

/** The account a Telegram user signed in with, or null. */
async function accountOfTelegramUser(telegramId: number | undefined): Promise<string | null> {
  if (telegramId === undefined) return null;
  const account = await getDb().platformAccount.findFirst({
    where: { platform: 'TELEGRAM', platformId: String(telegramId) },
    select: { userId: true },
  });
  return account?.userId ?? null;
}

/** Puts values into a template; a function replacer, so a "$" in a name is never read as a pattern */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

function makeBotLocale(
  welcomeWord: string, // "welcome to" / "добро пожаловать в", lower-case first letter
  text: { invite: string; inviteNoStats: string; welcome: string },
  acceptBtn: string,
  openBtn: string,
  learnMore: string,
): BotLocale {
  const hello = (name: string) =>
    `👋 ${name ? name + ', ' + welcomeWord : welcomeWord.charAt(0).toUpperCase() + welcomeWord.slice(1)} <b>Social Organizer</b>!`;
  const more = (lang: string) => `🌐 <a href="${siteFor(lang)}">${learnMore}</a>`;
  return {
    invite: (name, inviterName, stats, lang) => {
      const line = stats
        ? fill(text.invite, { inv: inviterName, p: groupDigits(stats.people), usd: `${groupDigits(stats.declaredUsd)}\u00a0$` })
        : fill(text.inviteNoStats, { inv: inviterName });
      return `${hello(name)}\n\n${line}\n\n${more(lang)}`;
    },
    acceptBtn: `🤝 ${acceptBtn}`,
    welcome: (name, lang) => `${hello(name)}\n\n${text.welcome}\n\n${more(lang)}`,
    own: (name, lang) => {
      const words = ownLinkWords(lang);
      return `${hello(name)}\n\n<b>${words.title}</b>\n${words.text}\n\n${more(lang)}`;
    },
    openBtn: `📱 ${openBtn}`,
  };
}

/**
 * The inviter behind an invite token (InviteLink token, user id or referralSlug), with or without a Telegram
 * account: the invite message names them either way.
 */
async function findInviter(token: string): Promise<{ id: string; name: string } | null> {
  const db = getDb();
  const select = { id: true, name: true, deletedAt: true } as const;
  const invite = await db.inviteLink.findUnique({ where: { token }, select: { inviter: { select } } });
  const user =
    invite?.inviter
    ?? (await db.user.findUnique({ where: { id: token }, select }))
    ?? (await db.user.findUnique({ where: { referralSlug: token.toLowerCase() }, select }));
  return user && !user.deletedAt ? { id: user.id, name: user.name } : null;
}

export type InviteStats = { people: number; declaredUsd: number };

/**
 * The inviter's own network, counted exactly as their Profile shows it: the network figure (people up to the
 * 6th handshake and their network intentions, networkReach), and nothing finer. The old message summed every
 * account in the database, deleted ones included, with their monthlyBudget, so its numbers matched nothing in the app.
 */
async function inviterNetworkStats(userId: string): Promise<InviteStats | null> {
  const reach = await networkReach(getDb(), userId);
  return reach.people > 0 ? { people: reach.people, declaredUsd: reach.canHelp } : null;
}

/** 10052 → "10 052" (thin space), the grouping the app uses */
export function groupDigits(n: number): string {
  return groupNumber(Math.round(n));
}

const BOT_STRINGS: Record<string, BotLocale> = {
  en: makeBotLocale(
    "welcome to",
    {
      invite: "<b>{inv}</b> invites you to confirm you know each other personally.\nPeople in the network: {p}. Network intentions: {usd}.",
      inviteNoStats: "<b>{inv}</b> invites you to confirm you know each other personally.",
      welcome: "A network of people you know in person. When one of you has a hard time, the others can share the load.",
    },
    "Accept Invitation", "Open App", "Learn more"),
  ru: makeBotLocale(
    "добро пожаловать в",
    {
      invite: "<b>{inv}</b> приглашает подтвердить личное знакомство.\nЛюдей в сети: {p}. Намерения сети: {usd}.",
      inviteNoStats: "<b>{inv}</b> приглашает подтвердить личное знакомство.",
      welcome: "Сеть из людей, которых вы знаете лично. Когда кому-то из вас трудно, остальные могут разделить ношу.",
    },
    "Принять приглашение", "Открыть приложение", "Узнать больше"),
  uk: makeBotLocale(
    "ласкаво просимо до",
    {
      invite: "<b>{inv}</b> запрошує підтвердити особисте знайомство.\nЛюдей у мережі: {p}. Наміри мережі: {usd}.",
      inviteNoStats: "<b>{inv}</b> запрошує підтвердити особисте знайомство.",
      welcome: "Мережа людей, яких ви знаєте особисто. Коли комусь із вас важко, решта можуть розділити ношу.",
    },
    "Прийняти запрошення", "Відкрити застосунок", "Дізнатися більше"),
  be: makeBotLocale(
    "вітаем у",
    {
      invite: "<b>{inv}</b> запрашае пацвердзіць асабістае знаёмства.\nЛюдзей у сетцы: {p}. Намеры сеткі: {usd}.",
      inviteNoStats: "<b>{inv}</b> запрашае пацвердзіць асабістае знаёмства.",
      welcome: "Сетка людзей, якіх вы ведаеце асабіста. Калі камусьці з вас цяжка, астатнія могуць падзяліць цяжар.",
    },
    "Прыняць запрашэнне", "Адкрыць дадатак", "Даведацца больш"),
  es: makeBotLocale(
    "bienvenido a",
    {
      invite: "<b>{inv}</b> le pide que confirme que se conocen en persona.\nPersonas en la red: {p}. Intenciones de la red: {usd}.",
      inviteNoStats: "<b>{inv}</b> le pide que confirme que se conocen en persona.",
      welcome: "Una red de personas que conoce en persona. Cuando a uno de ustedes le va mal, los demás pueden repartirse la carga.",
    },
    "Aceptar invitación", "Abrir app", "Saber más"),
  fr: makeBotLocale(
    "bienvenue sur",
    {
      invite: "<b>{inv}</b> vous invite à confirmer que vous vous connaissez personnellement.\nPersonnes dans le réseau: {p}. Intentions du réseau: {usd}.",
      inviteNoStats: "<b>{inv}</b> vous invite à confirmer que vous vous connaissez personnellement.",
      welcome: "Un réseau de personnes que vous connaissez en personne. Quand l’un de vous traverse une période difficile, les autres peuvent l’aider à porter le poids.",
    },
    "Accepter l'invitation", "Ouvrir l'appli", "En savoir plus"),
  de: makeBotLocale(
    "willkommen bei",
    {
      invite: "<b>{inv}</b> bittet Sie zu bestätigen, dass Sie sich persönlich kennen.\nMenschen im Netzwerk: {p}. Absichten des Netzwerks: {usd}.",
      inviteNoStats: "<b>{inv}</b> bittet Sie zu bestätigen, dass Sie sich persönlich kennen.",
      welcome: "Ein Netzwerk aus Menschen, die Sie persönlich kennen. Wenn es einem von Ihnen schlecht geht, können die anderen die Last mittragen.",
    },
    "Einladung annehmen", "App öffnen", "Mehr erfahren"),
  pt: makeBotLocale(
    "bem-vindo ao",
    {
      invite: "<b>{inv}</b> convida você a confirmar que vocês se conhecem pessoalmente.\nPessoas na rede: {p}. Intenções da rede: {usd}.",
      inviteNoStats: "<b>{inv}</b> convida você a confirmar que vocês se conhecem pessoalmente.",
      welcome: "Uma rede de pessoas que você conhece pessoalmente. Quando alguém do grupo passa por um aperto, os outros podem dividir o peso.",
    },
    "Aceitar convite", "Abrir app", "Saiba mais"),
  it: makeBotLocale(
    "benvenuto in",
    {
      invite: "<b>{inv}</b> ti invita a confermare che vi conoscete di persona.\nPersone nella rete: {p}. Intenzioni della rete: {usd}.",
      inviteNoStats: "<b>{inv}</b> ti invita a confermare che vi conoscete di persona.",
      welcome: "Una rete di persone che conosci di persona. Quando uno di voi è in difficoltà, gli altri possono dividersi il peso.",
    },
    "Accetta invito", "Apri app", "Scopri di più"),
  pl: makeBotLocale(
    "witaj w",
    {
      invite: "<b>{inv}</b> zaprasza do potwierdzenia osobistej znajomości.\nOsób w sieci: {p}. Zamiary sieci: {usd}.",
      inviteNoStats: "<b>{inv}</b> zaprasza do potwierdzenia osobistej znajomości.",
      welcome: "Sieć ludzi, których znasz osobiście. Gdy komuś z was jest ciężko, pozostali mogą pomóc udźwignąć ten ciężar.",
    },
    "Przyjmij zaproszenie", "Otwórz aplikację", "Dowiedz się więcej"),
  nl: makeBotLocale(
    "welkom bij",
    {
      invite: "<b>{inv}</b> nodigt je uit om te bevestigen dat jullie elkaar persoonlijk kennen.\nMensen in het netwerk: {p}. Intenties van het netwerk: {usd}.",
      inviteNoStats: "<b>{inv}</b> nodigt je uit om te bevestigen dat jullie elkaar persoonlijk kennen.",
      welcome: "Een netwerk van mensen die je persoonlijk kent. Heeft iemand van jullie het moeilijk, dan kunnen de anderen de last delen.",
    },
    "Uitnodiging accepteren", "App openen", "Meer info"),
  cs: makeBotLocale(
    "vítej v",
    {
      invite: "<b>{inv}</b> vás žádá o potvrzení, že se znáte osobně.\nLidí v síti: {p}. Záměry sítě: {usd}.",
      inviteNoStats: "<b>{inv}</b> vás žádá o potvrzení, že se znáte osobně.",
      welcome: "Síť lidí, které znáte osobně. Když je někomu z vás těžko, ostatní mu mohou pomoct unést břemeno.",
    },
    "Přijmout pozvánku", "Otevřít aplikaci", "Zjistit více"),
  ro: makeBotLocale(
    "bun venit la",
    {
      invite: "<b>{inv}</b> te invită să confirmi că vă cunoașteți personal.\nOameni în rețea: {p}. Intențiile rețelei: {usd}.",
      inviteNoStats: "<b>{inv}</b> te invită să confirmi că vă cunoașteți personal.",
      welcome: "O rețea de oameni pe care îi cunoști personal. Când unuia dintre voi îi e greu, ceilalți pot duce greul împreună.",
    },
    "Acceptă invitația", "Deschide aplicația", "Află mai multe"),
  tr: makeBotLocale(
    "hoş geldin,",
    {
      invite: "<b>{inv}</b> sizden birbirinizi şahsen tanıdığınızı onaylamanızı istiyor.\nAğdaki kişi sayısı: {p}. Ağın niyetleri: {usd}.",
      inviteNoStats: "<b>{inv}</b> sizden birbirinizi şahsen tanıdığınızı onaylamanızı istiyor.",
      welcome: "Yüz yüze tanıdığınız insanlardan oluşan bir ağ. Biriniz zor durumda kaldığında diğerleri yükü paylaşabilir.",
    },
    "Daveti kabul et", "Uygulamayı aç", "Daha fazla bilgi"),
  ar: makeBotLocale(
    "مرحباً بك في",
    {
      invite: "يدعوك <b>{inv}</b> إلى تأكيد أنكما تعرفان بعضكما شخصيًا.\nالأشخاص في الشبكة: {p}. نوايا الشبكة: {usd}.",
      inviteNoStats: "يدعوك <b>{inv}</b> إلى تأكيد أنكما تعرفان بعضكما شخصيًا.",
      welcome: "شبكة من أشخاص تعرفهم شخصيًا. عندما يمر أحدكم بوقت صعب، يتقاسم الباقون العبء.",
    },
    "قبول الدعوة", "فتح التطبيق", "اعرف المزيد"),
  he: makeBotLocale(
    "ברוך הבא ל",
    {
      invite: "בקשה מ-<b>{inv}</b> לאשר שאתם מכירים אישית.\nאנשים ברשת: {p}. הכוונות של הרשת: {usd}.",
      inviteNoStats: "בקשה מ-<b>{inv}</b> לאשר שאתם מכירים אישית.",
      welcome: "רשת של אנשים שאתם מכירים אישית. כשלאחד מכם קשה, האחרים יכולים לחלוק איתו בנטל.",
    },
    "קבל הזמנה", "פתח אפליקציה", "למידע נוסף"),
  hi: makeBotLocale(
    "में आपका स्वागत है,",
    {
      invite: "<b>{inv}</b> ने आपसे पुष्टि करने को कहा है कि आप दोनों एक-दूसरे को निजी तौर पर जानते हैं।\nनेटवर्क में लोग: {p}. नेटवर्क के इरादे: {usd}.",
      inviteNoStats: "<b>{inv}</b> ने आपसे पुष्टि करने को कहा है कि आप दोनों एक-दूसरे को निजी तौर पर जानते हैं।",
      welcome: "उन लोगों का नेटवर्क जिन्हें आप व्यक्तिगत रूप से जानते हैं। जब आप में से किसी पर मुश्किल आती है, बाकी लोग बोझ बाँट सकते हैं।",
    },
    "निमंत्रण स्वीकार करें", "ऐप खोलें", "और जानें"),
  zh: makeBotLocale(
    "欢迎来到",
    {
      invite: "<b>{inv}</b> 邀请你确认你们在现实中认识。\n网络中的人数: {p}. 网络的意向: {usd}.",
      inviteNoStats: "<b>{inv}</b> 邀请你确认你们在现实中认识。",
      welcome: "由你亲自认识的人组成的网络。你们当中有人遇到困难时，其他人可以一起分担。",
    },
    "接受邀请", "打开应用", "了解更多"),
  ja: makeBotLocale(
    "へようこそ、",
    {
      invite: "<b>{inv}</b>さんが、直接の知り合いであることの確認をお願いしています。\nネットワークの人数: {p}. ネットワークの意向: {usd}.",
      inviteNoStats: "<b>{inv}</b>さんが、直接の知り合いであることの確認をお願いしています。",
      welcome: "直接知っている人たちのネットワークです。誰かが困っているとき、ほかの人たちは負担を分け合えます。",
    },
    "招待を受ける", "アプリを開く", "詳細を見る"),
  ko: makeBotLocale(
    "에 오신 것을 환영합니다,",
    {
      invite: "<b>{inv}</b> 님이 직접 아는 사이인지 확인해 달라고 요청했어요.\n네트워크 인원: {p}. 네트워크의 의향: {usd}.",
      inviteNoStats: "<b>{inv}</b> 님이 직접 아는 사이인지 확인해 달라고 요청했어요.",
      welcome: "직접 아는 사람들로 이루어진 네트워크예요. 누군가 어려울 때 다른 사람들이 짐을 나눠 질 수 있어요.",
    },
    "초대 수락", "앱 열기", "자세히 알아보기"),
  th: makeBotLocale(
    "ยินดีต้อนรับสู่",
    {
      invite: "<b>{inv}</b> ชวนคุณยืนยันว่ารู้จักกันเป็นการส่วนตัว\nจำนวนคนในเครือข่าย: {p}. ความตั้งใจของเครือข่าย: {usd}.",
      inviteNoStats: "<b>{inv}</b> ชวนคุณยืนยันว่ารู้จักกันเป็นการส่วนตัว",
      welcome: "เครือข่ายของคนที่คุณรู้จักตัวต่อตัว เมื่อใครสักคนในกลุ่มลำบาก คนอื่นก็ช่วยกันแบกได้",
    },
    "รับคำเชิญ", "เปิดแอป", "เรียนรู้เพิ่มเติม"),
  vi: makeBotLocale(
    "chào mừng đến với",
    {
      invite: "<b>{inv}</b> mời bạn xác nhận hai người quen nhau ngoài đời.\nSố người trong mạng lưới: {p}. Dự định của mạng lưới: {usd}.",
      inviteNoStats: "<b>{inv}</b> mời bạn xác nhận hai người quen nhau ngoài đời.",
      welcome: "Một mạng lưới những người bạn quen trực tiếp. Khi một người trong các bạn gặp khó khăn, những người còn lại có thể san sẻ gánh nặng.",
    },
    "Chấp nhận lời mời", "Mở ứng dụng", "Tìm hiểu thêm"),
  id: makeBotLocale(
    "selamat datang di",
    {
      invite: "<b>{inv}</b> meminta Anda mengonfirmasi bahwa Anda saling mengenal secara langsung.\nOrang dalam jaringan: {p}. Niat jaringan: {usd}.",
      inviteNoStats: "<b>{inv}</b> meminta Anda mengonfirmasi bahwa Anda saling mengenal secara langsung.",
      welcome: "Jaringan orang yang Anda kenal secara pribadi. Kalau salah satu dari Anda sedang kesulitan, yang lain bisa ikut menanggung bebannya.",
    },
    "Terima undangan", "Buka aplikasi", "Pelajari lebih lanjut"),
  sv: makeBotLocale(
    "välkommen till",
    {
      invite: "<b>{inv}</b> bjuder in dig att bekräfta att ni känner varandra personligen.\nPersoner i nätverket: {p}. Nätverkets avsikter: {usd}.",
      inviteNoStats: "<b>{inv}</b> bjuder in dig att bekräfta att ni känner varandra personligen.",
      welcome: "Ett nätverk av människor du känner personligen. När någon av er har det svårt kan de andra dela bördan.",
    },
    "Acceptera inbjudan", "Öppna appen", "Läs mer"),
  da: makeBotLocale(
    "velkommen til",
    {
      invite: "<b>{inv}</b> inviterer dig til at bekræfte, at I kender hinanden personligt.\nMennesker i netværket: {p}. Netværkets hensigter: {usd}.",
      inviteNoStats: "<b>{inv}</b> inviterer dig til at bekræfte, at I kender hinanden personligt.",
      welcome: "Et netværk af mennesker, du kender personligt. Når en af jer har det svært, kan de andre dele byrden.",
    },
    "Accepter invitation", "Åbn appen", "Læs mere"),
  fi: makeBotLocale(
    "tervetuloa palveluun",
    {
      invite: "<b>{inv}</b> kutsuu sinut vahvistamaan, että tunnette toisenne henkilökohtaisesti.\nIhmisiä verkostossa: {p}. Verkoston aikomukset: {usd}.",
      inviteNoStats: "<b>{inv}</b> kutsuu sinut vahvistamaan, että tunnette toisenne henkilökohtaisesti.",
      welcome: "Verkosto ihmisistä, jotka tunnet henkilökohtaisesti. Kun yhdellä teistä on vaikeaa, muut voivat jakaa taakan.",
    },
    "Hyväksy kutsu", "Avaa sovellus", "Lue lisää"),
  no: makeBotLocale(
    "velkommen til",
    {
      invite: "<b>{inv}</b> inviterer deg til å bekrefte at dere kjenner hverandre personlig.\nPersoner i nettverket: {p}. Nettverkets intensjoner: {usd}.",
      inviteNoStats: "<b>{inv}</b> inviterer deg til å bekrefte at dere kjenner hverandre personlig.",
      welcome: "Et nettverk av folk du kjenner personlig. Når en av dere har det vanskelig, kan de andre dele byrden.",
    },
    "Aksepter invitasjon", "Åpne appen", "Les mer"),
  sr: makeBotLocale(
    "добродошли у",
    {
      invite: "<b>{inv}</b> вас позива да потврдите лично познанство.\nЉуди у мрежи: {p}. Намере мреже: {usd}.",
      inviteNoStats: "<b>{inv}</b> вас позива да потврдите лично познанство.",
      welcome: "Мрежа људи које лично познајете. Када је неком од вас тешко, остали могу да поделе терет.",
    },
    "Прихвати позив", "Отвори апликацију", "Сазнајте више"),
};

/** "More..." button text for all supported languages */
export const MORE_BUTTON: Record<string, string> = {
  en: 'More...', ru: 'Ещё...', uk: 'Ще...', be: 'Яшчэ...',
  es: 'Más...', fr: 'Suite...', de: 'Mehr...', pt: 'Mais...',
  it: 'Altro...', pl: 'Więcej...', nl: 'Meer...', cs: 'Více...',
  ro: 'Mai mult...', tr: 'Devamı...', ar: 'المزيد...', he: 'עוד...',
  hi: 'और...', zh: '更多...', ja: '続き...', ko: '더보기...',
  th: 'เพิ่มเติม...', vi: 'Thêm...', id: 'Lainnya...', sv: 'Mer...',
  da: 'Mere...', fi: 'Lisää...', no: 'Mer...', sr: 'Још...',
};

/** Remove inline buttons from a message the user already answered */
async function clearInlineKeyboard(chatId: number, messageId: number): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageReplyMarkup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }),
  }).catch(() => {});
}

/**
 * "Accept" / "Decline" under a connection request in the bot.
 * The pressing Telegram account must belong to the addressee; the answer goes through
 * the same service as the app, so a repeat or a second device changes nothing twice.
 */
async function handleConnectionRequestButton(cbq: NonNullable<TgUpdate['callback_query']>): Promise<void> {
  const db = getDb();
  const [kind, pendingId] = cbq.data!.split(':');
  const action = kind === 'pc_a' ? 'accept' : 'reject';
  const acc = await db.platformAccount.findFirst({
    where: { platform: 'TELEGRAM', platformId: String(cbq.from.id) },
    select: { userId: true, user: { select: { language: true, deletedAt: true } } },
  });
  const lang = acc?.user?.language || pushLanguage(cbq.from.language_code);
  const { tg } = await import('./notification.service.js');
  if (!acc || acc.user?.deletedAt || !pendingId) {
    await answerCallbackQuery(cbq.id, tg(lang, 'pendingErrNotYours'));
    return;
  }
  const { respondToConnectionRequest, REQUEST_ERRORS } = await import('./connection-request.service.js');
  try {
    const res = await respondToConnectionRequest(db, pendingId, acc.userId, action);
    const done = res.outcome === 'accepted' || res.outcome === 'alreadyAccepted' ? 'pendingDoneAccepted' : 'pendingDoneRejected';
    await answerCallbackQuery(cbq.id, tg(lang, done));
    if (cbq.message) await clearInlineKeyboard(cbq.message.chat.id, cbq.message.message_id);
  } catch (err) {
    const code = (err as { message?: string }).message;
    // A request past 24 hours is deleted (pending-expire worker), so a missing one has expired too
    const key = code === REQUEST_ERRORS.limitSelf ? 'pendingErrLimitSelf'
      : code === REQUEST_ERRORS.limitOther ? 'pendingErrLimitOther'
      : code === REQUEST_ERRORS.requesterGone ? 'pendingErrGone'
      : code === REQUEST_ERRORS.resolved ? 'pendingErrResolved'
      : code === REQUEST_ERRORS.expired || code === REQUEST_ERRORS.notFound ? 'pendingErrExpired'
      : 'pendingErrNotYours';
    await answerCallbackQuery(cbq.id, tg(lang, key));
    if (cbq.message && (key === 'pendingErrResolved' || key === 'pendingErrGone' || key === 'pendingErrExpired')) {
      await clearInlineKeyboard(cbq.message.chat.id, cbq.message.message_id);
    }
  }
}

/** Answer a Telegram callback query (dismiss loading spinner on inline button) */
async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  }).catch(() => {});
}

/** Send the next auto-chain message to a user on demand (triggered by "More..." button) */
export async function sendNextChainMessage(chatId: number): Promise<boolean> {
  const db = getDb();

  const acc = await db.platformAccount.findFirst({
    where: { platform: 'TELEGRAM', platformId: String(chatId) },
    select: { userId: true, user: { select: { language: true, createdAt: true } } },
  });
  if (!acc) return false;

  const userLang = acc.user?.language || 'en';

  // Already delivered messages
  const delivered = await db.autoChainDelivery.findMany({
    where: { userId: acc.userId },
    select: { messageId: true },
  });
  const deliveredIds = new Set(delivered.map((d) => d.messageId));

  // All active chain messages in order
  const messages = await db.autoChainMessage.findMany({
    where: { isActive: true },
    orderBy: [{ dayOffset: 'asc' }, { sortOrder: 'asc' }],
  });

  // Variant filter: check if user has connections
  const connectionCount = await db.connection.count({
    where: { OR: [{ userAId: acc.userId }, { userBId: acc.userId }] },
  });
  const hasConnections = connectionCount > 0;

  const nextMsg = messages.find((msg) => {
    if (deliveredIds.has(msg.id)) return false;
    if (isRetiredChainMessage(msg)) return false;
    if (msg.variant === 'invited' && !hasConnections) return false;
    if (msg.variant === 'organic' && hasConnections) return false;
    return true;
  });

  if (!nextMsg) return false;

  // Translate
  const translatedText = await translateWithCache(nextMsg.text, userLang).catch(() => nextMsg.text);

  // Build inline keyboard
  const buttons: TgReplyMarkup['inline_keyboard'] = [];
  if (nextMsg.buttonUrl && nextMsg.buttonText) {
    const rawBtn = nextMsg.buttonText;
    const rawUrl = nextMsg.buttonUrl;
    const btnText = await translateWithCache(rawBtn, userLang).catch(() => rawBtn);
    buttons.push([{ text: btnText, url: rawUrl }]);
  }
  const moreText = MORE_BUTTON[userLang] || MORE_BUTTON.en!;
  buttons.push([{ text: `📖 ${moreText}`, callback_data: 'next_chain' }]);
  const markup: TgReplyMarkup = { inline_keyboard: buttons };

  // Send
  const mediaSource = nextMsg.mediaFileId || nextMsg.mediaUrl;
  let ok = false;
  try {
    if (nextMsg.mediaType === 'photo' && mediaSource) {
      ok = await sendTelegramPhoto(String(chatId), mediaSource, translatedText, markup);
    } else if (nextMsg.mediaType === 'video' && mediaSource) {
      ok = await sendTelegramVideo(String(chatId), mediaSource, translatedText, markup);
    } else {
      ok = await sendTelegramMessage(String(chatId), translatedText, markup);
    }
  } catch {
    ok = false;
  }

  // Record delivery
  try {
    await db.autoChainDelivery.create({
      data: { messageId: nextMsg.id, userId: acc.userId, success: ok },
    });
  } catch { /* unique constraint */ }

  if (ok) {
    await db.autoChainMessage.update({
      where: { id: nextMsg.id },
      data: { sentCount: { increment: 1 } },
    });
  }

  return ok;
}

/** Handle incoming Telegram bot update (webhook) */
export async function handleTelegramUpdate(update: TgUpdate): Promise<void> {
  // Bot interaction of a linked account counts as activity (inactivity cleanup)
  touchTelegramUser(getDb(), update.callback_query?.from.id ?? update.message?.from?.id);

  // Handle callback query (inline button press)
  const cbq = update.callback_query;
  if (cbq?.data && /^pc_[ar]:/.test(cbq.data)) {
    await handleConnectionRequestButton(cbq);
    return;
  }
  if (cbq?.data?.startsWith('team:')) {
    const topic = cbq.data.slice('team:'.length);
    await answerCallbackQuery(cbq.id);
    if (isTeamTopic(topic)) {
      const chat = String(cbq.message?.chat.id ?? cbq.from.id);
      const t = teamText(cbq.from.language_code);
      teamContacts.set(chat, { topic, at: Date.now() });
      await sendTelegramMessage(chat, t.picked(t.topics[topic]));
    }
    return;
  }
  if (cbq?.data === 'next_chain') {
    const sent = await sendNextChainMessage(cbq.from.id);
    if (sent) {
      await answerCallbackQuery(cbq.id);
    } else {
      const lang = pushLanguage(cbq.from.language_code);
      const noMore: Record<string, string> = {
        en: 'No more messages for now', ru: 'Пока больше нет сообщений',
        uk: 'Поки більше немає повідомлень', es: 'No hay más mensajes por ahora',
        fr: 'Pas de nouveaux messages', de: 'Keine weiteren Nachrichten',
      };
      await answerCallbackQuery(cbq.id, noMore[lang] || noMore.en);
    }
    return;
  }

  const msg = update.message;
  if (!msg) return;

  const chatId = msg.chat.id;
  const text = (msg.text || msg.caption || '').trim();
  const hasMedia = !!(msg.photo || msg.video || msg.document || msg.voice || msg.sticker);

  // If no text and no media — ignore
  if (!text && !hasMedia) return;

  // The support chat itself: only the mute commands; it is never forwarded to itself
  if (chatId === SUPPORT_CHAT_ID) {
    const m = text.match(/^\/(mute|unmute)(?:@\w+)?\s+(-?\d+)/);
    if (m) {
      if (m[1] === 'mute') mutedChats.add(m[2]!); else mutedChats.delete(m[2]!);
      await sendTelegramMessage(SUPPORT_CHAT_ID, m[1] === 'mute' ? `🔇 Чат ${m[2]} заглушён до перезапуска` : `🔊 Чат ${m[2]} снова пересылается`);
    }
    return;
  }

  // Handle /start with invite deep link: /start invite_TOKEN
  if (text.startsWith('/start')) {
    const parts = text.split(/\s+/);
    const param = parts[1]; // e.g. "invite_abc123..."
    const lang = pushLanguage(msg.from?.language_code);
    // Kept as Telegram sent it: later messages to people without an account are machine-translated, also into
    // languages the app does not have
    const ownLang = msg.from?.language_code?.split('-')[0] || 'en';
    const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || '';
    const loc = BOT_STRINGS[lang] ?? BOT_STRINGS.en!;

    if (param?.startsWith('invite_')) {
      const inviteToken = param.slice('invite_'.length);
      const webAppUrl = `${WEB_APP_URL}/invite/${inviteToken}`;

      console.log(`[TG Bot] /start invite from chat ${chatId}, token: ${inviteToken.slice(0, 8)}...`);

      // The inviter and their network, in the same numbers their Profile shows
      const inviter = await findInviter(inviteToken).catch(() => null);

      // The inviter opened their own link (to see what people get): say whose link it is, never invite them to it
      if (inviter && (await accountOfTelegramUser(msg.from?.id).catch(() => null)) === inviter.id) {
        await sendTelegramMessage(chatId, loc.own(tgEscape(name), lang), {
          inline_keyboard: [[{ text: loc.openBtn, web_app: { url: webAppUrl } }]],
        });
        return;
      }

      const stats = inviter ? await inviterNetworkStats(inviter.id).catch(() => null) : null;
      const inviterName = inviter?.name || 'Someone';

      await sendTelegramMessage(chatId, loc.invite(tgEscape(name), tgEscape(inviterName), stats, lang), {
        inline_keyboard: [[{ text: loc.acceptBtn, web_app: { url: webAppUrl } }]],
      });

      // Track /start for reminder if user never opens the app
      trackBotStart(String(chatId), name, ownLang, inviteToken, msg.from?.username).catch(() => {});
      return;
    }

    if (param?.startsWith('sos_')) {
      const collectionId = param.slice('sos_'.length);
      // The page shows the Need; a request to the author goes only when the visitor presses its button
      const webAppUrl = `${WEB_APP_URL}/collection/${collectionId}?sos=true`;

      console.log(`[TG Bot] /start sos from chat ${chatId}, collectionId: ${collectionId}`);

      const db = getDb();
      const collection = await db.collection.findUnique({
        where: { id: collectionId },
        select: { creatorId: true, amount: true, creator: { select: { name: true } } },
      }).catch(() => null);

      const creatorName = tgEscape(collection?.creator?.name || 'Someone');
      const amountStr = collection?.amount ? ` ($${groupNumber(collection.amount)})` : '';

      const SOS_BTN: Record<string, string> = {
        en: '🤝 Open the Need',
        ru: '🤝 Открыть потребность',
        uk: '🤝 Відкрити потребу',
        be: '🤝 Адкрыць патрэбу',
        de: '🤝 Bedarf öffnen',
        fr: '🤝 Ouvrir le besoin',
        es: '🤝 Abrir la necesidad',
        it: '🤝 Apri il bisogno',
        pt: '🤝 Abrir a necessidade',
        pl: '🤝 Otwórz potrzebę',
        nl: '🤝 Open de behoefte',
        cs: '🤝 Otevřít potřebu',
        ro: '🤝 Deschide nevoia',
        tr: '🤝 İhtiyacı aç',
        ar: '🤝 فتح الاحتياج',
        he: '🤝 פתיחת הצורך',
        hi: '🤝 ज़रूरत खोलें',
        zh: '🤝 打开需求',
        ja: '🤝 ニーズを見る',
        ko: '🤝 필요 열기',
        th: '🤝 เปิดความต้องการ',
        vi: '🤝 Mở nhu cầu',
        id: '🤝 Buka kebutuhan',
        sv: '🤝 Öppna behovet',
        da: '🤝 Åbn behovet',
        fi: '🤝 Avaa tarve',
        no: '🤝 Åpne behovet',
        sr: '🤝 Отворите потребу',
      };
      const btnText = SOS_BTN[lang] ?? SOS_BTN.en!;

      const greeting = name ? `${tgEscape(name)}, ` : '';
      const SOS_MSG: Record<string, (g: string, c: string, a: string) => string> = {
        en: (g, c, a) => `🆘 ${g}<b>${c}</b> reports a Need to the network${a}.\n\nTap the button to see it. If you know each other in person, you can send a request there, and <b>${c}</b> confirms the acquaintance.`,
        ru: (g, c, a) => `🆘 ${g}<b>${c}</b> сообщает сети о потребности${a}.\n\nНажмите кнопку, чтобы её открыть. Если вы знакомы лично, там можно отправить заявку, и <b>${c}</b> подтвердит знакомство.`,
      };
      const msgFn = SOS_MSG[lang] ?? SOS_MSG.en!;
      const msgText = msgFn(greeting, creatorName, amountStr);

      await sendTelegramMessage(chatId, msgText, {
        inline_keyboard: [[{ text: btnText, web_app: { url: webAppUrl } }]],
      });
      return;
    }

    // /start team[_topic] — "write to the team" from the landing: a prompt, no app welcome, no reminders
    if (param === 'team' || param?.startsWith('team_')) {
      const t = teamText(lang);
      const topic = param.slice('team_'.length);
      if (isTeamTopic(topic)) {
        teamContacts.set(String(chatId), { topic, at: Date.now() });
        await sendTelegramMessage(chatId, t.picked(t.topics[topic]));
      } else {
        teamContacts.set(String(chatId), { topic: 'other', at: Date.now() });
        await sendTelegramMessage(chatId, t.intro, {
          inline_keyboard: TEAM_TOPICS.map((k) => [{ text: t.topics[k], callback_data: `team:${k}` }]),
        });
      }
      return;
    }

    // Plain /start — open the app + link to landing
    await sendTelegramMessage(chatId, loc.welcome(tgEscape(name), lang), {
      inline_keyboard: [[{ text: loc.openBtn, web_app: { url: WEB_APP_URL } }]],
    });

    // Track /start for reminder if user never opens the app
    trackBotStart(String(chatId), name, ownLang, undefined, msg.from?.username).catch(() => {});
    return;
  }

  // Forward any non-command message to the support chat
  const from = msg.from;
  const userName = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'Unknown';
  const userTag = from?.username ? ` (@${from.username})` : '';
  const tgUserId = from?.id ? ` [${from.id}]` : '';
  const platformId = String(chatId);
  const contact = teamContacts.get(platformId);
  const fromLanding = !!contact && Date.now() - contact.at < TEAM_CONTACT_TTL_MS;

  // Muted chats are dropped; a chat over the limit gets one notice an hour and nothing is forwarded
  if (mutedChats.has(platformId)) return;
  if (!allowForward(platformId)) {
    const last = limitNoticeAt.get(platformId) ?? 0;
    if (Date.now() - last > 3_600_000) {
      limitNoticeAt.set(platformId, Date.now());
      await sendTelegramMessage(chatId, teamText(from?.language_code).limit);
    }
    return;
  }

  // Saved to the in-app support inbox before anything is sent: a Telegram error must not lose the message
  const db = getDb();
  const appAccount = await db.platformAccount.findFirst({
    where: { platform: 'TELEGRAM', platformId },
    select: { userId: true },
  }).catch(() => null);

  // Extract media info for storage
  const mediaFileId = msg.photo
    ? msg.photo[msg.photo.length - 1]?.file_id ?? null
    : msg.video?.file_id ?? msg.document?.file_id ?? msg.voice?.file_id ?? null;
  const mediaType = msg.photo ? 'photo'
    : msg.video ? 'video'
    : msg.document ? 'document'
    : msg.voice ? 'voice'
    : null;
  const mediaName = msg.document?.file_name ?? null;

  if (text || mediaFileId) {
    await db.supportMessage.create({
      data: {
        userId: appAccount?.userId ?? null,
        platformId,
        userName,
        fromAdmin: false,
        message: text || '',
        mediaFileId,
        mediaType,
        mediaName,
      },
    }).catch((err) => console.error('[Support] Failed to save TG message:', err));
  }

  // The copy for the support chat: who wrote, then the original message (keeps photos, videos, documents)
  const landingTag = fromLanding ? ` · с лендинга · ${TEAM_TOPIC_RU[contact!.topic]}` : '';
  await sendTelegramMessage(
    SUPPORT_CHAT_ID,
    `💬 <b>Сообщение от пользователя</b>${landingTag}\n\n👤 ${tgEscape(userName)}${userTag}${tgUserId}${!hasMedia && text ? `\n\n${tgEscape(text)}` : ''}\n\n<i>Заглушить: /mute ${platformId}</i>`,
  ).catch((err) => console.error('[Support] Failed to copy a message to the support chat:', err));
  if (hasMedia && msg.message_id) {
    await forwardTelegramMessage(chatId, SUPPORT_CHAT_ID, msg.message_id);
  }

  // Reply to user: a landing contact gets a short thanks in their language, without the app button
  if (fromLanding) {
    await sendTelegramMessage(chatId, teamText(from?.language_code).thanks);
    return;
  }
  await sendTelegramMessage(
    chatId,
    `Thank you for your message! Our team has received it. 🙏`,
    {
      inline_keyboard: [[{ text: '📱 Open App', web_app: { url: WEB_APP_URL } }]],
    },
  );
}

/**
 * Send an array of TG messages via direct send or BullMQ.
 * `kind`: 'wave' for messages about a Need (sent first), 'bulk' for mailings to everyone.
 */
export async function sendTgMessages(
  messages: Array<{ telegramId: string; text: string; replyMarkup?: TgReplyMarkup; keepOnBlocked?: boolean }>,
  kind: 'wave' | 'bulk' = 'wave',
): Promise<void> {
  if (messages.length === 0) return;
  const DIRECT_SEND_THRESHOLD = 25;

  if (messages.length <= DIRECT_SEND_THRESHOLD) {
    let sent = 0;
    let failed = 0;
    for (const msg of messages) {
      try {
        const ok = await sendTelegramMessage(msg.telegramId, msg.text, msg.replyMarkup, { keepOnBlocked: msg.keepOnBlocked });
        if (ok) sent++; else failed++;
      } catch { failed++; }
    }
    console.log(`[TG] Direct send: sent=${sent}, failed=${failed}`);
    return;
  }

  try {
    const { enqueueTgBroadcast } = await import('../workers/index.js');
    await enqueueTgBroadcast(messages, kind);
    console.log(`[TG] Enqueued ${messages.length} messages via BullMQ`);
  } catch (err) {
    console.error('[TG] BullMQ failed, fallback to direct:', err);
    let sent = 0;
    for (const msg of messages) {
      try {
        const ok = await sendTelegramMessage(msg.telegramId, msg.text, msg.replyMarkup, { keepOnBlocked: msg.keepOnBlocked });
        if (ok) sent++;
        if (sent % 25 === 0) await new Promise((r) => setTimeout(r, 1100));
      } catch { /* continue */ }
    }
    console.log(`[TG] Fallback: ${sent}/${messages.length}`);
  }
}

/** Upload a media file to Telegram via support chat, returns file_id for reuse */
export async function uploadMediaToTelegram(
  fileBuffer: Buffer,
  filename: string,
  mediaType: 'photo' | 'video',
): Promise<string | null> {
  if (!TELEGRAM_BOT_TOKEN) return null;

  const method = mediaType === 'photo' ? 'sendPhoto' : 'sendVideo';
  const field = mediaType === 'photo' ? 'photo' : 'video';

  const formData = new FormData();
  formData.append('chat_id', String(SUPPORT_CHAT_ID));
  formData.append(field, new Blob([new Uint8Array(fileBuffer)]), filename);
  formData.append('caption', `[Загрузка для рассылки] ${filename}`);
  if (mediaType === 'video') formData.append('supports_streaming', 'true');

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    body: formData,
  });
  const json = (await res.json()) as {
    ok: boolean;
    result?: { photo?: Array<{ file_id: string }>; video?: { file_id: string } };
    description?: string;
  };

  if (!json.ok) {
    console.error(`[TG Bot] upload ${mediaType} failed: ${json.description}`);
    return null;
  }

  if (mediaType === 'photo') {
    const photos = json.result?.photo;
    return photos?.[photos.length - 1]?.file_id ?? null;
  }
  return json.result?.video?.file_id ?? null;
}

/** Get download URL for a Telegram file by file_id */
export async function getTelegramFileUrl(fileId: string): Promise<string | null> {
  if (!TELEGRAM_BOT_TOKEN) return null;
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getFile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_id: fileId }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { ok: boolean; result?: { file_path?: string } };
  if (!json.ok || !json.result?.file_path) return null;
  return `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${json.result.file_path}`;
}

/** Register webhook URL with Telegram Bot API */
/**
 * Secret Telegram sends back in X-Telegram-Bot-Api-Secret-Token on every webhook call (SO-14).
 * Derived from the bot token, so no extra env var; changes together with the token.
 */
export function telegramWebhookSecret(): string {
  return webhookSecretFor(TELEGRAM_BOT_TOKEN);
}

export async function setTelegramWebhook(webhookUrl: string): Promise<boolean> {
  if (!TELEGRAM_BOT_TOKEN) {
    console.warn('[TG Bot] No TELEGRAM_BOT_TOKEN, skipping webhook setup');
    return false;
  }

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: webhookUrl,
      allowed_updates: ['message', 'callback_query'],
      secret_token: telegramWebhookSecret(),
    }),
  });

  const json = (await res.json()) as TgApiResponse;
  if (json.ok) {
    console.log(`[TG Bot] Webhook set to ${webhookUrl}`);
  } else {
    console.error(`[TG Bot] setWebhook failed: ${json.description}`);
  }
  return json.ok;
}
