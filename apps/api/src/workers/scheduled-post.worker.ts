import type { Job } from 'bullmq';
import { getDb } from '@so/db';
import {
  sendTelegramMessage,
  sendTelegramPostOutcome,
  sendTgMessages,
  SUPPORT_CHAT_ID,
  blockedCounter,
  type TgReplyMarkup,
} from '../services/telegram-bot.service.js';
import { translateWithCache } from '../services/translate.service.js';
import { isRetiredUrl } from '../services/mvp-scope.js';
import { tgEscape } from '../services/tg-html.js';

/** A post interrupted longer ago than this is not continued: late news is worse than none. */
const RESUME_MS = 24 * 60 * 60 * 1000;
/** Kept in `errorMessage` while a photo or video post is going out. Only a post that carries it can be continued. */
const SENDING = 'sending';
/** The sender touches the post this often, and a post nobody touched for the longer time has lost its sender. */
const TOUCH_MS = 30 * 1000;
const SENDER_LOST_MS = 10 * 60 * 1000;

/**
 * Every minute: find PENDING ScheduledPosts where scheduledAt <= now,
 * atomically set status=SENT, broadcast to all TG users with translation.
 *
 * A photo or video post goes out one by one and each person is written down right after their message. If the
 * server restarts in the middle, the post keeps its SENDING mark: ten quiet minutes later a run goes on with the
 * people who are not written down. Two processes can overlap during a deploy, so a post somebody may still be
 * sending is left alone. Text posts are not resumed: their messages may already wait in the queue.
 */
