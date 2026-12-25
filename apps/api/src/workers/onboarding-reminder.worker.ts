import { WEB_APP_URL } from '../deployment.js';
import type { Job } from 'bullmq';
import { getDb } from '@so/db';
import {
  sendTelegramMessageOutcome,
  ONBOARDING_REMINDERS,
  BOT_START_REMINDERS,
  INVITER_NOTIFY_MESSAGES,
  findInviterTg,
  type TgReplyMarkup,
} from '../services/telegram-bot.service.js';
import { translateWithCache } from '../services/translate.service.js';
import { tgEscape } from '../services/tg-html.js';

/**
 * Puts names into a translated template. They go in after the translation: people's names are not sent to the
 * translation service or kept in its cache, and one template is translated once per language.
 */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? tgEscape(values[key]) : all));
}

/** Timing thresholds (in milliseconds) for each reminder level */
const TIMING_MS = [
  1 * 60 * 60 * 1000,      // level 1: 1 hour
  24 * 60 * 60 * 1000,     // level 2: 24 hours
  72 * 60 * 60 * 1000,     // level 3: 72 hours
];

/** Timing for inviter notifications (when invitee started bot but never opened app) */
const INVITER_TIMING_MS = [
  1 * 60 * 60 * 1000,      // level 0→1: 1 hour after /start
  24 * 60 * 60 * 1000,     // level 1→2: 24 hours after /start
];

/**
 * Onboarding Reminder Worker — runs every hour.
 *
 * Two audiences:
 * 1. BotStart — pressed /start but never opened the app (no PlatformAccount)
 * 2. Users — opened the app but didn't complete onboarding (onboardingCompleted: false)
 */
