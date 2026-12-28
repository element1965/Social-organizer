import { NotificationType, Prisma, type PrismaClient } from '@so/db';
import type { BfsRecipient } from './bfs.service.js';
import { reachableForNewCollections } from './delivery.service.js';

/**
 * Behaviour-aware routing of notification waves, stage 1 (docs/notifications/behaviour-routing.md).
 *
 * The order of rings never changes: a wave reaches the 1st handshake before the 2nd. Within a ring,
 * people who can be reached and are not overloaded get the external message (Telegram or push) first;
 * the rest get only the in-app entry and do not take a slot of the "1 $ = 1 message" budget:
 * - their budget for this period is used up;
 * - they had too many requests lately (FREQ_DAY / FREQ_WEEK, all collections together);
 * - they ignored IGNORE_LIMIT requests in a row (one probe again after PROBE_AFTER_DAYS);
 * - they switched requests off or no channel reaches them outside the app.
 *
 * The counters behind it (NotifyStats) are never shown to anyone and used for nothing else.
 */

export const FREQ_DAY = 2;
export const FREQ_WEEK = 6;
export const IGNORE_LIMIT = 5;
export const PROBE_AFTER_DAYS = 14;
const HALF_LIFE_SECONDS = 60 * 24 * 60 * 60;
/** People of one ring looked at per round of queries: a wave of 300 does not read a ring of 20,000 at once. */
export const HOLD_CHUNK = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ---------- Recording ---------- */

const utcNow = Prisma.sql`(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`;

/** Counters decayed to now, then the change applied; one statement, so parallel events do not lose updates. */
const decay = (column: string) =>
  Prisma.raw(
    `notify_stats."${column}" * power(0.5, GREATEST(EXTRACT(EPOCH FROM (${utcNow.text} - notify_stats."decayedAt")), 0) / ${HALF_LIFE_SECONDS})`,
  );

/** Record the provider receipt even if the recipient reacted before it was acknowledged. */
export async function recordSent(
  db: Db, userId: string, collectionId: string, kind: 'NEW_COLLECTION' | 'RE_NOTIFY', wave: number,
): Promise<void> {
  await db.$executeRaw`
    WITH reaction AS (
      SELECT (
        n.status IN ('DISMISSED', 'RESPONDED')
        OR (n.status = 'READ' AND (c.status NOT IN ('CLOSED', 'CANCELLED') OR n."updatedAt" <> c."updatedAt"))
        OR EXISTS (
          SELECT 1 FROM obligations o WHERE o."collectionId" = c.id
            AND o."userId" = n."userId" AND o."unsubscribedAt" IS NULL
        )
      ) AS reacted
      FROM notifications n JOIN collections c ON c.id = n."collectionId"
      WHERE n."userId" = ${userId} AND n."collectionId" = ${collectionId}
        AND n.type = ${kind}::"NotificationType" AND n.wave = ${wave}
      FOR NO KEY UPDATE OF n
    )
    INSERT INTO notify_stats ("userId", sent, "ignoreStreak", "lastSentAt", "decayedAt")
    VALUES (${userId}, 1, CASE WHEN (SELECT reacted FROM reaction) THEN 0 ELSE 1 END, ${utcNow}, ${utcNow})
    ON CONFLICT ("userId") DO UPDATE SET
      sent = ${decay('sent')} + 1,
      opened = ${decay('opened')},
      responded = ${decay('responded')},
      dismissed = ${decay('dismissed')},
      "ignoreStreak" = notify_stats."ignoreStreak" + EXCLUDED."ignoreStreak",
      "lastSentAt" = ${utcNow},
      "decayedAt" = ${utcNow}
  `;
}

type Db = PrismaClient | Prisma.TransactionClient;

/** Any reaction ends the ignore streak. `amount`: how many reactions of that kind (one per notice). */
async function bump(db: Db, userId: string, column: 'opened' | 'responded' | 'dismissed', minutes: number | null, amount = 1) {
  const col = Prisma.raw(`"${column}"`);
  const respondedAt = column === 'responded' ? utcNow : Prisma.sql`NULL`;
  await db.$executeRaw`
    INSERT INTO notify_stats ("userId", ${col}, "ignoreStreak", "responseMinutes", "lastRespondedAt", "decayedAt")
    VALUES (${userId}, ${amount}, 0, ${minutes}, ${respondedAt}, ${utcNow})
    ON CONFLICT ("userId") DO UPDATE SET
      sent = ${decay('sent')},
      opened = ${decay('opened')} + ${column === 'opened' ? amount : 0},
      responded = ${decay('responded')} + ${column === 'responded' ? amount : 0},
      dismissed = ${decay('dismissed')} + ${column === 'dismissed' ? amount : 0},
      "ignoreStreak" = 0,
      "responseMinutes" = CASE
        WHEN ${minutes}::float IS NULL THEN notify_stats."responseMinutes"
        WHEN notify_stats."responseMinutes" IS NULL THEN ${minutes}::float
        ELSE notify_stats."responseMinutes" * 0.7 + ${minutes}::float * 0.3
      END,
      "lastRespondedAt" = COALESCE(${respondedAt}, notify_stats."lastRespondedAt"),
      "decayedAt" = ${utcNow}
  `;
}

