import type { PrismaClient } from '@so/db';
import { pendingCutoff } from './connection-request.service.js';

/**
 * Counts for scripts/wipe-pending-requests.ts. `expired`: PENDING requests older than 24 hours, which every
 * read already hides (livePendingWhere); after H2 they only hold the sender's 7-day cooldown. `fresh`: PENDING
 * requests still waiting for an answer.
 */
export async function countPendingByAge(db: PrismaClient, now = Date.now()): Promise<{ expired: number; fresh: number }> {
  const cutoff = pendingCutoff(now);
  const [expired, fresh] = await Promise.all([
    db.pendingConnection.count({ where: { status: 'PENDING', createdAt: { lte: cutoff } } }),
    db.pendingConnection.count({ where: { status: 'PENDING', createdAt: { gt: cutoff } } }),
  ]);
  return { expired, fresh };
}

/**
 * Deletes PENDING requests. 'expired' (default): only those older than 24 hours, which no screen shows any more.
 * 'all': fresh ones too, so people waiting for an answer lose their request. Answered rows are never touched.
 */
export async function wipePendingRequests(db: PrismaClient, scope: 'expired' | 'all', now = Date.now()): Promise<number> {
  const res = await db.pendingConnection.deleteMany({
    where: scope === 'all' ? { status: 'PENDING' } : { status: 'PENDING', createdAt: { lte: pendingCutoff(now) } },
  });
  return res.count;
}
