import type { PrismaClient, Prisma } from '@so/db';
import { TRPCError } from '@trpc/server';
import { MAX_CONNECTIONS, PENDING_REQUEST_TTL_HOURS, type ConnectionSource } from '@so/shared';
import { sendPendingNotification } from './notification.service.js';
import { syncMilestonesForPair } from './milestone.service.js';
import { invalidateGraph } from './graph-cache.service.js';
import { transactionWithRetry } from '../lib/tx-retry.js';

/**
 * One place that answers a connection request (PendingConnection).
 * Used by the app (pending.accept / pending.reject) and the Telegram bot buttons,
 * so every channel changes the same server record.
 *
 * - Only the addressee (toUserId) may answer.
 * - The status flips PENDING → ACCEPTED/REJECTED with a conditional update, so repeats,
 *   double taps and a second device never create a duplicate or a second notification.
 * - Repeating the same answer is a no-op success; the opposite answer after resolution is a conflict.
 * - Accepting checks the 150-connection limit for both people.
 */

export type RequestAction = 'accept' | 'reject';

export type RespondResult = {
  outcome: 'accepted' | 'rejected' | 'alreadyAccepted' | 'alreadyRejected';
  fromUserId: string;
  toUserId: string;
};

/** Error codes the UI and the bot translate into a clear next step. */
export const REQUEST_ERRORS = {
  notFound: 'REQUEST_NOT_FOUND',
  forbidden: 'REQUEST_NOT_YOURS',
  resolved: 'REQUEST_ALREADY_RESOLVED',
  requesterGone: 'REQUESTER_DELETED',
  limitSelf: 'CONNECTION_LIMIT_SELF',
  limitOther: 'CONNECTION_LIMIT_OTHER',
  expired: 'REQUEST_EXPIRED',
  /** The sender's earlier request expired unanswered; a direct path waits EXPIRED_REQUEST_COOLDOWN_DAYS */
  expiredCooldown: 'REQUEST_EXPIRED_COOLDOWN',
} as const;

/** An unconfirmed request is deleted after this long (worker), and every read ignores it before that. */
export const PENDING_REQUEST_TTL_MS = PENDING_REQUEST_TTL_HOURS * 60 * 60 * 1000;

/**
 * After a request expires unanswered, its sender cannot ask the same person again through a direct path
 * (person page, suggestions, an old reusable link, a Need link) for this long. A fresh one-time link or meeting
 * QR from the other person still works: that is their own new invitation. The expired row stays (hidden from
 * every read by livePendingWhere) as the trace, and the worker deletes it once this cooldown is over.
 */
export const EXPIRED_REQUEST_COOLDOWN_DAYS = 7;
export const EXPIRED_REQUEST_COOLDOWN_MS = EXPIRED_REQUEST_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;

/** When the sender of an expired request may ask the same person again through a direct path. */
export function expiredCooldownUntil(row: { createdAt: Date }): number {
  return row.createdAt.getTime() + PENDING_REQUEST_TTL_MS + EXPIRED_REQUEST_COOLDOWN_MS;
}

/** Requests created before this moment have expired. */
export function pendingCutoff(now = Date.now()): Date {
  return new Date(now - PENDING_REQUEST_TTL_MS);
}

/** A waiting request that has not expired: the only kind any screen, badge or answer may see. */
export function livePendingWhere(extra: Prisma.PendingConnectionWhereInput = {}): Prisma.PendingConnectionWhereInput {
  return { ...extra, status: 'PENDING', createdAt: { gt: pendingCutoff() } };
}

export function isExpiredPending(row: { status: string; createdAt: Date }, now = Date.now()): boolean {
  return row.status === 'PENDING' && row.createdAt.getTime() <= now - PENDING_REQUEST_TTL_MS;
}

/**
 * Deletes unconfirmed requests whose expiry cooldown is over (older than PENDING_REQUEST_TTL_MS plus
 * EXPIRED_REQUEST_COOLDOWN_MS). Expired requests leave feeds and badges at once through livePendingWhere; until
 * this deletes them they only hold the cooldown. Run by the pending-expire worker; safe to call any time.
 */
export async function expirePendingRequests(db: PrismaClient, now = Date.now()): Promise<number> {
  const res = await db.pendingConnection.deleteMany({
    where: { status: 'PENDING', createdAt: { lte: pendingCutoff(now - EXPIRED_REQUEST_COOLDOWN_MS) } },
  });
  return res.count;
}

function sortPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The one definition of a confirmed acquaintance (SO-15): a Connection row the user is part of,
 * on either side of the pair. Invite links and pending requests are not acquaintances.
 * Pairs are stored sorted and unique (userAId_userBId), and self-pairs are never created,
 * so the count has no duplicates and never includes the user.
 * Used for the SOS threshold and the account deletion scenario. The 150 limit counts live connections only.
 */
export async function countConnections(db: Db, userId: string): Promise<number> {
  return db.connection.count({ where: { OR: [{ userAId: userId }, { userBId: userId }] } });
}

/** Where-clause for a person's connections whose other side is not a deleted account. */
export function liveConnectionsWhere(userId: string): Prisma.ConnectionWhereInput {
  return {
    OR: [
      { userAId: userId, userB: { deletedAt: null } },
      { userBId: userId, userA: { deletedAt: null } },
    ],
  };
}

/**
 * Connections shown to people: deleted accounts that still hold a connection row (muted by the bot,
 * or removed before deletion started clearing connections) are left out, so every screen shows the
 * same number as the network graph. The 150 limit uses this count too, so a deleted account does not hold a
 * slot forever; the SOS threshold keeps using countConnections.
 */
export async function countLiveConnections(db: Db, userId: string): Promise<number> {
  return db.connection.count({ where: liveConnectionsWhere(userId) });
}