const ROUTED_REQUEST_TYPES = ['NEW_COLLECTION', 'RE_NOTIFY'] as const;
export const NEED_REQUEST_TYPES = [...ROUTED_REQUEST_TYPES, 'SPECIAL_AUTHOR', 'SPECIAL_DEVELOPER'] as const;
/** Every other type: a notice of something that happened, cleaned up after a while. */
export const NOTICE_TYPES = Object.values(NotificationType).filter((type) => !NEED_REQUEST_TYPES.some((request) => request === type));

/**
 * The person opened the Need or reacted to its entries: the entries that were not opened before get the time. Any status
 * counts, an expired entry too. SQL on purpose: "updatedAt" stays, because it tells a reaction from the closing
 * (recordSent) and other devices watch it (notification.pulse). `entry` narrows it to one entry.
 */
export async function markOpened(db: Db, userId: string, collectionId: string, entry?: string): Promise<void> {
  await db.$executeRaw`
    UPDATE notifications SET "openedAt" = ${utcNow}
    WHERE "userId" = ${userId} AND "collectionId" = ${collectionId} AND "openedAt" IS NULL
      ${entry ? Prisma.sql`AND id = ${entry}` : Prisma.empty}`;
}

/** Opening a Need marks its unread waves read together. Only a routed wave counts towards routing statistics. */
export async function recordOpened(
  db: PrismaClient,
  userId: string,
  collectionId: string,
  renewalWave?: number,
): Promise<void> {
  await markOpened(db, userId, collectionId);
  await db.$transaction(async (tx) => {
    const read = await tx.notification.updateManyAndReturn({
      where: {
        userId,
        collectionId,
        status: 'UNREAD',
        OR: [
          { type: { in: [...NEED_REQUEST_TYPES] } },
          ...(renewalWave == null ? [] : [{ type: 'CYCLE_RENEWED' as const, wave: renewalWave }]),
        ],
      },
      data: { status: 'READ' },
      select: { type: true },
    });
    if (read.some(({ type }) => ROUTED_REQUEST_TYPES.some((routed) => routed === type))) {
      await bump(tx, userId, 'opened', null);
    }
  });
}

/**
 * Dismissing request entries (a swipe in the feed, "Not now" on a Need). Only the entries this call itself moved
 * from open (UNREAD/READ) to DISMISSED are counted: one conditional UPDATE, so of two concurrent calls for the
 * same entry the second matches nothing (Postgres re-checks the condition after the first one's row lock) and
 * counts zero. The routing counters see exactly one dismissal per entry, and the ignore streak ends once.
 * `where` narrows the entries (by id or by collection); the request types and the open status are added here.
 */
export async function dismissRequestEntries(
  db: Db,
  userId: string,
  where: { id?: string; collectionId?: string },
): Promise<number> {
  const moved = await db.notification.updateMany({
    where: { ...where, userId, type: { in: [...ROUTED_REQUEST_TYPES] }, status: { in: ['UNREAD', 'READ'] } },
    data: { status: 'DISMISSED' },
  });
  if (moved.count > 0) await bump(db, userId, 'dismissed', null, moved.count);
  return moved.count;
}

/** Dismiss every open request wave in the transaction that records the viewer's decision. */
export async function dismissNeedRequests(db: Db, userId: string, collectionId: string): Promise<number> {
  await markOpened(db, userId, collectionId);
  const routed = await dismissRequestEntries(db, userId, { collectionId });
  const special = await db.notification.updateMany({
    where: {
      userId,
      collectionId,
      type: { in: ['SPECIAL_AUTHOR', 'SPECIAL_DEVELOPER'] },
      status: { in: ['UNREAD', 'READ'] },
    },
    data: { status: 'DISMISSED' },
  });
  return routed + special.count;
}

/**
 * Joining a collection the person was asked to help with. Counted for the first pledge only;
 * the time is measured from the first request entry they got for it.
 */
