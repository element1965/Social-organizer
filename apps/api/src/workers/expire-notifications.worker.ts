import type { Job } from 'bullmq';
import { getDb } from '@so/db';
import { pruneDeliveries } from '../services/delivery.service.js';
import { NOTICE_TYPES } from '../services/notify-routing.service.js';

/**
 * Every hour: mark expired notifications as EXPIRED, delete old notices and used-up sign-in codes.
 */
export async function processExpireNotifications(_job: Job): Promise<void> {
  const db = getDb();

  // Delivery keys are only needed to stop repeats; old ones are dropped (SO-45)
  await pruneDeliveries(db);

  // Mark unread expired notifications
  await db.notification.updateMany({
    where: {
      status: 'UNREAD',
      expiresAt: { lte: new Date() },
    },
    data: { status: 'EXPIRED' },
  });

  // Delete notices older than 7 days (already expired, dismissed or answered). Request entries are never deleted:
  // they are the person's history and the course of the Need, and while it is open they are the only record of who
  // has already been told. The types are listed, not excluded, so the index (status, type, expiresAt) skips the history.
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const deleted = await db.notification.deleteMany({
    where: {
      status: { in: ['EXPIRED', 'DISMISSED', 'RESPONDED'] },
      type: { in: NOTICE_TYPES },
      expiresAt: { lte: sevenDaysAgo },
    },
  });
  if (deleted.count > 0) {
    console.log(`[Expire] Cleaned up ${deleted.count} old notifications`);
  }

  // Sign-in and link codes work for minutes; the limits look back an hour. Old rows only keep addresses.
  const codesBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await db.emailLoginCode.deleteMany({ where: { expiresAt: { lte: codesBefore } } });
  await db.linkingCode.deleteMany({ where: { expiresAt: { lte: codesBefore } } });
}