export async function processScheduledPost(_job: Job): Promise<void> {
  const db = getDb();
  const now = new Date();

  // Find all posts due for sending
  const pendingPosts = await db.scheduledPost.findMany({
    where: {
      OR: [
        { status: 'PENDING', scheduledAt: { lte: now } },
        {
          status: 'SENT', errorMessage: SENDING, sentAt: { gte: new Date(now.getTime() - RESUME_MS) },
          updatedAt: { lt: new Date(now.getTime() - SENDER_LOST_MS) },
        },
      ],
    },
  });

  for (const post of pendingPosts) {
    const resumed = post.status === 'SENT';
    // Posts leading into retired (non-MVP) screens are cancelled, not sent
    if (!resumed && isRetiredUrl(post.buttonUrl)) {
      await db.scheduledPost.updateMany({
        where: { id: post.id, status: 'PENDING' },
        data: { status: 'CANCELLED', errorMessage: 'Links to a screen outside the MVP' },
      });
      console.log(`[Scheduled Post] Cancelled ${post.id}: button leads outside the MVP`);
      continue;
    }

    // Atomically claim the post (prevent double-send). Every write moves `updatedAt`, so of two runs that saw the
    // same lost post only one continues it
    const claimed = resumed
      ? await db.scheduledPost.updateMany({
          where: { id: post.id, status: 'SENT', errorMessage: SENDING, updatedAt: post.updatedAt },
          data: { errorMessage: SENDING },
        })
      : await db.scheduledPost.updateMany({
          where: { id: post.id, status: 'PENDING' },
          data: { status: 'SENT', sentAt: now, errorMessage: post.mediaType === 'text' ? null : SENDING },
        });
    if (claimed.count === 0) continue; // Already claimed by another instance

    let touchedAt = Date.now();
    const touch = async () => {
      if (post.mediaType === 'text' || Date.now() - touchedAt < TOUCH_MS) return;
      touchedAt = Date.now();
      await db.scheduledPost.update({ where: { id: post.id }, data: { errorMessage: SENDING } });
    };

    try {
      // Get all TG users
      const tgAccounts = await db.platformAccount.findMany({
        where: { platform: 'TELEGRAM', user: { deletedAt: null } },
        select: {
          platformId: true,
          userId: true,
          user: { select: { language: true } },
        },
      });

      if (tgAccounts.length === 0) {
        await db.scheduledPost.update({
          where: { id: post.id },
          data: { sentCount: 0, errorMessage: null },
        });
        continue;
      }

      // Group by language, translate once per language
      const byLang = new Map<string, typeof tgAccounts>();
      for (const acc of tgAccounts) {
        const lang = acc.user?.language || 'en';
        if (!byLang.has(lang)) byLang.set(lang, []);
        byLang.get(lang)!.push(acc);
      }

      const translatedTexts = new Map<string, string>();
      const translatedButtons = new Map<string, string>();
      for (const lang of byLang.keys()) {
        await touch();
        try {
          translatedTexts.set(lang, await translateWithCache(post.text, lang));
        } catch {
          translatedTexts.set(lang, post.text);
        }
        if (post.buttonText) {
          try {
            translatedButtons.set(lang, await translateWithCache(post.buttonText, lang));
          } catch {
            translatedButtons.set(lang, post.buttonText);
          }
        }
      }

      function buildMarkup(lang: string): TgReplyMarkup | undefined {
        if (!post.buttonUrl || !post.buttonText) return undefined;
        const btnText = translatedButtons.get(lang) || post.buttonText;
        return { inline_keyboard: [[{ text: btnText, url: post.buttonUrl }]] };
      }

      const mediaSource = post.mediaFileId || post.mediaUrl;
      let sent = 0;
      blockedCounter.reset();
      const served = resumed
        ? new Set((await db.scheduledPostDelivery.findMany({ where: { postId: post.id }, select: { userId: true } })).map((d) => d.userId))
        : new Set<string>();

      if (post.mediaType === 'text') {
        const messages = tgAccounts.map((acc) => {
          const lang = acc.user?.language || 'en';
          return {
            telegramId: acc.platformId,
            text: translatedTexts.get(lang) || post.text,
            replyMarkup: buildMarkup(lang),
          };
        });
        await sendTgMessages(messages, 'bulk');
        sent = messages.length;
        // Record deliveries for open tracking
        await db.scheduledPostDelivery.createMany({
          data: tgAccounts.map((acc) => ({ postId: post.id, userId: acc.userId })),
          skipDuplicates: true,
        });
      } else {
        sent = served.size;
        const waiting = tgAccounts.filter((acc) => !served.has(acc.userId));
        for (const [i, acc] of waiting.entries()) {
          await touch();
          const lang = acc.user?.language || 'en';
          const outcome = await sendTelegramPostOutcome(
            acc.platformId,
            { text: translatedTexts.get(lang) || post.text, mediaType: post.mediaType, media: mediaSource },
            buildMarkup(lang),
          ).catch(() => 'retry' as const);
          if (outcome === 'sent') {
            sent++;
            // Written right away: also what the "opened" statistics count
            await db.scheduledPostDelivery.createMany({ data: [{ postId: post.id, userId: acc.userId }], skipDuplicates: true });
          }
          if ((i + 1) % 25 === 0) await new Promise((r) => setTimeout(r, 1100));
        }
      }

      await db.scheduledPost.update({
        where: { id: post.id },
        data: { sentCount: sent, errorMessage: null },
      });

      const blocked = blockedCounter.count;
      await sendTelegramMessage(
        SUPPORT_CHAT_ID,
        `📢 <b>Отложенная рассылка</b>\n\nПолучатели: ${tgAccounts.length}\nДоставлено: ${sent}\nМедиа: ${post.mediaType}${blocked > 0 ? `\n🚫 Удалено: ${blocked} (заблокировали бота)` : ''}\n\n${tgEscape(post.text.slice(0, 200))}`,
      );

      console.log(`[Scheduled Post] ${post.id}: sent=${sent}/${tgAccounts.length}`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await db.scheduledPost.update({
        where: { id: post.id },
        data: { status: 'FAILED', errorMessage: errorMsg },
      });
      console.error(`[Scheduled Post] ${post.id} failed:`, errorMsg);
    }
  }
}
