import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure, publicProcedure } from '../trpc.js';
import { ADMIN_IDS, isAdmin } from '../admin.js';
import { findClusters } from '../services/cluster.service.js';
import { networkReach, publicFigure } from '../services/network.service.js';
import { accountScope, assertAccount } from '../services/account-scope.js';
import { funnelReport } from '../services/funnel.service.js';
import { liveConnectionsWhere } from '../services/connection-request.service.js';

/** Cache for the public site numbers: every guest hits the landing page, the count changes slowly. */
const PUBLIC_TTL_MS = 10 * 60 * 1000;
let publicCache: { users: number; at: number } | null = null;

export const statsRouter = router({
  // Public numbers for the site hero ("1 240 people in one network"). Aggregate only, no personal data.
  public: publicProcedure.query(async ({ ctx }) => {
    if (publicCache && Date.now() - publicCache.at < PUBLIC_TTL_MS) return { users: publicCache.users };
    const users = await ctx.db.user.count({ where: { deletedAt: null } });
    publicCache = { users, at: Date.now() };
    return { users };
  }),

  byPeriod: protectedProcedure
    .input(z.object({ days: z.number().min(1).max(365) }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.userId;
      const since = new Date(Date.now() - input.days * 86400000);

      // Find the connected cluster, then count people whose first connection
      // in the cluster was created within the period (= new people in network).
      // Also sum their remainingBudget (= new budget added to network).
      const result = await ctx.db.$queryRaw<Array<{ new_people: number; new_budget: number }>>`
        WITH RECURSIVE cluster AS (
          SELECT ${userId}::text AS user_id
          UNION
          SELECT CASE WHEN c."userAId" = cluster.user_id THEN c."userBId" ELSE c."userAId" END
          FROM connections c
          JOIN cluster ON c."userAId" = cluster.user_id OR c."userBId" = cluster.user_id
        ),
        user_first_conn AS (
          SELECT
            cluster.user_id,
            MIN(c."createdAt") AS first_connected
          FROM cluster
          JOIN connections c ON c."userAId" = cluster.user_id OR c."userBId" = cluster.user_id
          GROUP BY cluster.user_id
        )
        SELECT
          COUNT(*) FILTER (WHERE ufc.first_connected >= ${since})::int AS new_people,
          COALESCE(SUM(u."remainingBudget") FILTER (WHERE ufc.first_connected >= ${since}), 0)::float AS new_budget
        FROM user_first_conn ufc
        JOIN users u ON u.id = ufc.user_id
        WHERE u."deletedAt" IS NULL
      `;

      return {
        newPeople: result[0]?.new_people || 0,
        newBudget: Math.round(result[0]?.new_budget || 0),
      };
    }),

  profile: protectedProcedure
    .input(z.object({ userId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const targetUserId = input?.userId ?? ctx.userId;
      if (targetUserId !== ctx.userId && !isAdmin(ctx.userId)) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }

      const [
        connectionsCount, collectionsCreated, collectionsActive,
        obligationsGiven, obligationsReceived,
        collectionsWithHelp, helpedCollections,
      ] = await Promise.all([
        // Same as every count shown beside the 150 limit: deleted accounts are left out
        ctx.db.connection.count({ where: liveConnectionsWhere(targetUserId) }),
        ctx.db.collection.count({ where: { creatorId: targetUserId } }),
        ctx.db.collection.count({ where: { creatorId: targetUserId, status: 'ACTIVE' } }),
        ctx.db.obligation.count({ where: { userId: targetUserId } }),
        ctx.db.obligation.count({ where: { collection: { creatorId: targetUserId } } }),
        // His collections that received at least one obligation
        ctx.db.collection.count({
          where: { creatorId: targetUserId, obligations: { some: {} } },
        }),
        // Distinct collections where he gave obligations
        ctx.db.obligation.findMany({
          where: { userId: targetUserId },
          distinct: ['collectionId'],
          select: { collectionId: true },
        }),
      ]);

      return {
        connectionsCount,
        collectionsCreated,
        collectionsActive,
        obligationsGiven,
        obligationsReceived,
        collectionsWithHelp,
        collectionsHelped: helpedCollections.length,
      };
    }),

  // Help statistics for dashboard
  help: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.userId;

    // Get obligations given (user helped others)
    const obligationsGiven = await ctx.db.obligation.findMany({
      where: { userId },
      select: { amount: true },
    });

    // Get obligations received (others helped user's collections)
    const collectionsWithObligations = await ctx.db.collection.findMany({
      where: { creatorId: userId },
      include: {
        obligations: {
          select: { amount: true },
        },
      },
    });

    const givenCount = obligationsGiven.length;
    const givenTotal = obligationsGiven.reduce((sum, o) => sum + o.amount, 0);

    const receivedCount = collectionsWithObligations.reduce(
      (sum, c) => sum + c.obligations.length,
      0
    );
    const receivedTotal = collectionsWithObligations.reduce(
      (sum, c) => sum + c.obligations.reduce((s, o) => s + o.amount, 0),
      0
    );

    // Active intentions count (obligations in active collections)
    const activeIntentions = await ctx.db.obligation.count({
      where: {
        userId,
        collection: { status: 'ACTIVE' },
      },
    });

    // Completed collections count
    const completedCollections = await ctx.db.collection.count({
      where: {
        creatorId: userId,
        status: 'CLOSED',
      },
    });

    // Network reach (from connections)
    const networkReach = await ctx.db.connection.count({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
    });

    return {
      given: {
        count: givenCount,
        totalAmount: Math.round(givenTotal),
      },
      received: {
        count: receivedCount,
        totalAmount: Math.round(receivedTotal),
      },
      activeIntentions,
      completedCollections,
      networkReach,
    };
  }),

  // Help given statistics: allTime + per-month breakdown
  helpGivenByPeriod: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.userId;

    const allObligations = await ctx.db.obligation.findMany({
      where: { userId },
      select: { amount: true, createdAt: true },
    });

    const allTime = {
      count: allObligations.length,
      amount: Math.round(allObligations.reduce((sum, o) => sum + o.amount, 0)),
    };

    // Group by month (YYYY-MM)
    const byMonth: Record<string, { count: number; amount: number }> = {};
    for (const o of allObligations) {
      const d = new Date(o.createdAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!byMonth[key]) byMonth[key] = { count: 0, amount: 0 };
      byMonth[key].count++;
      byMonth[key].amount += o.amount;
    }

    // Sort months chronologically and round amounts
    const months = Object.entries(byMonth)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, data]) => ({ month, count: data.count, amount: Math.round(data.amount) }));

    return { allTime, months };
  }),

  // Platform-wide new user growth with adaptive grouping:
  // ≤14 days → daily, ≤14 weeks → weekly, otherwise → monthly
  // Returns delta (new users per period), not cumulative
  platformGrowth: protectedProcedure.query(async ({ ctx }) => {
    const firstUser = await ctx.db.user.findFirst({
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    const since = firstUser?.createdAt ?? new Date();
    const now = new Date();
    const totalDays = Math.max(1, Math.ceil((now.getTime() - since.getTime()) / (24 * 60 * 60 * 1000)));

    const period: 'day' | 'week' | 'month' =
      totalDays <= 14 ? 'day' : totalDays <= 98 ? 'week' : 'month';

    const rows = await ctx.db.$queryRaw<Array<{ day: Date; count: bigint }>>`
      SELECT DATE_TRUNC('day', "createdAt") AS day, COUNT(*)::bigint AS count
      FROM users
      WHERE "deletedAt" IS NULL
      GROUP BY DATE_TRUNC('day', "createdAt")
      ORDER BY day
    `;

    // Daily new users map
    const countByDay = new Map(rows.map(r => [
      new Date(r.day).toISOString().slice(0, 10),
      Number(r.count),
    ]));

    if (period === 'day') {
      const points: Array<{ date: string; count: number }> = [];
      for (let i = 0; i <= totalDays; i++) {
        const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000);
        const key = d.toISOString().slice(0, 10);
        points.push({ date: key, count: countByDay.get(key) ?? 0 });
      }
      return { period, points };
    }

    // Group by week or month — sum new users per bucket
    const bucketKey = (dateStr: string): string => {
      const d = new Date(dateStr);
      if (period === 'week') {
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(d.getFullYear(), d.getMonth(), diff);
        return monday.toISOString().slice(0, 10);
      }
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };

    const buckets = new Map<string, number>();
    for (let i = 0; i <= totalDays; i++) {
      const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000);
      const dateStr = d.toISOString().slice(0, 10);
      const key = bucketKey(dateStr);
      buckets.set(key, (buckets.get(key) ?? 0) + (countByDay.get(dateStr) ?? 0));
    }

    const points = Array.from(buckets.entries()).map(([date, count]) => ({ date, count }));
    return { period, points };
  }),

  // Help history: who this user helped & who helped this user
  /**
   * Two recorded facts about a person, shown side by side on their profile: how many times they reported
   * Participation and how many of those the authors marked as received. Closed Needs only, withdrawn
   * Participation is not counted. Counts, not a score: nothing is derived from them.
   */
  participationFacts: protectedProcedure
    .input(z.object({ userId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const userId = input?.userId ?? ctx.userId;
      const where = { userId, unsubscribedAt: null, collection: { status: 'CLOSED' as const } };
      const [reported, marked] = await Promise.all([
        ctx.db.obligation.count({ where }),
        // A regular collection moves its marks into per-cycle receipts at every cycle close,
        // so a pledge marked in any past cycle still counts once.
        ctx.db.obligation.count({ where: { ...where, OR: [{ confirmedAt: { not: null } }, { receipts: { some: {} } }] } }),
      ]);
      return { reported, marked };
    }),

  helpHistory: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .query(async ({ ctx, input }) => {
      const targetUserId = input.userId;
      // Admins can open this view, but every item still requires access to its Need.
      if (targetUserId !== ctx.userId && !ADMIN_IDS.includes(ctx.userId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Help history is visible only to its owner and admins' });
      }

      const canSeeAmounts = {
        OR: [
          { creatorId: ctx.userId },
          { obligations: { some: { userId: ctx.userId, unsubscribedAt: null } } },
        ],
      };
      // "Helped" = obligations where userId = target → collection.creator is who they helped
      const helpedObligations = await ctx.db.obligation.findMany({
        where: { userId: targetUserId, unsubscribedAt: null, collection: canSeeAmounts },
        select: {
          id: true,
          amount: true,
          createdAt: true,
          collection: {
            select: {
              creator: {
                select: { id: true, name: true, photoUrl: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      // "Helped by" = obligations in collections where creatorId = target → obligation.user is who helped them
      const helpedByObligations = await ctx.db.obligation.findMany({
        where: {
          unsubscribedAt: null,
          collection: { creatorId: targetUserId, ...canSeeAmounts },
        },
        select: {
          id: true,
          amount: true,
          createdAt: true,
          user: {
            select: { id: true, name: true, photoUrl: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      const helped = helpedObligations.map((o) => ({
        id: o.id,
        userId: o.collection.creator.id,
        name: o.collection.creator.name,
        photoUrl: o.collection.creator.photoUrl,
        amount: o.amount,
        createdAt: o.createdAt,
      }));

      const helpedBy = helpedByObligations.map((o) => ({
        id: o.id,
        userId: o.user.id,
        name: o.user.name,
        photoUrl: o.user.photoUrl,
        amount: o.amount,
        createdAt: o.createdAt,
      }));

      return { helped, helpedBy };
    }),

  // Admin-only: people with their direct connections and cluster. Connections and clusters come from the
  // graph in memory; only the people on the page are read from the database (the busiest first, or a search).
  adminAllUsersStats: protectedProcedure
    .input(z.object({
      search: z.string().trim().max(80).optional(),
      limit: z.number().int().min(1).max(500).default(200),
    }).optional())
    .query(async ({ ctx, input }) => {
      if (!ADMIN_IDS.includes(ctx.userId!)) throw new TRPCError({ code: 'FORBIDDEN' });
      const limit = input?.limit ?? 200;
      const search = input?.search || '';
      const select = { id: true, name: true, photoUrl: true, createdAt: true, lastSeen: true, remainingBudget: true } as const;

      const [clusters, total] = await Promise.all([
        findClusters(ctx.db),
        ctx.db.user.count({ where: { deletedAt: null } }),
      ]);

      let users;
      if (search) {
        users = await ctx.db.user.findMany({
          where: { deletedAt: null, name: { contains: search, mode: 'insensitive' } },
          select,
          take: limit,
        });
      } else {
        // The people with the most connections first; the page is filled up with the newest accounts
        const top = [...clusters.rootOf.keys()].sort((a, b) => clusters.degree(b) - clusters.degree(a)).slice(0, limit);
        users = await ctx.db.user.findMany({ where: { id: { in: top }, deletedAt: null }, select });
        if (users.length < limit) {
          users.push(...(await ctx.db.user.findMany({
            where: { deletedAt: null, id: { notIn: top } },
            select,
            orderBy: { createdAt: 'desc' },
            take: limit - users.length,
          })));
        }
      }

      const rootIds = [...new Set(users.map((u) => clusters.rootOf.get(u.id) ?? u.id))];
      const rootNames = new Map(
        (await ctx.db.user.findMany({ where: { id: { in: rootIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
      );
      const inClusters = clusters.rootOf.size;

      const rows = users.map((u) => {
        const rootId = clusters.rootOf.get(u.id) ?? u.id;
        const connections = clusters.degree(u.id);
        return {
          id: u.id,
          name: u.name,
          photoUrl: u.photoUrl,
          createdAt: u.createdAt,
          lastSeen: u.lastSeen,
          remainingBudget: Math.round(u.remainingBudget ?? 0),
          connectionCount: connections,
          inviteCount: connections,
          clusterRootId: rootId,
          clusterRootName: rootNames.get(rootId) ?? u.name,
        };
      });
      rows.sort((a, b) => b.connectionCount - a.connectionCount || (a.name < b.name ? -1 : 1));

      return {
        /** Everyone with an account, whatever the page shows */
        total,
        /** Connected groups plus the people who have no connections yet */
        clusters: clusters.list.length + Math.max(0, total - inClusters),
        /** Sum of direct connections over everyone */
        invites: clusters.totalDegree,
        rows,
      };
    }),

  // Admin-only: weekly cohorts from an opened invite to an open Need, and connections by source. Counts only.
  adminFunnel: protectedProcedure.query(async ({ ctx }) => {
    if (!ADMIN_IDS.includes(ctx.userId!)) throw new TRPCError({ code: 'FORBIDDEN' });
    return funnelReport(ctx.db);
  }),

  /**
   * The person's own network figure, the one pair every screen shows (Circle, Profile, My intention, Need):
   * people up to the 6th handshake and their declared participation, with the ring chips that add up to the
   * people count (1st + 2nd + 3rd + the far chip). Only the kept walk (networkReach), no database query.
   * A person with no connection yet gets zeros, never the network of someone else.
   */
  networkFigure: protectedProcedure.input(accountScope).query(async ({ ctx, input }) => {
    assertAccount(ctx.userId, input);
    return publicFigure(await networkReach(ctx.db, ctx.userId));
  }),

  /** The same figure in the shape older app versions read (`total`, `people`) */
  networkCapabilities: protectedProcedure.query(async ({ ctx }) => {
    const figure = publicFigure(await networkReach(ctx.db, ctx.userId));
    return { total: figure.canHelp, people: figure.people };
  }),
});
