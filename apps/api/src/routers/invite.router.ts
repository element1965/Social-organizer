import { WEB_APP_URL, legacySlugInvites } from '../deployment.js';
import { z } from 'zod';
import type { PrismaClient } from '@so/db';
import { randomBytes } from 'crypto';
import { router, publicProcedure, protectedProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { sendPendingNotification } from '../services/notification.service.js';
import { respondToConnectionRequest, lockConnectionPair, openConnectionRequest, assertConnectionSlots, countLiveConnections, isExpiredPending, livePendingWhere, liveInvitationAt } from '../services/connection-request.service.js';
import { sendTelegramMessage, type TgReplyMarkup } from '../services/telegram-bot.service.js';
import { translateWithCache } from '../services/translate.service.js';
import { INVITE_SRC_PARAMS, linkSource, type ConnectionSource } from '@so/shared';
import { hit, HOUR, MINUTE } from '../services/rate-limit.service.js';
import { transactionWithRetry } from '../lib/tx-retry.js';

const INVITE_EXPIRED_MESSAGE = 'INVITE_EXPIRED: This invite has expired';

/** Per-user limits per hour on the invite write paths (in-memory, like the other routers' limits). */
export const INVITE_GENERATE_PER_HOUR = 30;
/** Meeting QR tokens (with ttl) rotate every minute while the QR screen is open: their own, larger bucket */
export const INVITE_QR_PER_HOUR = 240;
export const INVITE_ACCEPT_PER_HOUR = 20;
export const INVITE_ACCEPT_SOS_PER_HOUR = 20;
const INVITE_RATE_LIMITED = 'INVITE_RATE_LIMITED';

function limitPerHour(key: string, max: number): void {
  if (!hit(key, max, HOUR)) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: INVITE_RATE_LIMITED });
}
/** An old reusable personal link after LEGACY_SLUG_INVITES was switched off */
const LEGACY_INVITE_RETIRED = 'INVITE_RETIRED';
/** The person's own one-time link again, after their request through it expired unanswered: ask for a new one */
const INVITE_REQUEST_EXPIRED = 'INVITE_REQUEST_EXPIRED';

/**
 * The person who used a one-time link opens it again: is their request still waiting, did it expire unanswered
 * (still a PENDING row past the TTL, or already deleted by the worker), or was it answered or withdrawn.
 * Called only when the two are not connected.
 */
async function ownReplayState(db: PrismaClient, userId: string, inviterId: string): Promise<'waiting' | 'expired' | 'spent'> {
  const mine = await db.pendingConnection.findUnique({
    where: { fromUserId_toUserId: { fromUserId: userId, toUserId: inviterId } },
    select: { status: true, createdAt: true },
  });
  if (!mine) return 'expired';
  if (mine.status !== 'PENDING') return 'spent';
  return isExpiredPending(mine) ? 'expired' : 'waiting';
}

/** Marks a one-time token as used by this person (a repeat by the same person keeps the first time). */
async function claimInvite(db: PrismaClient, id: string, userId: string, usedAt: Date | null): Promise<void> {
  await db.inviteLink.updateMany({
    where: { id, OR: [{ usedById: null }, { usedById: userId }] },
    data: { usedById: userId, usedAt: usedAt ?? new Date() },
  });
}

async function isConnected(db: PrismaClient, a: string, b: string): Promise<boolean> {
  const [userAId, userBId] = [a, b].sort() as [string, string];
  return !!(await db.connection.findUnique({ where: { userAId_userBId: { userAId, userBId } }, select: { userAId: true } }));
}