/** Every acceptance locks the sorted user pair before locking any pending request for that pair. */
export async function lockConnectionPair(tx: Prisma.TransactionClient, userAId: string, userBId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id IN (${userAId}, ${userBId}) ORDER BY id FOR UPDATE`;
}

/**
 * Creates the connection inside a transaction and checks the 150 limit for both people atomically:
 * both user rows are locked (in id order, so two transactions can't deadlock), then counted.
 * Two parallel confirmations at 149/150 are serialized and the second one fails; a repeat returns 'exists'.
 */
export async function createConnectionWithinLimit(
  tx: Prisma.TransactionClient,
  actorId: string,
  otherId: string,
  options?: { viaCollectionId?: string; source?: ConnectionSource | string | null },
): Promise<'created' | 'exists'> {
  const [userAId, userBId] = sortPair(actorId, otherId);
  await lockConnectionPair(tx, userAId, userBId);
  return createConnectionWithPairLocked(tx, actorId, otherId, options);
}

async function createConnectionWithPairLocked(
  tx: Prisma.TransactionClient,
  actorId: string,
  otherId: string,
  options?: { viaCollectionId?: string; source?: ConnectionSource | string | null },
): Promise<'created' | 'exists'> {
  if (actorId === otherId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot connect to yourself' });
  const [userAId, userBId] = sortPair(actorId, otherId);
  const existing = await tx.connection.findUnique({ where: { userAId_userBId: { userAId, userBId } } });
  if (existing) return 'exists';
  const [mine, theirs] = await Promise.all([countLiveConnections(tx, actorId), countLiveConnections(tx, otherId)]);
  if (mine >= MAX_CONNECTIONS) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REQUEST_ERRORS.limitSelf });
  }
  if (theirs >= MAX_CONNECTIONS) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REQUEST_ERRORS.limitOther });
  }
  await tx.connection.create({
    data: {
      userAId,
      userBId,
      viaCollectionId: options?.viaCollectionId ?? null,
      source: options?.source ?? null,
    },
  });
  // Still inside the transaction: a reload racing the commit is caught by the cache's signature check
  invalidateGraph([userAId, userBId]);
  return 'created';
}

/**
 * In-person connect (live QR, shake): the meeting is the first handshake, so the connection is created
 * right away within the 150 limit and any pending request between the two people is resolved as accepted.
 * Must run inside a transaction. Returns 'exists' when they were already connected.
 */
export async function connectInPersonTx(
  tx: Prisma.TransactionClient,
  actorId: string,
  otherId: string,
  source: ConnectionSource,
): Promise<'created' | 'exists'> {
  await lockConnectionPair(tx, actorId, otherId);
  return connectInPersonWithPairLocked(tx, actorId, otherId, source);
}

export async function connectInPersonWithPairLocked(
  tx: Prisma.TransactionClient,
  actorId: string,
  otherId: string,
  source: ConnectionSource,
): Promise<'created' | 'exists'> {
  const outcome = await createConnectionWithPairLocked(tx, actorId, otherId, { source });
  await tx.pendingConnection.updateMany({
    where: {
      OR: [
        { fromUserId: actorId, toUserId: otherId },
        { fromUserId: otherId, toUserId: actorId },
      ],
      status: 'PENDING',
    },
    data: { status: 'ACCEPTED', resolvedAt: new Date() },
  });
  return outcome;
}

/** Throws if adding a new connection between the two users would exceed the limit for either of them. */
export async function assertConnectionSlots(db: Db, actorId: string, otherId: string): Promise<void> {
  const [userAId, userBId] = sortPair(actorId, otherId);
  const existing = await db.connection.findUnique({ where: { userAId_userBId: { userAId, userBId } } });
  if (existing) return; // already connected, no new slot is used
  const [mine, theirs] = await Promise.all([countLiveConnections(db, actorId), countLiveConnections(db, otherId)]);
  if (mine >= MAX_CONNECTIONS) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REQUEST_ERRORS.limitSelf });
  }
  if (theirs >= MAX_CONNECTIONS) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: REQUEST_ERRORS.limitOther });
  }
}

export async function respondToConnectionRequest(
  db: PrismaClient,
  pendingId: string,
  actorId: string,
  action: RequestAction,
): Promise<RespondResult> {
  const pending = await db.pendingConnection.findUnique({
    where: { id: pendingId },
    include: { fromUser: { select: { deletedAt: true } } },
  });
  if (!pending) throw new TRPCError({ code: 'NOT_FOUND', message: REQUEST_ERRORS.notFound });
  if (pending.toUserId !== actorId) throw new TRPCError({ code: 'FORBIDDEN', message: REQUEST_ERRORS.forbidden });
  if (isExpiredPending(pending)) {
    // Past 24 hours: answered as gone. The row stays as the sender's cooldown trace (expirePendingRequests).
    throw new TRPCError({ code: 'NOT_FOUND', message: REQUEST_ERRORS.expired });
  }

  const base = { fromUserId: pending.fromUserId, toUserId: pending.toUserId };
  const resolved = (status: string): RespondResult => {
    if (status === 'ACCEPTED' && action === 'accept') return { ...base, outcome: 'alreadyAccepted' };
    if (status === 'REJECTED' && action === 'reject') return { ...base, outcome: 'alreadyRejected' };
    throw new TRPCError({ code: 'CONFLICT', message: REQUEST_ERRORS.resolved });
  };
  if (pending.status !== 'PENDING') return resolved(pending.status);

  if (action === 'accept') {
    if (pending.fromUser.deletedAt) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: REQUEST_ERRORS.requesterGone });
    }
    await assertConnectionSlots(db, pending.toUserId, pending.fromUserId);
  }

  const status = action === 'accept' ? 'ACCEPTED' : 'REJECTED';
  const changed = await transactionWithRetry(db, async (tx) => {
    if (action === 'accept') await lockConnectionPair(tx, pending.fromUserId, pending.toUserId);
    const res = await tx.pendingConnection.updateMany({
      where: { id: pendingId, status: 'PENDING', createdAt: { gt: pendingCutoff() } },
      data: { status, resolvedAt: new Date() },
    });
    if (res.count === 0) return false;
    if (action === 'accept') {
      // Limit is re-checked under row locks; a failure rolls back the status change too
      // The connection keeps the way the request came in
      await createConnectionWithPairLocked(tx, pending.toUserId, pending.fromUserId, {
        source: pending.source,
        // A request from a Need page: the Need is recorded on the connection the author confirms
        viaCollectionId: pending.viaCollectionId ?? undefined,
      });
      // Both pressed "connect" at once: the crossed request is answered by the same connection
      await tx.pendingConnection.updateMany({
        where: { fromUserId: pending.toUserId, toUserId: pending.fromUserId, status: 'PENDING' },
        data: { status: 'ACCEPTED', resolvedAt: new Date() },
      });
    }
    return true;
  });

  if (!changed) {
    // Someone (another device, the bot) answered first — report the stored state.
    const fresh = await db.pendingConnection.findUnique({ where: { id: pendingId }, select: { status: true } });
    return resolved(fresh?.status ?? 'PENDING');
  }

  if (action === 'accept') await syncMilestonesForPair(db, pending.fromUserId, pending.toUserId);

  const actor = await db.user.findUnique({ where: { id: actorId }, select: { name: true } });
  sendPendingNotification(db, pending.fromUserId, action === 'accept' ? 'accepted' : 'rejected', actor?.name || '', undefined, pending.id).catch(() => {});

  return { ...base, outcome: action === 'accept' ? 'accepted' : 'rejected' };
}

/** How long a withdrawn request blocks a new one to the same person. */
export const REQUEST_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * When a one-time invitation counts as its owner's new invitation: its creation time, or null for none and for a
 * meeting QR past its expiry (an old photographed code is a direct path, not a new invitation).
 */
export function liveInvitationAt(invite: { createdAt: Date; expiresAt: Date | null } | null | undefined): Date | null {
  if (!invite) return null;
  if (invite.expiresAt && invite.expiresAt.getTime() <= Date.now()) return null;
  return invite.createdAt;
}

export function cooldownUntil(resolvedAt: Date | null): number {
  return resolvedAt ? resolvedAt.getTime() + REQUEST_COOLDOWN_MS : 0;
}

/**
 * Opens a new request from one person to another, by the same rules on every path (direct request,
 * personal link, the bot's lost-link fallback). The caller has already checked that the two are not
 * connected and that no request between them is waiting.
 *
 * - An earlier request the person declined: not asked again by a direct path (SO-45, one notice per request),
 *   CONFLICT, unless `ownerInvitedAt` is later than the decline: the person who declined has since made a new
 *   one-time link or meeting QR (a link made before the decline does not count). They still confirm it.
 * - An earlier request withdrawn less than a day ago: TOO_MANY_REQUESTS, against send/withdraw loops.
 * - An earlier request that expired unanswered: TOO_MANY_REQUESTS for EXPIRED_REQUEST_COOLDOWN_DAYS, unless
 *   `ownerInvitedAt` (the other person's live one-time link or meeting QR).
 * - Any other earlier row (withdrawn long ago, accepted and the connection removed since) makes room for a
 *   new row, so the request gets a new id and with it its own notification and a fresh place in the feed.
 *
 * Returns the new row, or null when a parallel call created it first (that call sends the notification).
 */
export async function openConnectionRequest(
  db: PrismaClient | Prisma.TransactionClient,
  fromUserId: string,
  toUserId: string,
  source: ConnectionSource,
  options?: {
    viaCollectionId?: string;
    /**
     * Creation time of the other person's own one-time link or live meeting QR this request answers (their new
     * invitation). It lifts the expired-request cooldown; it lifts a decline only when made after the decline.
     * Null for a public Need link, an old reusable link or an expired QR: those are direct paths.
     */
    ownerInvitedAt?: Date | null;
  },
): Promise<{ id: string } | null> {
  const previous = await db.pendingConnection.findUnique({
    where: { fromUserId_toUserId: { fromUserId, toUserId } },
  });
  if (previous?.status === 'PENDING' && !isExpiredPending(previous)) return null;
  // The sender's earlier request expired unanswered: no new one by a direct path until the cooldown is over
  const ownerInvitedAt = options?.ownerInvitedAt ?? null;
  if (previous?.status === 'PENDING' && !ownerInvitedAt && expiredCooldownUntil(previous) > Date.now()) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: REQUEST_ERRORS.expiredCooldown });
  }
  // Declined: only the other person's own new invitation opens a new request (they confirm it as usual)
  const declinedAt = previous?.resolvedAt ?? previous?.createdAt;
  if (previous?.status === 'REJECTED' && !(ownerInvitedAt && declinedAt && ownerInvitedAt.getTime() >= declinedAt.getTime())) {
    throw new TRPCError({ code: 'CONFLICT', message: 'Request declined' });
  }
  if (previous?.status === 'CANCELLED' && cooldownUntil(previous.resolvedAt) > Date.now()) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'REQUEST_COOLDOWN' });
  }
  if (previous) {
    await db.pendingConnection.deleteMany({ where: { id: previous.id, status: previous.status } });
  }
  try {
    return await db.pendingConnection.create({
      data: { fromUserId, toUserId, source, viaCollectionId: options?.viaCollectionId ?? null, createdAt: new Date() },
      select: { id: true },
    });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === 'P2002') return null;
    throw err;
  }
}
