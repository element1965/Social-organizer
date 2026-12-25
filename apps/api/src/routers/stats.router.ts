import { z } from 'zod';
import type { Prisma } from '@so/db';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../trpc.js';
import { ADMIN_IDS, isAdmin } from '../admin.js';
import { findClusters } from '../services/cluster.service.js';
import { networkReach, publicFigure } from '../services/network.service.js';
import { accountScope, assertAccount } from '../services/account-scope.js';
import { funnelReport } from '../services/funnel.service.js';
import { liveConnectionsWhere } from '../services/connection-request.service.js';

export const statsRouter = router({
  profile: protectedProcedure
    .input(z.object({ userId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const targetUserId = input?.userId ?? ctx.userId;
      if (targetUserId !== ctx.userId && !isAdmin(ctx.userId)) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }

      const [
        connectionsCount, collectionsCreated, collectionsActive,
        obligationsGiven,
        collectionsWithHelp, helpedCollections,
      ] = await Promise.all([
        // Same as every count shown beside the 150 limit: deleted accounts are left out
        ctx.db.connection.count({ where: liveConnectionsWhere(targetUserId) }),
        ctx.db.collection.count({ where: { creatorId: targetUserId } }),
        ctx.db.collection.count({ where: { creatorId: targetUserId, status: 'ACTIVE' } }),
        ctx.db.obligation.count({ where: { userId: targetUserId } }),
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
        collectionsWithHelp,
        collectionsHelped: helpedCollections.length,
      };
    }),

  // Help statistics for dashboard
  help: protectedProcedure.query(async ({ ctx }) => {
    const total = (where: Prisma.ObligationWhereInput) => ctx.db.obligation.aggregate({ where, _count: { _all: true }, _sum: { amount: true } });
    // Participation this person reported, and Participation in their own Needs
    const [given, received] = await Promise.all([
      total({ userId: ctx.userId }),
      total({ collection: { creatorId: ctx.userId } }),
    ]);
    return {
      given: { count: given._count._all, totalAmount: Math.round(given._sum.amount ?? 0) },
      received: { count: received._count._all, totalAmount: Math.round(received._sum.amount ?? 0) },
    };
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
});
