import { z } from 'zod';
import { router, protectedProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { sendPendingNotification } from '../services/notification.service.js';
import { cooldownUntil, countLiveConnections, expiredCooldownUntil, isExpiredPending, livePendingWhere, openConnectionRequest, respondToConnectionRequest } from '../services/connection-request.service.js';
import { syncMilestones } from '../services/milestone.service.js';
import { hit, HOUR } from '../services/rate-limit.service.js';

export { REQUEST_COOLDOWN_MS } from '../services/connection-request.service.js';

export const ACCEPTED_RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const DIRECT_REQUESTS_PER_HOUR = 30;
/** A confirmation seen in this visit stays in the feed a little longer, so it does not vanish under the eye */
export const SEEN_GRACE_MS = 30 * 60 * 1000;

export const pendingRouter = router({
  incoming: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db.pendingConnection.findMany({
      where: livePendingWhere({ toUserId: ctx.userId }),
      include: { fromUser: { select: { id: true, name: true, photoUrl: true, createdAt: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }),

  myPending: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db.pendingConnection.findMany({
      where: livePendingWhere({ fromUserId: ctx.userId }),
      include: { toUser: { select: { id: true, name: true, photoUrl: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }),

  /**
   * First acquaintance for the current user: the latest request they sent (normally to whoever invited them)
   * and its exact state. Drives the "Acquaintance" card after sign-in.
   */
  introStatus: protectedProcedure.query(async ({ ctx }) => {
    const [pending, connectionCount] = await Promise.all([
      ctx.db.pendingConnection.findFirst({
        where: { fromUserId: ctx.userId },
        orderBy: { createdAt: 'desc' },
        include: { toUser: { select: { id: true, name: true, photoUrl: true, deletedAt: true } } },
      }),
      countLiveConnections(ctx.db, ctx.userId),
    ]);
    if (!pending) return { state: 'none' as const, person: null, connectionCount };

    const person = { id: pending.toUser.id, name: pending.toUser.name, photoUrl: pending.toUser.photoUrl };
    const [userAId, userBId] = [ctx.userId, pending.toUserId].sort();
    const connected = await ctx.db.connection.findUnique({
      where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
    });
    if (connected) {
      await syncMilestones(ctx.db, ctx.userId, { silent: true });
      return { state: 'connected' as const, person, connectionCount };
    }
    if (pending.toUser.deletedAt) return { state: 'personDeleted' as const, person, connectionCount };
    // Past 24 hours an unanswered request is gone: nothing to wait for
    if (isExpiredPending(pending)) return { state: 'none' as const, person: null, connectionCount };
    if (pending.status === 'PENDING') return { state: 'waiting' as const, person, connectionCount };
    if (pending.status === 'REJECTED') return { state: 'declined' as const, person, connectionCount };
    return { state: 'none' as const, person: null, connectionCount };
  }),

  /**
   * My requests the other person confirmed in the last 7 days: the in-app "X confirmed the acquaintance"
   * for the person who asked. Telegram / push may not reach them (no Start in the bot, no subscription),
   * so the app itself has to say it. Seen and dismissed are kept on the server, so the row says it once
   * across all devices: a seen row stays only for the current visit (SEEN_GRACE_MS), a dismissed one is gone.
   */
  acceptedRecent: protectedProcedure.query(async ({ ctx }) => {
    const now = Date.now();
    const rows = await ctx.db.pendingConnection.findMany({
      where: {
        fromUserId: ctx.userId,
        status: 'ACCEPTED',
        resolvedAt: { gte: new Date(now - ACCEPTED_RECENT_MS) },
        requesterDismissedAt: null,
        OR: [{ requesterSeenAt: null }, { requesterSeenAt: { gte: new Date(now - SEEN_GRACE_MS) } }],
        toUser: { deletedAt: null },
      },
      include: { toUser: { select: { id: true, name: true, photoUrl: true } } },
      orderBy: { resolvedAt: 'desc' },
      take: 20,
    });
    return rows.map((r) => ({ id: r.id, at: r.resolvedAt!, person: r.toUser, seen: r.requesterSeenAt != null }));
  }),

  /** The Circle showed these confirmations: they stop counting in the badge, on every device. */
  markAcceptedSeen: protectedProcedure
    .input(z.object({ ids: z.array(z.string()).max(50) }))
    .mutation(async ({ ctx, input }) => {
      if (!input.ids.length) return { count: 0 };
      const res = await ctx.db.pendingConnection.updateMany({
        where: { id: { in: input.ids }, fromUserId: ctx.userId, status: 'ACCEPTED', requesterSeenAt: null },
        data: { requesterSeenAt: new Date() },
      });
      return { count: res.count };
    }),

  /** One tap on the row: it has said what it had to say and leaves the feed, on every device. */
  dismissAccepted: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      await ctx.db.pendingConnection.updateMany({
        where: { id: input.id, fromUserId: ctx.userId, status: 'ACCEPTED' },
        data: { requesterDismissedAt: now },
      });
      await ctx.db.pendingConnection.updateMany({
        where: { id: input.id, fromUserId: ctx.userId, status: 'ACCEPTED', requesterSeenAt: null },
        data: { requesterSeenAt: now },
      });
      return { success: true };
    }),

  incomingCount: protectedProcedure.query(async ({ ctx }) => {
    const count = await ctx.db.pendingConnection.count({
      where: livePendingWhere({ toUserId: ctx.userId }),
    });
    return { count };
  }),

  accept: protectedProcedure
    .input(z.object({ pendingId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const res = await respondToConnectionRequest(ctx.db, input.pendingId, ctx.userId, 'accept');
      return { success: true, outcome: res.outcome };
    }),

  sendDirectRequest: protectedProcedure
    .input(z.object({
      targetUserId: z.string(),
      /** From a person's page, or from "You may know each other" (funnel only) */
      source: z.enum(['direct', 'suggest']).default('direct'),
    }))
    .mutation(async ({ ctx, input }) => {
      if (input.targetUserId === ctx.userId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot send request to yourself' });
      }
      // The cooldowns are per pair; this one stops a request, with a notice, to everybody within reach
      if (!hit(`direct-request:${ctx.userId}`, DIRECT_REQUESTS_PER_HOUR, HOUR)) {
        throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many requests, try again later' });
      }

      const [userAId, userBId] = [ctx.userId, input.targetUserId].sort();
      const existingConnection = await ctx.db.connection.findUnique({
        where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
      });
      if (existingConnection) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Already connected' });
      }

      const existingPending = await ctx.db.pendingConnection.findFirst({
        where: livePendingWhere({
          OR: [
            { fromUserId: ctx.userId, toUserId: input.targetUserId },
            { fromUserId: input.targetUserId, toUserId: ctx.userId },
          ],
        }),
      });

      // If reverse pending exists (target already sent request to me) — sending back counts as consent
      if (existingPending && existingPending.fromUserId === input.targetUserId) {
        await respondToConnectionRequest(ctx.db, existingPending.id, ctx.userId, 'accept');
        return { success: true, autoConnected: true };
      }

      if (existingPending) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Request already pending' });
      }

      // Declined, cooling down after a withdrawal, or a parallel request first: the shared rules decide
      const created = await openConnectionRequest(ctx.db, ctx.userId, input.targetUserId, input.source);
      if (!created) throw new TRPCError({ code: 'CONFLICT', message: 'Request already pending' });

      const [sender, senderTgContact] = await Promise.all([
        ctx.db.user.findUnique({
          where: { id: ctx.userId },
          select: { name: true },
        }),
        ctx.db.userContact.findUnique({
          where: { userId_type: { userId: ctx.userId, type: 'telegram' } },
          select: { value: true },
        }),
      ]);
      sendPendingNotification(ctx.db, input.targetUserId, 'new', sender?.name || '', senderTgContact?.value || undefined, created.id).catch(() => {});

      return { success: true };
    }),

  directStatus: protectedProcedure
    .input(z.object({ targetUserId: z.string() }))
    .query(async ({ ctx, input }) => {
      const pending = await ctx.db.pendingConnection.findFirst({
        where: {
          OR: [
            { fromUserId: ctx.userId, toUserId: input.targetUserId },
            { fromUserId: input.targetUserId, toUserId: ctx.userId },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!pending) return { status: 'none' as const, retryAt: null, mine: false };
      if (isExpiredPending(pending)) {
        // My request expired unanswered: a new one from here waits out EXPIRED_REQUEST_COOLDOWN_DAYS
        const until = pending.fromUserId === ctx.userId ? expiredCooldownUntil(pending) : 0;
        return until > Date.now()
          ? { status: 'expired' as const, retryAt: new Date(until).toISOString(), mine: true }
          : { status: 'none' as const, retryAt: null, mine: false };
      }
      // After the current user withdrew a request: when a new one can be sent (null once the cooldown is over)
      const until = pending.status === 'CANCELLED' && pending.fromUserId === ctx.userId ? cooldownUntil(pending.resolvedAt) : 0;
      return {
        status: pending.status.toLowerCase() as 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired',
        retryAt: until > Date.now() ? new Date(until).toISOString() : null,
        /** The row is the current user's own request (so 'rejected' means the other person declined it) */
        mine: pending.fromUserId === ctx.userId,
      };
    }),

  /**
   * Withdraws the current user's own unanswered request to a person. The row is kept as CANCELLED:
   * a new request to the same person is possible only after REQUEST_COOLDOWN_MS.
   */
  cancel: protectedProcedure
    .input(z.object({ targetUserId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const res = await ctx.db.pendingConnection.updateMany({
        where: livePendingWhere({ fromUserId: ctx.userId, toUserId: input.targetUserId }),
        data: { status: 'CANCELLED', resolvedAt: now },
      });
      return { cancelled: res.count > 0, retryAt: new Date(cooldownUntil(now)).toISOString() };
    }),

  reject: protectedProcedure
    .input(z.object({ pendingId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const res = await respondToConnectionRequest(ctx.db, input.pendingId, ctx.userId, 'reject');
      return { success: true, outcome: res.outcome };
    }),
});
