import { TRPCError } from '@trpc/server';
import type { PrismaClient } from '@so/db';
import { sendPendingNotification } from './notification.service.js';
import { liveInvitationAt, livePendingWhere, lockConnectionPair, openConnectionRequest } from './connection-request.service.js';
import { transactionWithRetry } from '../lib/tx-retry.js';
import { legacySlugInvites } from '../deployment.js';

/**
 * Resolve an invite token to the inviter's userId.
 * Mirrors invite.accept resolution: single-use InviteLink → userId → referralSlug.
 */
async function resolveInviterId(
  db: PrismaClient, token: string,
): Promise<{ inviterId: string; inviteId?: string; invitedAt?: Date | null } | null> {
  const invite = await db.inviteLink.findUnique({ where: { token }, select: { id: true, inviterId: true, usedById: true, createdAt: true, expiresAt: true } });
  if (invite) {
    // A used one-time token is spent, also for the person who used it: their request through it was already
    // made (invite.accept answers such a replay itself), and a declined sender must not reopen it with /start
    if (invite.usedById) return null;
    return { inviterId: invite.inviterId, inviteId: invite.id, invitedAt: liveInvitationAt(invite) };
  }
  if (!legacySlugInvites()) return null;
  const byId = await db.user.findUnique({ where: { id: token }, select: { id: true } });
  if (byId) return { inviterId: byId.id };
  const bySlug = await db.user.findUnique({
    where: { referralSlug: token.toLowerCase() },
    select: { id: true },
  });
  return bySlug ? { inviterId: bySlug.id } : null;
}

/**
 * Server-side safety net for lost invite deep links.
 *
 * The bot records the invite token on /start (BotStart.inviteToken), but the mini app
 * can lose it before invite.accept runs: the web_app page fails to load (DNS/network),
 * the user reopens the app via the bot menu button without start_param, or opens it
 * later from a plain "Open" button. In all those cases the user registers with no
 * connection to the inviter and ends up as a disconnected cluster in the graph.
 *
 * Called on every Telegram login: if a tracked invite token exists for this chat,
 * create the same PENDING connection the normal invite flow creates, then consume
 * the token. Idempotent — safe to race with InvitePage's invite.accept. A database error
 * leaves the token for the next sign-in.
 */
export async function applyBotStartInvite(
  db: PrismaClient,
  userId: string,
  chatId: string,
): Promise<void> {
  const botStart = await db.botStart.findUnique({ where: { chatId } });
  const token = botStart?.inviteToken;
  if (!token) return;

  await requestByToken(db, userId, token);
  // Consumed so it is not re-applied on every login (a newer token from another /start stays)
  await db.botStart.updateMany({ where: { chatId, inviteToken: token }, data: { inviteToken: null } });
}

/** The request to the inviter of this token, unless one is not due. Throws only on an error worth another try. */
async function requestByToken(db: PrismaClient, userId: string, token: string): Promise<void> {
  const resolved = await resolveInviterId(db, token);
  if (!resolved || resolved.inviterId === userId) return;
  const { inviterId, inviteId, invitedAt } = resolved;

  const [userAId, userBId] = [userId, inviterId].sort() as [string, string];
  const connected = await db.connection.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
  });
  if (connected) return;

  const pending = await db.pendingConnection.findFirst({
    where: livePendingWhere({
      OR: [
        { fromUserId: userId, toUserId: inviterId },
        { fromUserId: inviterId, toUserId: userId },
      ],
    }),
  });
  if (pending) return;

  // A deleted inviter can never answer: no dead request
  const inviter = await db.user.findUnique({ where: { id: inviterId }, select: { deletedAt: true } });
  if (!inviter || inviter.deletedAt) return;

  // As in invite.accept: under the pair lock, a one-time token is claimed in the same transaction as the
  // request, so the invite page racing this login sees both or neither, and a refused request (declined
  // before, cooldown) leaves the token unused
  const created = await transactionWithRetry(db, async (tx) => {
    await lockConnectionPair(tx, userId, inviterId);
    if (inviteId) {
      const claimed = await tx.inviteLink.updateMany({
        where: { id: inviteId, OR: [{ usedById: null }, { usedById: userId }] },
        data: { usedById: userId, usedAt: new Date() },
      });
      if (claimed.count === 0) return null;
    }
    // The inviter's own unused one-time link is their new invitation (an earlier expired or declined request does
    // not block it); an old reusable link is a direct path
    return openConnectionRequest(tx, userId, inviterId, 'bot', { ownerInvitedAt: invitedAt ?? null });
  }).catch((err) => {
    // The rules refused the request: final
    if (err instanceof TRPCError) return null;
    throw err;
  });
  if (!created) return;

  console.log('[invite-fallback] pending connection created from botStart:', userId, '->', inviterId);

  const applicant = await db.user.findUnique({ where: { id: userId }, select: { name: true } });
  // An old reusable link was not sent to this person now: the ordinary request notice
  sendPendingNotification(db, inviterId, inviteId ? 'invited' : 'new', applicant?.name || '', undefined, created.id).catch((err) => {
    console.error('[invite-fallback] pending notification failed:', err);
  });
}

/**
 * One-shot startup backfill: users who pressed /start with an invite token, registered,
 * but never got connected (mini app lost the token). Tokens are consumed on apply,
 * so repeated runs scan an ever-shrinking set.
 */
export async function backfillBotStartInvites(db: PrismaClient): Promise<void> {
  const botStarts = await db.botStart.findMany({
    where: { inviteToken: { not: null } },
    select: { chatId: true },
  });
  let applied = 0;
  for (const bs of botStarts) {
    const account = await db.platformAccount.findUnique({
      where: { platform_platformId: { platform: 'TELEGRAM', platformId: bs.chatId } },
      select: { userId: true },
    });
    if (!account) continue; // never registered — reminder worker handles them
    await applyBotStartInvite(db, account.userId, bs.chatId).catch((err) => {
      console.error('[invite-fallback] backfill failed for chat', bs.chatId, err);
    });
    applied++;
  }
  console.log(`[invite-fallback] backfill done: ${applied}/${botStarts.length} tracked invites applied to registered users`);
}
