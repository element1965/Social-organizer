import { z } from 'zod';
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