export async function processOnboardingReminder(_job: Job): Promise<void> {
  // Without the bot nothing is sent, and nothing may be counted as sent
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  console.log('[Onboarding Reminder] Worker started');
  const db = getDb();
  const now = new Date();

  try {
    let totalSent = 0;

    // ─── Part 1: BotStart reminders (never opened the app) ───
    const botStarts = await db.botStart.findMany({
      where: { reminderSent: { lt: 3 } },
    });

    let botStartSent = 0;
    let botStartCleaned = 0;

    for (const bs of botStarts) {
      // Check if user has since created an account — if so, clean up
      const hasAccount = await db.platformAccount.findFirst({
        where: { platform: 'TELEGRAM', platformId: bs.chatId },
        select: { id: true },
      });
      if (hasAccount) {
        await db.botStart.delete({ where: { id: bs.id } });
        botStartCleaned++;
        continue;
      }

      const level = bs.reminderSent;
      const timingThreshold = TIMING_MS[level];
      if (!timingThreshold) continue;

      const elapsed = now.getTime() - bs.createdAt.getTime();
      if (elapsed < timingThreshold) continue;

      const reminder = BOT_START_REMINDERS[level];
      if (!reminder) continue;

      // Look up inviter name from invite token
      let inviterName = '';
      if (bs.inviteToken) {
        const invite = await db.inviteLink.findUnique({
          where: { token: bs.inviteToken },
          select: { inviter: { select: { name: true } } },
        });
        if (invite?.inviter?.name) {
          inviterName = invite.inviter.name;
        }
      }

      const userLang = bs.language || 'en';
      const [template, buttonText] = await Promise.all([
        translateWithCache(reminder.text, userLang).catch(() => reminder.text as string),
        translateWithCache(reminder.buttonText, userLang).catch(() => reminder.buttonText as string),
      ]);
      const text = fill(template, { inviterName: inviterName || 'Social Organizer' });

      // Build web_app URL — include invite token if available
      const appUrl = bs.inviteToken
        ? `${WEB_APP_URL}/invite/${bs.inviteToken}`
        : WEB_APP_URL;

      const markup: TgReplyMarkup = {
        inline_keyboard: [[{ text: `📱 ${buttonText}`, web_app: { url: appUrl } }]],
      };

      const outcome = await sendTelegramMessageOutcome({ telegramId: bs.chatId, text, replyMarkup: markup });

      // A final refusal moves on too, or the same reminder would be tried every hour for ever
      if (outcome !== 'retry') {
        await db.botStart.updateMany({
          where: { id: bs.id },
          data: { reminderSent: level + 1 },
        });
        if (outcome === 'sent') botStartSent++;
        totalSent++;
      }

      if (totalSent % 25 === 0 && totalSent > 0) {
        await new Promise((r) => setTimeout(r, 1100));
      }
    }

    // ─── Part 2: Onboarding reminders (opened app, didn't finish) ───
    const users = await db.user.findMany({
      where: {
        onboardingCompleted: false,
        deletedAt: null,
        onboardingReminderSent: { lt: 3 },
        platformAccounts: { some: { platform: 'TELEGRAM' } },
      },
      select: {
        id: true,
        name: true,
        language: true,
        createdAt: true,
        onboardingReminderSent: true,
        platformAccounts: {
          where: { platform: 'TELEGRAM' },
          select: { platformId: true },
        },
      },
    });

    let onboardingSent = 0;

    for (const user of users) {
      const tgAccount = user.platformAccounts[0];
      if (!tgAccount) continue;

      const level = user.onboardingReminderSent;
      const timingThreshold = TIMING_MS[level];
      if (!timingThreshold) continue;

      const elapsed = now.getTime() - user.createdAt.getTime();
      if (elapsed < timingThreshold) continue;

      const reminder = ONBOARDING_REMINDERS[level];
      if (!reminder) continue;

      // Look up who invited this user
      let inviterName = '';
      if (level >= 1) {
        const pending = await db.pendingConnection.findFirst({
          where: { fromUserId: user.id },
          select: { toUser: { select: { name: true } } },
          orderBy: { createdAt: 'asc' },
        });
        if (pending?.toUser?.name) {
          inviterName = pending.toUser.name;
        } else {
          const invite = await db.inviteLink.findFirst({
            where: { usedById: user.id },
            select: { inviter: { select: { name: true } } },
          });
          if (invite?.inviter?.name) {
            inviterName = invite.inviter.name;
          }
        }
      }

      const userLang = user.language || 'en';
      const [template, buttonText] = await Promise.all([
        translateWithCache(reminder.text, userLang).catch(() => reminder.text as string),
        translateWithCache(reminder.buttonText, userLang).catch(() => reminder.buttonText as string),
      ]);
      const text = fill(template, { inviterName: inviterName || 'Social Organizer' });

      const markup: TgReplyMarkup = {
        inline_keyboard: [[{ text: `📱 ${buttonText}`, web_app: { url: WEB_APP_URL } }]],
      };

      const outcome = await sendTelegramMessageOutcome({ telegramId: tgAccount.platformId, text, replyMarkup: markup });

      if (outcome !== 'retry') {
        await db.user.updateMany({
          where: { id: user.id },
          data: { onboardingReminderSent: level + 1 },
        });
        if (outcome === 'sent') onboardingSent++;
        totalSent++;
      }

      if (totalSent % 25 === 0 && totalSent > 0) {
        await new Promise((r) => setTimeout(r, 1100));
      }
    }

    // ─── Part 3: Notify inviters when invitee started bot but never opened app ───
    const inviterBotStarts = await db.botStart.findMany({
      where: {
        inviteToken: { not: null },
        inviterNotified: { lt: 2 },
      },
    });

    let inviterNotifySent = 0;

    for (const bs of inviterBotStarts) {
      if (!bs.inviteToken) continue;

      // Check if invitee has since opened the app — skip notification
      const hasAccount = await db.platformAccount.findFirst({
        where: { platform: 'TELEGRAM', platformId: bs.chatId },
        select: { id: true },
      });
      if (hasAccount) {
        // Invitee opened app — mark as fully notified (no need to remind inviter)
        await db.botStart.update({ where: { id: bs.id }, data: { inviterNotified: 2 } });
        continue;
      }

      const level = bs.inviterNotified;
      const threshold = INVITER_TIMING_MS[level];
      if (threshold === undefined) continue;

      const elapsed = now.getTime() - bs.createdAt.getTime();
      if (elapsed < threshold) continue;

      const message = INVITER_NOTIFY_MESSAGES[level];
      if (!message) continue;

      // Find the inviter's Telegram chatId
      const inviter = await findInviterTg(bs.inviteToken);
      if (!inviter) continue;

      const inviteeName = bs.name || '???';
      const inviteeContact = bs.username ? ` (@${bs.username})` : '';

      // Translate to inviter's language
      const inviterLang = await db.user.findFirst({
        where: { platformAccounts: { some: { platform: 'TELEGRAM', platformId: inviter.chatId } } },
        select: { language: true },
      });
      const lang = inviterLang?.language || 'ru';
      const template = await translateWithCache(message.text, lang).catch(() => message.text as string);
      const text = fill(template, { inviteeName, inviteeContact });

      const outcome = await sendTelegramMessageOutcome({ telegramId: inviter.chatId, text });

      if (outcome !== 'retry') {
        await db.botStart.updateMany({
          where: { id: bs.id },
          data: { inviterNotified: level + 1 },
        });
        if (outcome === 'sent') inviterNotifySent++;
        totalSent++;
      }

      if (totalSent % 25 === 0 && totalSent > 0) {
        await new Promise((r) => setTimeout(r, 1100));
      }
    }

    // ─── Report ───
    console.log(`[Onboarding Reminder] Done: botStart=${botStartSent}/${botStarts.length} (cleaned ${botStartCleaned}), onboarding=${onboardingSent}/${users.length}, inviterNotify=${inviterNotifySent}/${inviterBotStarts.length}`);
  } catch (err) {
    console.error('[Onboarding Reminder] CRASH:', err);
    throw err;
  }
}