export async function recordResponded(db: PrismaClient, userId: string, collectionId: string): Promise<void> {
  const [first, pledges] = await Promise.all([
    db.notification.findFirst({
      where: { userId, collectionId, type: { in: [...ROUTED_REQUEST_TYPES] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    db.obligation.count({ where: { userId, collectionId } }),
  ]);
  if (!first || pledges > 1) return;
  const minutes = Math.max(0, (Date.now() - first.createdAt.getTime()) / 60_000);
  await bump(db, userId, 'responded', minutes);
}

/* ---------- Routing ---------- */

export interface WavePlan {
  /** Get the external message; their number never exceeds the wave budget */
  external: BfsRecipient[];
  /** Get only the in-app entry */
  inApp: BfsRecipient[];
}

/** Why a person is held back from the external message this time (null = may get it). */
async function holdReasons(db: PrismaClient, ids: string[]): Promise<Map<string, string | null>> {
  const now = Date.now();
  const [users, reachable, stats, recent] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, monthlyBudget: true, remainingBudget: true } }),
    reachableForNewCollections(db, ids),
    db.notifyStats.findMany({ where: { userId: { in: ids } }, select: { userId: true, ignoreStreak: true, lastSentAt: true } }),
    db.$queryRaw<Array<{ userId: string; day: bigint; week: bigint }>>`
      SELECT "userId",
        COUNT(*) FILTER (WHERE "createdAt" >= ${utcNow} - interval '1 day')::bigint AS day,
        COUNT(*)::bigint AS week
      FROM notification_deliveries
      WHERE "userId" = ANY(${ids}) AND "eventKey" LIKE 'col:%:new' AND "createdAt" >= ${utcNow} - interval '7 days'
      GROUP BY "userId"
    `,
  ]);
  const budget = new Map(users.map((u) => [u.id, u]));
  const stat = new Map(stats.map((s) => [s.userId, s]));
  const freq = new Map(recent.map((r) => [r.userId, { day: Number(r.day), week: Number(r.week) }]));

  const out = new Map<string, string | null>();
  for (const id of ids) {
    const u = budget.get(id);
    const s = stat.get(id);
    const f = freq.get(id);
    let reason: string | null = null;
    if (!reachable.has(id)) reason = 'unreachable';
    // Budget set and used up for this period; people who never set one are not held back
    else if (u && (u.monthlyBudget ?? 0) > 0 && (u.remainingBudget ?? 0) <= 0) reason = 'budget';
    else if (f && (f.day >= FREQ_DAY || f.week >= FREQ_WEEK)) reason = 'frequency';
    else if (s && s.ignoreStreak >= IGNORE_LIMIT && s.lastSentAt && now - s.lastSentAt.getTime() < PROBE_AFTER_DAYS * DAY_MS) {
      reason = 'ignoring';
    }
    out.set(id, reason);
  }
  return out;
}

/**
 * Splits the people a wave can reach into external and in-app. `rings` hands out one handshake ring
 * at a time, nearest first (walkRings); the next ring is asked for only while the budget is not spent,
 * so the cost of a wave follows its amount, not the size of the network.
 * Ring by ring: the ones who may get the message go first, in BFS order, until the budget is spent.
 * The others in a ring the wave fully covered get the in-app entry; the wave stops inside the ring
 * where the budget ends, and the rest of that ring waits for the next wave.
 */
export async function planWave(
  db: PrismaClient,
  rings: Iterable<BfsRecipient[]>,
  budget: number,
  chunkSize: number = HOLD_CHUNK,
): Promise<WavePlan> {
  const plan: WavePlan = { external: [], inApp: [] };
  const iterator = rings[Symbol.iterator]();
  while (plan.external.length < budget) {
    const step = iterator.next();
    if (step.done) break;
    const ring = step.value;

    // The ring is read in chunks, in BFS order, and only as far as the wave gets. It is fully covered
    // when nobody who may get the message is left without one; reading stops at the first such person.
    const held: BfsRecipient[] = [];
    let covered = true;
    for (let from = 0; from < ring.length && covered; from += chunkSize) {
      const chunk = ring.slice(from, from + chunkSize);
      const reasons = await holdReasons(db, chunk.map((r) => r.userId));
      for (const person of chunk) {
        if (reasons.get(person.userId) != null) held.push(person);
        else if (plan.external.length < budget) plan.external.push(person);
        else {
          covered = false;
          break;
        }
      }
    }
    // In-app entries do not spend the budget but are bounded by it too: a small request must not
    // land in the feeds of the whole network when few people can be reached outside the app
    if (covered) plan.inApp.push(...held.slice(0, Math.max(0, budget - plan.inApp.length)));
  }
  return plan;
}
