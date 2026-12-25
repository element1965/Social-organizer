import type { Job } from 'bullmq';
import { getDb } from '@so/db';
import { tgEscape } from '../services/tg-html.js';
import { livePendingWhere } from '../services/connection-request.service.js';
import {
  checkChatExists,
  removeBlockedUser,
  SUPPORT_CHAT_ID,
  sendTelegramMessage,
  type RemovedUserInfo,
} from '../services/telegram-bot.service.js';

/**
 * Every hour: find all live PENDING connections, check if any involved user
 * has blocked the bot via TG getChat API, and remove blocked users (removeBlockedUser).
 * Only people for whom Telegram is the channel are checked: they picked it, or picked nothing and have no
 * app push. Someone who uses the app (picked it, or has push) is never removed for a blocked bot, since
 * QR scans and Need links now open requests to people who may never have chosen Telegram.
 */
/** Above this many removals in one run something is wrong (rate limit, outage) — stop. */
const MAX_REMOVALS_PER_RUN = 3;

export async function processCleanupBlockedPending(_job: Job): Promise<void> {
  console.log('[Cleanup Blocked Pending] Worker started');
  const db = getDb();

  try {
    // Load all PENDING connections
    const pending = await db.pendingConnection.findMany({
      where: livePendingWhere(),
      select: { fromUserId: true, toUserId: true },
    });

    if (pending.length === 0) {
      console.log('[Cleanup Blocked Pending] No pending connections, skipping');
      return;
    }

    // Collect unique user IDs
    const userIds = new Set<string>();
    for (const p of pending) {
      userIds.add(p.fromUserId);
      userIds.add(p.toUserId);
    }

    // Load TG platformIds for these users, only where Telegram is the person's channel
    const accounts = await db.platformAccount.findMany({
      where: {
        platform: 'TELEGRAM',
        userId: { in: [...userIds] },
        user: {
          OR: [
            { notifyChannel: 'TELEGRAM' },
            { notifyChannel: null, pushSubscriptions: { none: {} }, nativePushTokens: { none: {} } },
          ],
        },
      },
      select: { userId: true, platformId: true },
    });

    if (accounts.length === 0) {
      console.log('[Cleanup Blocked Pending] No TG accounts found for pending users');
      return;
    }

    let checked = 0;
    const removedUsers: RemovedUserInfo[] = [];

    for (const acc of accounts) {
      const exists = await checkChatExists(acc.platformId);
      checked++;

      if (!exists) {
        // Circuit breaker: a real wave of blocks is rare; many "unreachable" users in one run
        // means Telegram/our side is failing — stop deleting and alert support instead.
        if (removedUsers.length >= MAX_REMOVALS_PER_RUN) {
          console.error(`[Cleanup Blocked Pending] Stopped: more than ${MAX_REMOVALS_PER_RUN} unreachable users in one run — suspected API failure`);
          await sendTelegramMessage(SUPPORT_CHAT_ID, `⚠️ <b>Очистка заблокированных остановлена</b>: больше ${MAX_REMOVALS_PER_RUN} «недоступных» за один прогон — похоже на сбой Telegram API, никого больше не удаляю.`).catch(() => {});
          break;
        }
        const info = await removeBlockedUser(acc.platformId);
        if (info) removedUsers.push(info);
      }

      // Rate limit: 50ms between TG API calls
      await new Promise((r) => setTimeout(r, 50));
    }

    console.log(`[Cleanup Blocked Pending] Done: checked ${checked}, removed ${removedUsers.length}`);

    if (removedUsers.length > 0) {
      const details = removedUsers.map((u) => {
        const contacts = u.contacts.map((c) => `${c.type}: ${c.value}`).join(', ');
        return `• ${tgEscape(u.name)} (TG: ${u.platformId}${contacts ? `, ${tgEscape(contacts)}` : ''})`;
      }).join('\n');
      await sendTelegramMessage(
        SUPPORT_CHAT_ID,
        `🧹 <b>Очистка заблокированных</b>: проверено ${checked}, удалено ${removedUsers.length}\n${details}`,
      ).catch(() => {});
    }
  } catch (err) {
    console.error('[Cleanup Blocked Pending] CRASH:', err);
    await sendTelegramMessage(
      SUPPORT_CHAT_ID,
      `❌ <b>Ошибка очистки заблокированных</b>: ${String(err).substring(0, 200)}`,
    ).catch(() => {});
    throw err;
  }
}
