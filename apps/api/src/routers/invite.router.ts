import { WEB_APP_URL } from '../deployment.js';
import { z } from 'zod';
import { randomBytes } from 'crypto';
import { router, publicProcedure, protectedProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { sendPendingNotification } from '../services/notification.service.js';
import { scanMatchesForUser } from '../services/match-notification.service.js';
import { respondToConnectionRequest, createConnectionWithinLimit, connectInPersonWithPairLocked, lockConnectionPair, openConnectionRequest, assertConnectionSlots } from '../services/connection-request.service.js';
import { sendTelegramMessage, type TgReplyMarkup } from '../services/telegram-bot.service.js';
import { syncMilestonesForPair } from '../services/milestone.service.js';
import { translateWithCache } from '../services/translate.service.js';
import { INVITE_SRC_PARAMS, linkSource } from '@so/shared';
import { hit, MINUTE } from '../services/rate-limit.service.js';
import { transactionWithRetry } from '../lib/tx-retry.js';
import { lockNeed } from '../services/collection-state.js';

const INVITE_EXPIRED_MESSAGE = 'INVITE_EXPIRED: This invite has expired';

export const inviteRouter = router({
  /**
   * Without ttl: the usual single-use link (no expiry), exactly as before.
   * With ttl (seconds): a short-lived in-person token (live QR). Accepting it connects both people
   * immediately, with no pending confirmation: meeting in person is the first handshake.
   */
  generate: protectedProcedure
    .input(z.object({ ttl: z.number().int().min(10).max(24 * 60 * 60).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const token = randomBytes(16).toString('hex');
      const expiresAt = input?.ttl ? new Date(Date.now() + input.ttl * 1000) : null;
      const invite = await ctx.db.inviteLink.create({
        data: { inviterId: ctx.userId, token, expiresAt },
      });
      return { token: invite.token, id: invite.id, expiresAt: invite.expiresAt };
    }),

  liveClaims: protectedProcedure
    .input(z.object({ inviteIds: z.array(z.string().min(1).max(64)).min(1).max(60) }))
    .query(async ({ ctx, input }) => {
      // Keep recently expired codes in the poll so a claim already in its transaction can settle.
      const settledBefore = new Date(Date.now() - 30_000);
      const invites = await ctx.db.inviteLink.findMany({
        where: {
          inviterId: ctx.userId,
          id: { in: input.inviteIds },
          expiresAt: { not: null },
          OR: [{ usedAt: { not: null } }, { expiresAt: { lt: settledBefore } }],
        },
        select: {
          id: true,
          usedAt: true,
          usedBy: { select: { id: true, name: true, photoUrl: true, deletedAt: true } },
        },
      });
      return invites.map(({ id, usedAt, usedBy }) => ({
        id,
        claimed: usedAt != null,
        person: usedBy && !usedBy.deletedAt ? { id: usedBy.id, name: usedBy.name, photoUrl: usedBy.photoUrl } : null,
      }));
    }),

  accept: protectedProcedure
    .input(z.object({
      token: z.string(),
      /**
       * Opened as a link (the guest invite page), not scanned in the app. A live QR that expired while a
       * newcomer was signing up then becomes an ordinary request to the inviter instead of a dead link.
       */
      viaLink: z.boolean().optional(),
      /** `?src=` of the shared address the person came through (funnel only) */
      src: z.enum(INVITE_SRC_PARAMS).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      console.log('[invite.accept] userId:', ctx.userId, 'token:', input.token.slice(0, 8) + '...');

      // Try single-use invite token first
      const invite = await ctx.db.inviteLink.findUnique({
        where: { token: input.token },
      });

      let inviterId: string;
      let inPerson = false;

      if (invite) {
        // The same person opening their link again (another device, a repeat after login) is not an error
        if (invite.usedById && invite.usedById !== ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invite already used' });
        }
        if (invite.inviterId === ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot accept own invite' });
        }
        inviterId = invite.inviterId;
        // In-person only while the token is live. A replay of an old token by the person who used it
        // (e.g. after the inviter removed them) becomes an ordinary request the inviter confirms.
        inPerson = invite.expiresAt != null && invite.expiresAt.getTime() > Date.now();

        if (!invite.usedById) {
          if (invite.expiresAt && invite.expiresAt.getTime() <= Date.now()) {
            if (!input.viaLink) throw new TRPCError({ code: 'NOT_FOUND', message: INVITE_EXPIRED_MESSAGE });
            // Too late for an in-person connection: a request the inviter confirms, as with their personal link
            inPerson = false;
          }
          // In-person tokens are claimed later, in the same transaction as the connection
          if (!invite.expiresAt) {
            await ctx.db.inviteLink.updateMany({
              where: { id: invite.id, usedById: null },
              data: { usedById: ctx.userId, usedAt: new Date() },
            });
          }
        }
      } else {
        // Try as permanent link (token = userId), then by referralSlug
        let user = await ctx.db.user.findUnique({ where: { id: input.token } });
        if (!user) {
          user = await ctx.db.user.findUnique({ where: { referralSlug: input.token.toLowerCase() } });
        }
        if (!user) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invite not found' });
        if (user.id === ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot connect to yourself' });
        }
        inviterId = user.id;
      }

      // A deleted inviter can never answer — tell the newcomer instead of creating a dead request
      const inviter = await ctx.db.user.findUnique({ where: { id: inviterId }, select: { deletedAt: true } });
      if (!inviter || inviter.deletedAt) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'INVITER_DELETED' });
      }

      // Check if already connected
      const [userAId, userBId] = [ctx.userId, inviterId].sort();
      const existingConnection = await ctx.db.connection.findUnique({
        where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
      });
      if (existingConnection) {
        console.log('[invite.accept] already connected:', ctx.userId, '<->', inviterId);
        return { success: true, alreadyConnected: true, connectedWith: inviterId };
      }

      // In-person (QR) token: the meeting is the first handshake, so connect right away, no confirmation step
      if (inPerson) {
        // Claim + connection are atomic: if the 150 limit fails, the token stays unused
        await transactionWithRetry(ctx.db, async (tx) => {
          await lockConnectionPair(tx, ctx.userId, inviterId);
          const claimed = await tx.inviteLink.updateMany({
            where: {
              id: invite!.id,
              expiresAt: { gt: new Date() },
              OR: [{ usedById: null }, { usedById: ctx.userId }],
            },
            data: { usedById: ctx.userId, usedAt: invite!.usedAt ?? new Date() },
          });
          if (claimed.count === 0) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invite already used' });
          }
          await connectInPersonWithPairLocked(tx, ctx.userId, inviterId, 'qr');
        });
        await syncMilestonesForPair(ctx.db, ctx.userId, inviterId);
        const scanner = await ctx.db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
        sendPendingNotification(ctx.db, inviterId, 'accepted', scanner?.name || '').catch(() => {});
        scanMatchesForUser(ctx.db, ctx.userId).catch(() => {});
        scanMatchesForUser(ctx.db, inviterId).catch(() => {});
        return { success: true, alreadyConnected: false, connectedWith: inviterId };
      }

      // Check if pending connection already exists in either direction
      const existingPending = await ctx.db.pendingConnection.findFirst({
        where: {
          OR: [
            { fromUserId: ctx.userId, toUserId: inviterId, status: 'PENDING' },
            { fromUserId: inviterId, toUserId: ctx.userId, status: 'PENDING' },
          ],
        },
      });

      // If reverse pending exists (inviter already sent request to me) — auto-connect
      if (existingPending && existingPending.fromUserId === inviterId) {
        await respondToConnectionRequest(ctx.db, existingPending.id, ctx.userId, 'accept');
        console.log('[invite.accept] auto-connected (reverse pending):', ctx.userId, '<->', inviterId);
        return { success: true, alreadyConnected: true, connectedWith: inviterId };
      }

      if (existingPending) {
        return { success: true, pending: true, connectedWith: inviterId };
      }

      // Same rules as a direct request: a declined person is not asked again, a recent withdrawal waits,
      // and an old row makes room for a new one (its own notification). Meeting in person still connects.
      await assertConnectionSlots(ctx.db, ctx.userId, inviterId);
      const created = await openConnectionRequest(ctx.db, ctx.userId, inviterId, linkSource(input.src));
      if (!created) return { success: true, pending: true, connectedWith: inviterId };

      console.log('[invite.accept] pending connection created:', ctx.userId, '->', inviterId);

      // TG notification to link owner (fire-and-forget)
      const applicant = await ctx.db.user.findUnique({
        where: { id: ctx.userId },
        select: { name: true, onboardingCompleted: true, language: true, platformAccounts: { where: { platform: 'TELEGRAM' }, select: { platformId: true } } },
      });
      sendPendingNotification(ctx.db, inviterId, 'new', applicant?.name || '', undefined, created.id).catch(() => {});

      // Immediate CTA: if user hasn't completed onboarding, send TG message (fire-and-forget)
      if (applicant && !applicant.onboardingCompleted) {
        const tgAccount = applicant.platformAccounts[0];
        if (tgAccount) {
          const userLang = applicant.language || 'en';

          (async () => {
            const contactCount = await ctx.db.userContact.count({ where: { userId: ctx.userId } });
            const missing = Math.max(0, 2 - contactCount);
            let ctaText: string;
            if (missing > 0) {
              ctaText = `✅ Приглашение принято! Добавьте ещё ${missing} контакт(ов), чтобы завершить профиль.`;
            } else {
              ctaText = '✅ Приглашение принято! Завершите профиль, чтобы начать.';
            }
            const ctaBtnText = 'Открыть приложение';

            let text = ctaText;
            let btnText = ctaBtnText;
            if (userLang !== 'ru') {
              try {
                [text, btnText] = await Promise.all([
                  translateWithCache(ctaText, userLang),
                  translateWithCache(ctaBtnText, userLang),
                ]);
              } catch { /* keep Russian */ }
            }
            const markup: TgReplyMarkup = {
              inline_keyboard: [[{ text: `📱 ${btnText}`, web_app: { url: WEB_APP_URL } }]],
            };
            await sendTelegramMessage(tgAccount.platformId, text, markup);
          })().catch(() => {});
        }
      }

      return { success: true, pending: true, connectedWith: inviterId };
    }),

  acceptSos: protectedProcedure
    .input(z.object({ collectionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const collection = await ctx.db.collection.findUnique({
        where: { id: input.collectionId },
        select: { id: true, creatorId: true },
      });
      if (!collection) throw new TRPCError({ code: 'NOT_FOUND', message: 'Collection not found' });

      const creatorId = collection.creatorId;
      if (creatorId === ctx.userId) {
        return { success: true, alreadyConnected: true, connectedWith: creatorId, firstConnection: false };
      }

      const [userAId, userBId] = [ctx.userId, creatorId].sort();
      const existing = await ctx.db.connection.findUnique({
        where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
      });
      if (existing) {
        return { success: true, alreadyConnected: true, connectedWith: creatorId, firstConnection: false };
      }

      // Create direct connection (SOS bypasses pending approval, but not the 150 limit).
      // viaCollectionId is written only on this create, never on an existing friendship.
      const outcome = await transactionWithRetry(ctx.db, async (tx) => {
        const need = await lockNeed(tx, collection.id);
        if (need.status !== 'ACTIVE') {
          // Another accept may have connected this pair before the Need closed.
          if (await tx.connection.findUnique({
            where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
          })) return 'exists';
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Collection is not active' });
        }
        const created = await createConnectionWithinLimit(tx, ctx.userId, creatorId, {
          viaCollectionId: collection.id,
          source: 'need',
        });
        if (created !== 'created') return created;
        await tx.pendingConnection.updateMany({
          where: {
            OR: [
              { fromUserId: ctx.userId, toUserId: creatorId },
              { fromUserId: creatorId, toUserId: ctx.userId },
            ],
            status: 'PENDING',
          },
          data: { status: 'ACCEPTED', resolvedAt: new Date() },
        });
        return created;
      });
      if (outcome !== 'created') {
        return { success: true, alreadyConnected: true, connectedWith: creatorId, firstConnection: false };
      }

      const earned = await syncMilestonesForPair(ctx.db, ctx.userId, creatorId);
      const firstConnection = earned.some((m) => m.kind === 'FIRST_CONNECTION' && m.relatedUserId === creatorId);

      const applicant = await ctx.db.user.findUnique({
        where: { id: ctx.userId },
        select: { name: true },
      });
      sendPendingNotification(ctx.db, creatorId, 'accepted', applicant?.name || '').catch(() => {});
      scanMatchesForUser(ctx.db, ctx.userId).catch(() => {});
      scanMatchesForUser(ctx.db, creatorId).catch(() => {});

      return { success: true, alreadyConnected: false, connectedWith: creatorId, firstConnection };
    }),

  /**
   * A guest opened an invite page: one more in today's count for that source (the top of the admin funnel).
   * Nothing about the person or the link is stored. The page calls it once per browser session; link
   * previews in messengers do not run the page, so they are not counted.
   */
  opened: publicProcedure
    .input(z.object({
      src: z.enum(INVITE_SRC_PARAMS).optional(),
      /** A personal invite page (default) or a public Need page */
      kind: z.enum(['invite', 'need']).optional(),
    }).optional())
    .mutation(async ({ ctx, input }) => {
      if (!hit('invite-opened:' + (ctx.ip ?? 'unknown'), 20, MINUTE)) return { ok: true };
      const source = input?.kind === 'need' ? 'need' : linkSource(input?.src);
      try {
        await ctx.db.$executeRaw`
          INSERT INTO invite_open_days (day, source, count) VALUES (CURRENT_DATE, ${source}, 1)
          ON CONFLICT (day, source) DO UPDATE SET count = invite_open_days.count + 1
        `;
      } catch (err) {
        // A counter must never break the invite page (e.g. the table is not migrated yet)
        console.error('[invite.opened] not counted:', (err as Error).message);
      }
      return { ok: true };
    }),

  getByToken: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ ctx, input }) => {
      const getNetworkCount = async (userId: string) => {
        const [connectionsFrom, connectionsTo] = await Promise.all([
          ctx.db.connection.count({ where: { userAId: userId } }),
          ctx.db.connection.count({ where: { userBId: userId } }),
        ]);
        return connectionsFrom + connectionsTo;
      };

      // Try single-use invite first
      const invite = await ctx.db.inviteLink.findUnique({
        where: { token: input.token },
        include: { inviter: { select: { id: true, name: true, photoUrl: true, deletedAt: true, language: true } } },
      });
      if (invite) {
        if (invite.inviter.deletedAt) throw new TRPCError({ code: 'NOT_FOUND', message: 'INVITER_DELETED' });
        // An expired live QR still shows who invited: signing up takes longer than the code lives, and
        // accepting it from this page sends an ordinary request (accept with viaLink)
        const expired = !!invite.expiresAt && !invite.usedById && invite.expiresAt.getTime() <= Date.now();
        // Only what the page needs: another person's id is never sent, only that someone else used it
        return {
          id: invite.id,
          token: invite.token,
          inviterId: invite.inviterId,
          usedById: invite.usedById ? (invite.usedById === ctx.userId ? invite.usedById : 'someone-else') : null,
          usedAt: invite.usedAt,
          createdAt: invite.createdAt,
          expired,
          inPersonUntil: invite.expiresAt,
          inviter: { id: invite.inviter.id, name: invite.inviter.name, photoUrl: invite.inviter.photoUrl, language: invite.inviter.language },
          networkCount: await getNetworkCount(invite.inviterId),
        };
      }

      // Try as permanent link (token = userId), then by referralSlug
      let user = await ctx.db.user.findUnique({
        where: { id: input.token },
        select: { id: true, name: true, photoUrl: true, deletedAt: true, language: true },
      });
      if (!user) {
        user = await ctx.db.user.findUnique({
          where: { referralSlug: input.token.toLowerCase() },
          select: { id: true, name: true, photoUrl: true, deletedAt: true, language: true },
        });
      }
      if (user?.deletedAt) throw new TRPCError({ code: 'NOT_FOUND', message: 'INVITER_DELETED' });
      if (user) {
        return {
          id: `permanent-${user.id}`,
          token: input.token,
          inviterId: user.id,
          usedById: null,
          usedAt: null,
          createdAt: new Date(),
          inPersonUntil: null,
          inviter: { id: user.id, name: user.name, photoUrl: user.photoUrl, language: user.language },
          networkCount: await getNetworkCount(user.id),
        };
      }

      throw new TRPCError({ code: 'NOT_FOUND' });
    }),
});
