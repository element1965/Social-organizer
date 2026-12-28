import type { Prisma, PrismaClient } from '@so/db';
import { TRPCError } from '@trpc/server';
import { activeObligationTotals } from './collection-amount.js';
import { isClosed } from './collection-view.js';
import { NEED_REQUEST_TYPES } from './notify-routing.service.js';

/** Entries of one wave are written in batches; batches further apart than this are waves of their own. */
const WAVE_GAP_MS = 5 * 60 * 1000;

/**
 * How a closed Need went, for its page: started, waves, intentions against the amount, closed. Numbers only, the same
 * for every viewer: the people and the sums per person stay on the list of participants (SEC-6). Null while it is open.
 */
export async function needCourse(db: PrismaClient, id: string) {
  const need = await db.collection.findUnique({
    where: { id },
    select: {
      status: true, amount: true, createdAt: true, closedAt: true, updatedAt: true, wavesIncomplete: true,
      cycles: {
        orderBy: { cycleNumber: 'asc' },
        select: { cycleNumber: true, startedAt: true, endedAt: true, amount: true, participantCount: true },
      },
    },
  });
  if (!need) throw new TRPCError({ code: 'NOT_FOUND' });
  if (!isClosed(need)) return null;
  const [totals, waves] = await Promise.all([
    activeObligationTotals(db, id),
    need.wavesIncomplete ? null : needWaves(db, id),
  ]);
  return {
    startedAt: need.createdAt,
    closedAt: need.closedAt ?? need.updatedAt,
    amount: need.amount,
    collected: totals.amount,
    participants: totals.count,
    /** Null when a part of the entries is gone (a Need closed before they were kept for good) */
    waves,
    cycles: need.cycles,
  };
}

async function needWaves(db: PrismaClient, collectionId: string): Promise<Array<{ at: Date; people: number }>> {
  const rows = await db.$queryRaw<Array<{ type: string; wave: number; at: Date; until: Date; people: number }>>`
    SELECT type::text AS type, wave, min("createdAt") AS at, max("createdAt") AS until, count(*)::int AS people
    FROM notifications
    WHERE "collectionId" = ${collectionId} AND type = ANY(${[...NEED_REQUEST_TYPES]}::"NotificationType"[])
    GROUP BY type, wave, date_trunc('minute', "createdAt")
    ORDER BY at`;
  const waves: Array<{ at: Date; people: number }> = [];
  const last = new Map<string, { wave: { at: Date; people: number }; until: Date }>();
  for (const row of rows) {
    const key = `${row.type}:${row.wave}`;
    const previous = last.get(key);
    if (previous && row.at.getTime() - previous.until.getTime() <= WAVE_GAP_MS) {
      previous.wave.people += row.people;
      previous.until = row.until;
    } else {
      const wave = { at: row.at, people: row.people };
      waves.push(wave);
      last.set(key, { wave, until: row.until });
    }
  }
  return waves;
}

/** One row for a cycle that has ended, in the transaction that ends it. A second call for the same cycle adds nothing. */
export async function recordFinishedCycle(
  tx: Prisma.TransactionClient,
  need: { id: string; cycleNumber: number; currentCycleStart: Date | null },
  endedAt: Date,
): Promise<void> {
  if (!need.currentCycleStart) return;
  const { amount, count } = await activeObligationTotals(tx, need.id);
  await tx.collectionCycle.createMany({
    data: [{
      collectionId: need.id, cycleNumber: need.cycleNumber, startedAt: need.currentCycleStart, endedAt, amount, participantCount: count,
    }],
    skipDuplicates: true,
  });
}
