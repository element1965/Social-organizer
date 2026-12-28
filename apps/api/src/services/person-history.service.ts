import { Prisma, type PrismaClient } from '@so/db';
import { needAudience } from './collection-view.js';
import { pathNamer, visiblePath } from './handshake-path.js';
import { NEED_REQUEST_TYPES } from './notify-routing.service.js';

/**
 * The history of a person has two kinds:
 * - notifications received: the Needs they were told about, whatever the number of waves;
 * - participations: the closed Needs they took part in and did not withdraw from.
 * The two counts and the list of participations are open to every signed-in person; the list of notifications is the
 * person's own. Counts, not a score: nothing is derived from them.
 */

const requestTypes = Prisma.sql`ANY(${[...NEED_REQUEST_TYPES]}::"NotificationType"[])`;

/** A deleted account keeps its place in the history of others and shows none of its own. */
const participated = (userId: string): Prisma.CollectionWhereInput => ({
  status: 'CLOSED',
  obligations: { some: { userId, unsubscribedAt: null, user: { deletedAt: null } } },
});

export async function historyCounts(db: PrismaClient, userId: string): Promise<{ notified: number; participations: number }> {
  const [[row], participations] = await Promise.all([
    db.$queryRaw<Array<{ notified: number }>>`
      SELECT count(DISTINCT "collectionId")::int AS notified
      FROM notifications WHERE "userId" = ${userId} AND type = ${requestTypes}
        AND EXISTS (SELECT 1 FROM users WHERE id = ${userId} AND "deletedAt" IS NULL)`,
    db.collection.count({ where: participated(userId) }),
  ]);
  return { notified: row?.notified ?? 0, participations };
}

/** Other participants named in one entry of the list; the rest is a number. */
const OTHERS_SHOWN = 5;

/**
 * Closed Needs `userId` took part in, the latest first. Who took part is for everybody; how much `userId` named goes
 * only to a viewer who sees the sums of that Need (its author or participant, SEC-6).
 */
export async function participationHistory(
  db: PrismaClient, viewerId: string, userId: string, page: { limit: number; cursor?: string },
) {
  const rows = await db.collection.findMany({
    where: participated(userId),
    select: {
      id: true, type: true, closedAt: true, creatorId: true,
      creator: { select: { id: true, name: true, photoUrl: true } },
      obligations: {
        where: { unsubscribedAt: null },
        select: { userId: true, amount: true, unsubscribedAt: true, user: { select: { id: true, name: true, photoUrl: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ closedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take: page.limit + 1,
    ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
  });
  const shown = rows.slice(0, page.limit);
  return {
    items: shown.map(({ id, type, closedAt, creatorId, creator, obligations }) => {
      const { seesAmounts, active } = needAudience(viewerId, creatorId, obligations);
      const others = [...new Map(active.filter((row) => row.userId !== userId).map((row) => [row.userId, row.user])).values()];
      return {
        collectionId: id, type, closedAt, creator,
        others: others.slice(0, OTHERS_SHOWN),
        othersCount: others.length,
        amount: seesAmounts ? active.filter((row) => row.userId === userId).reduce((sum, row) => sum + row.amount, 0) : null,
      };
    }),
    nextCursor: rows.length > page.limit ? shown.at(-1)?.id : undefined,
  };
}

/**
 * Needs the person themselves was told about, the latest first: from whom, through which handshakes, when for the
 * first time, and whether they opened it. There is no parameter for another person on purpose.
 */
export async function notificationHistory(db: PrismaClient, userId: string, page: { limit: number; cursor?: string }) {
  const [, cursorAt, cursorId] = /^(\d+)_(.+)$/.exec(page.cursor ?? '') ?? [];
  const after = cursorAt && cursorId
    ? Prisma.sql`HAVING (min("createdAt"), "collectionId") < (${new Date(Number(cursorAt)).toISOString()}::timestamptz AT TIME ZONE 'UTC', ${cursorId})`
    : Prisma.empty;
  const needs = await db.$queryRaw<Array<{ collectionId: string; notifiedAt: Date; opened: boolean }>>`
    SELECT "collectionId", min("createdAt") AS "notifiedAt", bool_or("openedAt" IS NOT NULL) AS opened
    FROM notifications WHERE "userId" = ${userId} AND type = ${requestTypes}
    GROUP BY "collectionId" ${after}
    ORDER BY min("createdAt") DESC, "collectionId" DESC
    LIMIT ${page.limit + 1}`;
  const shown = needs.slice(0, page.limit);
  const ids = shown.map((row) => row.collectionId);

  const [collections, entries] = await Promise.all([
    db.collection.findMany({
      where: { id: { in: ids } },
      select: { id: true, type: true, status: true, creator: { select: { id: true, name: true, photoUrl: true } } },
    }),
    db.notification.findMany({
      where: { userId, collectionId: { in: ids }, type: { in: [...NEED_REQUEST_TYPES] } },
      select: { collectionId: true, handshakePath: true },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  const byId = new Map(collections.map((collection) => [collection.id, collection]));
  // The path of the first entry that has one (entries about the Author's and Developer's Needs have none)
  const paths = new Map<string, string[]>();
  for (const entry of entries) {
    const path = visiblePath(entry.handshakePath);
    if (path.length > 0) paths.set(entry.collectionId, path);
  }
  const named = await pathNamer(db, [...paths.values()]);
  const last = shown.at(-1);
  return {
    items: shown.flatMap(({ collectionId, notifiedAt, opened }) => {
      const collection = byId.get(collectionId);
      if (!collection) return [];
      const { type, status, creator } = collection;
      return [{ collectionId, type, status, creator, notifiedAt, opened, path: named(paths.get(collectionId) ?? []) }];
    }),
    nextCursor: needs.length > page.limit && last ? `${last.notifiedAt.getTime()}_${last.collectionId}` : undefined,
  };
}