export const inviteRouter = router({
  /**
   * A new one-time token. Without ttl: a personal invite link for one person (no expiry); every copy or share
   * in the app takes a new one. With ttl (seconds): a short-lived meeting QR token.
   * Either way, opening it and pressing "We know each other" sends a request the owner confirms.
   */
  generate: protectedProcedure
    .input(z.object({ ttl: z.number().int().min(10).max(24 * 60 * 60).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      if (input?.ttl) limitPerHour('invite-generate-qr:' + ctx.userId, INVITE_QR_PER_HOUR);
      else limitPerHour('invite-generate:' + ctx.userId, INVITE_GENERATE_PER_HOUR);
      const token = randomBytes(16).toString('hex');
      const expiresAt = input?.ttl ? new Date(Date.now() + input.ttl * 1000) : null;
      const invite = await ctx.db.inviteLink.create({
        data: { inviterId: ctx.userId, token, expiresAt },
      });
      return { token: invite.token, id: invite.id, expiresAt: invite.expiresAt };
    }),

  /**
   * The QR owner's screen polls its codes. A claimed code brings the person who scanned it and their request,
   * so the owner can confirm right there; `connected` once confirmed (here or anywhere else).
   */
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
      const people = invites.flatMap(({ usedBy }) => (usedBy && !usedBy.deletedAt ? [usedBy.id] : []));
      const [requests, connections] = people.length
        ? await Promise.all([
          ctx.db.pendingConnection.findMany({
            where: livePendingWhere({ toUserId: ctx.userId, fromUserId: { in: people } }),
            select: { id: true, fromUserId: true },
          }),
          ctx.db.connection.findMany({
            where: { OR: [{ userAId: ctx.userId, userBId: { in: people } }, { userBId: ctx.userId, userAId: { in: people } }] },
            select: { userAId: true, userBId: true },
          }),
        ])
        : [[], []];
      const pendingBy = new Map(requests.map((r) => [r.fromUserId, r.id]));
      const connected = new Set(connections.map((c) => (c.userAId === ctx.userId ? c.userBId : c.userAId)));
      return invites.map(({ id, usedAt, usedBy }) => {
        const person = usedBy && !usedBy.deletedAt ? { id: usedBy.id, name: usedBy.name, photoUrl: usedBy.photoUrl } : null;
        return {
          id,
          claimed: usedAt != null,
          person,
          pendingId: person ? pendingBy.get(person.id) ?? null : null,
          connected: person ? connected.has(person.id) : false,
        };
      });
    }),

  /**
   * "We know each other" on an invite page, or a scanned meeting QR: a request from the current user to the
   * link's owner, who confirms it (first acquaintance needs both). Nothing connects at once.
   * - One-time token (InviteLink): claimed by the first person in the same transaction as their request, so
   *   a failed request (cooldown, 150 limit) leaves it unused. Anyone else gets "already used". Someone who
   *   declined this user before and has since made a new link or a live QR invites them anew: the request goes through.
   * - Meeting QR token: the same, while it lives. Expired: only from the invite page (viaLink), as a
   *   newcomer may take longer than a minute to sign up.
   * - Old reusable personal link (slug or user id): while LEGACY_SLUG_INVITES is on, the same request.
   */
  accept: protectedProcedure
    .input(z.object({
      token: z.string(),
      /** Opened as a link (the guest invite page), not scanned in the app. */
      viaLink: z.boolean().optional(),
      /** `?src=` of the shared address the person came through (funnel only) */
      src: z.enum(INVITE_SRC_PARAMS).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      limitPerHour('invite-accept:' + ctx.userId, INVITE_ACCEPT_PER_HOUR);
      const invite = await ctx.db.inviteLink.findUnique({ where: { token: input.token } });

      let inviterId: string;
      let source: ConnectionSource = linkSource(input.src);

      if (invite) {
        // The same person opening their link again (another device, a repeat after login) is not an error
        if (invite.usedById && invite.usedById !== ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invite already used' });
        }
        if (invite.inviterId === ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot accept own invite' });
        }
        inviterId = invite.inviterId;
        if (invite.expiresAt) {
          source = 'qr';
          if (!invite.usedById && invite.expiresAt.getTime() <= Date.now() && !input.viaLink) {
            throw new TRPCError({ code: 'NOT_FOUND', message: INVITE_EXPIRED_MESSAGE });
          }
        }
      } else {
        // Old reusable link: token = user id or referralSlug
        let user = await ctx.db.user.findUnique({ where: { id: input.token }, select: { id: true } });
        if (!user) user = await ctx.db.user.findUnique({ where: { referralSlug: input.token.toLowerCase() }, select: { id: true } });
        if (!user) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invite not found' });
        if (!legacySlugInvites()) throw new TRPCError({ code: 'NOT_FOUND', message: LEGACY_INVITE_RETIRED });
        if (user.id === ctx.userId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot connect to yourself' });
        }
        inviterId = user.id;
      }

      // A deleted inviter can never answer: tell the newcomer instead of creating a dead request
      const inviter = await ctx.db.user.findUnique({ where: { id: inviterId }, select: { deletedAt: true } });
      if (!inviter || inviter.deletedAt) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'INVITER_DELETED' });
      }

      const [userAId, userBId] = [ctx.userId, inviterId].sort();
      const existingConnection = await ctx.db.connection.findUnique({
        where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
      });
      if (existingConnection) {
        // Already acquainted: the one-time link stays unused for someone else
        return { success: true, alreadyConnected: true, connectedWith: inviterId };
      }

      // My own token again (another device, after sign-in): my request still waits, it expired unanswered
      // (the link is dead for me: ask for a new one), or the token is spent
      if (invite?.usedById === ctx.userId) {
        const replay = await ownReplayState(ctx.db, ctx.userId, inviterId);
        if (replay === 'waiting') return { success: true, pending: true, connectedWith: inviterId };
        throw new TRPCError({ code: 'BAD_REQUEST', message: replay === 'expired' ? INVITE_REQUEST_EXPIRED : 'Invite already used' });
      }

      // The inviter already asked me (a request from their side): pressing "We know each other" confirms it
      const reverse = await ctx.db.pendingConnection.findFirst({
        where: livePendingWhere({ fromUserId: inviterId, toUserId: ctx.userId }),
        select: { id: true },
      });
      if (reverse) {
        if (invite) await claimInvite(ctx.db, invite.id, ctx.userId, invite.usedAt);
        await respondToConnectionRequest(ctx.db, reverse.id, ctx.userId, 'accept');
        return { success: true, alreadyConnected: true, connectedWith: inviterId };
      }

      // Same rules as a direct request: a recent withdrawal waits, the 150 limit is checked now (and again when
      // the inviter confirms). A declined request blocks an old reusable link, not the owner's own token made after the decline
      await assertConnectionSlots(ctx.db, ctx.userId, inviterId);
      const opened = await transactionWithRetry(ctx.db, async (tx) => {
        await lockConnectionPair(tx, ctx.userId, inviterId);
        if (invite) {
          const claimed = await tx.inviteLink.updateMany({
            where: { id: invite.id, OR: [{ usedById: null }, { usedById: ctx.userId }] },
            data: { usedById: ctx.userId, usedAt: invite.usedAt ?? new Date() },
          });
          if (claimed.count === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invite already used' });
        }
        // Two people scanning each other's codes at once: the second one confirms the first one's request
        const crossed = await tx.pendingConnection.findFirst({
          where: livePendingWhere({ fromUserId: inviterId, toUserId: ctx.userId }),
          select: { id: true },
        });
        if (crossed) return { reverseId: crossed.id };
        // The owner's own one-time link or live QR is their new invitation: an earlier expired or declined request does
        // not block it (a replay of my own spent token was answered above)
        return { created: await openConnectionRequest(tx, ctx.userId, inviterId, source, { ownerInvitedAt: liveInvitationAt(invite) }) };
      });
      if (opened.reverseId) {
        await respondToConnectionRequest(ctx.db, opened.reverseId, ctx.userId, 'accept');
        return { success: true, alreadyConnected: true, connectedWith: inviterId };
      }
      const created = opened.created ?? null;
      // A request already waits (a repeat, another device): no second notification
      if (!created) return { success: true, pending: true, connectedWith: inviterId };

      const applicant = await ctx.db.user.findUnique({
        where: { id: ctx.userId },
        select: { name: true, onboardingCompleted: true, language: true, platformAccounts: { where: { platform: 'TELEGRAM' }, select: { platformId: true } } },
      });
      // An old reusable link was not sent to this person now: the ordinary request notice, not "invitation accepted"
      sendPendingNotification(ctx.db, inviterId, invite ? 'invited' : 'new', applicant?.name || '', undefined, created.id).catch(() => {});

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
              ctaText = `✅ Согласие отправлено. Добавьте ещё ${missing} контакт(ов), чтобы завершить профиль.`;
            } else {
              ctaText = '✅ Согласие отправлено. Завершите профиль, чтобы начать.';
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
            // Not a channel the person picked: a blocked bot must not remove them
            await sendTelegramMessage(tgAccount.platformId, text, markup, { keepOnBlocked: true });
          })().catch(() => {});
        }
      }

      return { success: true, pending: true, connectedWith: inviterId };
    }),

  /**
   * Opening a Need's link (a one-time Need or a regular one, from the app or the bot's `/start sos_`): a request
   * from the visitor to the Need's author, who confirms it. Source 'need'; the Need is written on the connection
   * when the author confirms. Viewing the Need and declaring an intention do not depend on it.
   * Never throws for a request that cannot be sent (declined before, cooldown, 150 limit): the page only views.
   * A public Need link is a direct path: someone who declined the visitor is not asked again from here.
   */
  acceptSos: protectedProcedure
    .input(z.object({ collectionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      limitPerHour('invite-accept-sos:' + ctx.userId, INVITE_ACCEPT_SOS_PER_HOUR);
      const collection = await ctx.db.collection.findUnique({
        where: { id: input.collectionId },
        select: { id: true, creatorId: true, status: true, creator: { select: { deletedAt: true } } },
      });
      if (!collection) throw new TRPCError({ code: 'NOT_FOUND', message: 'Collection not found' });

      const creatorId = collection.creatorId;
      const result = (state: 'own' | 'connected' | 'pending' | 'sent' | 'unavailable') => ({
        success: true,
        state,
        alreadyConnected: state === 'own' || state === 'connected',
        pending: state === 'pending' || state === 'sent',
        connectedWith: creatorId,
        /** Kept for older app builds: nothing connects on this path any more */
        firstConnection: false,
      });
      if (creatorId === ctx.userId) return result('own');

      const [userAId, userBId] = [ctx.userId, creatorId].sort();
      const existing = await ctx.db.connection.findUnique({
        where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } },
      });
      if (existing) return result('connected');
      if (collection.creator.deletedAt || collection.status !== 'ACTIVE') return result('unavailable');

      const reverse = await ctx.db.pendingConnection.findFirst({
        where: livePendingWhere({
          OR: [{ fromUserId: ctx.userId, toUserId: creatorId }, { fromUserId: creatorId, toUserId: ctx.userId }],
        }),
        select: { id: true },
      });
      if (reverse) return result('pending');

      let created: { id: string } | null;
      try {
        await assertConnectionSlots(ctx.db, ctx.userId, creatorId);
        created = await openConnectionRequest(ctx.db, ctx.userId, creatorId, 'need', { viaCollectionId: collection.id });
      } catch (err) {
        if (err instanceof TRPCError) return result('unavailable');
        throw err;
      }
      if (!created) return result('pending');

      const applicant = await ctx.db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
      sendPendingNotification(ctx.db, creatorId, 'invited', applicant?.name || '', undefined, created.id).catch(() => {});
      return result('sent');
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
          INSERT INTO invite_open_days (day, source, count) VALUES ((now() AT TIME ZONE 'UTC')::date, ${source}, 1)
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
      // Same number as the inviter's 1st-handshake list: deleted accounts are not counted
      const getNetworkCount = (userId: string) => countLiveConnections(ctx.db, userId);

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
        // The current user used this link: where their request stands now, so a reopened link shows it at once
        const own = ctx.userId && invite.usedById === ctx.userId
          ? ((await isConnected(ctx.db, ctx.userId, invite.inviterId)) ? ('connected' as const) : await ownReplayState(ctx.db, ctx.userId, invite.inviterId))
          : null;
        // Only what the page needs: another person's id is never sent, only that someone else used it
        return {
          id: invite.id,
          token: invite.token,
          inviterId: invite.inviterId,
          usedById: invite.usedById ? (invite.usedById === ctx.userId ? invite.usedById : 'someone-else') : null,
          // The current user used it and their request expired unanswered: the link is dead for them too
          requestExpired: own === 'expired',
          // My request through this link still waits, or the inviter confirmed it (null: not mine, or spent)
          ownState: own === 'connected' || own === 'waiting' ? own : null,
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
      if (user && !legacySlugInvites()) throw new TRPCError({ code: 'NOT_FOUND', message: LEGACY_INVITE_RETIRED });
      if (user?.deletedAt) throw new TRPCError({ code: 'NOT_FOUND', message: 'INVITER_DELETED' });
      if (user) {
        return {
          id: `permanent-${user.id}`,
          token: input.token,
          inviterId: user.id,
          usedById: null,
          requestExpired: false,
          ownState: null,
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
