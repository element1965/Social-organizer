import { LINKING_CODE_TTL_MINUTES } from '@so/shared';
import { claimLinkingCode, findLinkingCode, LinkCodeRateLimitError } from './link-code.service.js';
import { isUniqueViolation, maskEmail } from './identity.service.js';
import { restoreMutedAccount } from './account-restore.service.js';
import { invalidateGraph } from './graph-cache.service.js';
import type { PrismaClient } from '@so/db';
import { livePendingWhere, pendingCutoff } from './connection-request.service.js';

/**
 * What connecting would do:
 * - `attach`: this Telegram has no account yet, it becomes a way to sign in to the account of the code;
 * - `absorb`: this Telegram has an empty account, which goes away, and signs in to the account of the code;
 * - `fold`: the account of the code is the empty one; its ways of signing in move to the Telegram account.
 */
export type TelegramLinkKind = 'attach' | 'absorb' | 'fold';

/** No connections, Needs or Participations: nothing would be lost if the account went away. */
export async function isEmptyAccount(db: PrismaClient, userId: string): Promise<boolean> {
  const [connections, collections, obligations] = await Promise.all([
    db.connection.count({ where: { OR: [{ userAId: userId }, { userBId: userId }] } }),
    db.collection.count({ where: { creatorId: userId } }),
    db.obligation.count({ where: { userId } }),
  ]);
  return connections + collections + obligations === 0;
}

// Margin below the kept account's creation for the moved proof; see mergeEmptyAccountInto
const MOVED_PROOF_MARGIN_MS = 60_000;

/**
 * The `emailVerifiedAt` a proof gets when it moves to the kept account in an authorized merge. The column is
 * also the session cutoff (SEC-1), and every session of the kept account belongs to the person who made the
 * merge, so none may end here: the value is earlier than any token the kept account can hold. Its tokens were
 * issued no earlier than its creation, but `createdAt` comes from the database clock and legacy tokens carry a
 * whole-second `iat`, so the start of the creation second less a minute is used. No session of the kept
 * account can predate that, and the removed account's sessions end with the account itself.
 */
function movedProofDate(provenAt: Date, keptCreatedAt: Date): Date {
  const floor = Math.floor(keptCreatedAt.getTime() / 1000) * 1000 - MOVED_PROOF_MARGIN_MS;
  return new Date(Math.min(provenAt.getTime(), floor));
}

/**
 * Move the sign-in methods of an empty account (Google, Apple, a proven e-mail) and its open invite
 * requests to the account that keeps the person's network, then delete the empty one. Afterwards every
 * method signs in to the same account. A session of the removed account is signed out on its next request.
 */
export async function mergeEmptyAccountInto(db: PrismaClient, emptyId: string, keepId: string): Promise<void> {
  if (emptyId === keepId) return;
  await db.$transaction(async (tx) => {
    const [empty, keep] = await Promise.all([
      tx.user.findUnique({ where: { id: emptyId }, select: { email: true, emailVerifiedAt: true, photoUrl: true } }),
      tx.user.findUnique({ where: { id: keepId }, select: { email: true, emailVerifiedAt: true, photoUrl: true, createdAt: true } }),
    ]);
    if (!empty || !keep) return;

    await tx.platformAccount.updateMany({ where: { userId: emptyId }, data: { userId: keepId } });

    const pending = await tx.pendingConnection.findMany({ where: livePendingWhere({ fromUserId: emptyId }) });
    for (const p of pending) {
      if (p.toUserId === keepId) continue;
      const already = await tx.connection.count({
        where: { OR: [{ userAId: keepId, userBId: p.toUserId }, { userAId: p.toUserId, userBId: keepId }] },
      });
      if (already > 0) continue;
      // An expired trace of the kept account to the same person must not swallow this live request
      await tx.pendingConnection.deleteMany({ where: { fromUserId: keepId, toUserId: p.toUserId, status: 'PENDING', createdAt: { lte: pendingCutoff() } } });
      await tx.pendingConnection.upsert({
        where: { fromUserId_toUserId: { fromUserId: keepId, toUserId: p.toUserId } },
        // The request keeps its own age (24 h expiry) and Need
        create: { fromUserId: keepId, toUserId: p.toUserId, source: p.source, viaCollectionId: p.viaCollectionId, createdAt: p.createdAt },
        update: {},
      });
    }

    // A proven e-mail moves only to an account without one (e-mail is unique)
    const moveEmail = !!empty.email && !!empty.emailVerifiedAt && !keep.email;
    if (moveEmail) await tx.user.update({ where: { id: emptyId }, data: { email: null } });
    await tx.inviteLink.updateMany({ where: { usedById: emptyId }, data: { usedById: null, usedAt: null } });
    await tx.user.delete({ where: { id: emptyId } });
    if (moveEmail || (empty.photoUrl && !keep.photoUrl)) {
      await tx.user.update({
        where: { id: keepId },
        data: {
          // The proof moves with the address, dated before any session of the kept account (movedProofDate). A
          // cutoff the kept account already has is left as it is: moving it earlier would revive sessions it ended
          ...(moveEmail ? {
            email: empty.email,
            ...(keep.emailVerifiedAt ? {} : { emailVerifiedAt: movedProofDate(empty.emailVerifiedAt!, keep.createdAt) }),
          } : {}),
          ...(empty.photoUrl && !keep.photoUrl ? { photoUrl: empty.photoUrl } : {}),
        },
      });
    }
  });
  await restoreMutedAccount(db, keepId);
  invalidateGraph([emptyId, keepId]);
  console.log('[telegram-link] merged empty account', emptyId, 'into', keepId);
}

type LinkStop = 'invalid' | 'conflict' | 'already';

interface LinkPlan {
  kind: TelegramLinkKind;
  /** The account that made the code. */
  targetId: string;
  /** The account this Telegram signs in to now; null when it has none. */
  telegramUserId: string | null;
}

/** Decides from the current state of both accounts. Reads only. */
async function planTelegramLink(db: PrismaClient, targetId: string, platformId: string): Promise<LinkPlan | LinkStop> {
  const target = await db.user.findUnique({ where: { id: targetId }, select: { deletedAt: true } });
  if (!target || target.deletedAt) return 'invalid';

  const existing = await db.platformAccount.findUnique({
    where: { platform_platformId: { platform: 'TELEGRAM', platformId } },
    select: { userId: true },
  });
  if (existing?.userId === targetId) return 'already';

  // The target already has a different Telegram attached — do not replace it silently
  const targetTelegram = await db.platformAccount.count({ where: { userId: targetId, platform: 'TELEGRAM' } });
  if (targetTelegram > 0) return 'conflict';

  if (!existing) return { kind: 'attach', targetId, telegramUserId: null };
  if (await isEmptyAccount(db, existing.userId)) return { kind: 'absorb', targetId, telegramUserId: existing.userId };
  if (await isEmptyAccount(db, targetId)) return { kind: 'fold', targetId, telegramUserId: existing.userId };
  return 'conflict';
}

/** How an account is named to the person who decides: its name and a masked e-mail, or else its ways of signing in. */
async function accountLabel(db: PrismaClient, userId: string): Promise<string> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { name: true, email: true, platformAccounts: { select: { platform: true } } },
  });
  const names: Record<string, string> = { GOOGLE: 'Google', APPLE: 'Apple', TELEGRAM: 'Telegram', FACEBOOK: 'Facebook' };
  const how = user.email ? maskEmail(user.email) : [...new Set(user.platformAccounts.map((a) => names[a.platform]))].join(', ');
  return how ? `${user.name} (${how})` : user.name;
}

/** The Telegram side as the other person sees it: the name and @username of the account it signs in to. */
async function telegramLabel(db: PrismaClient, userId: string): Promise<string> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { name: true, contacts: { where: { type: 'telegram' }, select: { value: true } } },
  });
  const username = user.contacts[0]?.value.replace(/^@/, '');
  return username ? `${user.name} (@${username})` : user.name;
}

async function limitedToNull<T>(run: Promise<T | null>): Promise<T | null> {
  return run.catch((err) => {
    if (err instanceof LinkCodeRateLimitError) return null;
    throw err;
  });
}

export type TelegramLinkQuestion =
  | { state: LinkStop }
  | { state: 'ask'; kind: TelegramLinkKind; account: string };

/**
 * "Connect Telegram" (Settings, the intro) works in steps, and opening the link is not one of them:
 *
 * 1. The signed-in person presses the button: the app makes a 6-digit code and opens the bot with
 *    startapp=link_CODE.
 * 2. The mini app asks here what the link is about and shows it with "Connect" and "Cancel". Nothing is written.
 * 3. "Connect" (agreeTelegramLink). A Telegram without an account is attached right away. When an account would
 *    go away, the answer is only written down.
 * 4. The session that made the code sees the answer and confirms it (finishTelegramLink); the accounts are joined.
 *
 * Both accounts have data: nothing can be joined, 'conflict'.
 */
export async function askTelegramLink(
  db: PrismaClient, code: string, platformId: string, callerKeys: string[],
): Promise<TelegramLinkQuestion> {
  const row = await limitedToNull(findLinkingCode(db, code, callerKeys));
  if (!row) return { state: 'invalid' };
  const plan = await planTelegramLink(db, row.userId, platformId);
  if (typeof plan === 'string') return { state: plan };
  return { state: 'ask', kind: plan.kind, account: await accountLabel(db, plan.targetId) };
}

/** Written over the code when Telegram has agreed: the code is spent, and the row waits for its owner. */
const agreedCode = (kind: TelegramLinkKind, platformId: string) => `tg:${kind}:${platformId}`;
const AGREED_RE = /^tg:(absorb|fold):(\d+)$/;

/**
 * "Connect" pressed in Telegram. `kind` is what the person was shown: if the accounts have changed since,
 * nothing happens.
 */
export async function agreeTelegramLink(
  db: PrismaClient, code: string, platformId: string, initData: string, kind: TelegramLinkKind, callerKeys: string[],
): Promise<'linked' | 'waiting' | LinkStop> {
  const row = await limitedToNull(findLinkingCode(db, code, callerKeys));
  if (!row) return 'invalid';
  const plan = await planTelegramLink(db, row.userId, platformId);
  if (typeof plan === 'string') return plan;
  if (plan.kind !== kind) return 'invalid';

  if (kind === 'attach') {
    // Spent before anything is written (SEC-4): a second redemption running at once gets 'invalid'
    const claimed = await limitedToNull(claimLinkingCode(db, code, callerKeys));
    if (claimed?.id !== row.id) return 'invalid';
    try {
      await db.platformAccount.create({ data: { userId: plan.targetId, platform: 'TELEGRAM', platformId, accessToken: initData } });
    } catch (err) {
      // It got an account of its own a moment ago
      if (isUniqueViolation(err)) return 'invalid';
      throw err;
    }
    console.log('[telegram-link] telegram attached to', plan.targetId);
    return 'linked';
  }

  const { count } = await db.linkingCode.updateMany({
    where: { id: row.id, code, expiresAt: { gt: new Date() } },
    data: { code: agreedCode(kind, platformId), expiresAt: new Date(Date.now() + LINKING_CODE_TTL_MINUTES * 60_000) },
  });
  return count === 1 ? 'waiting' : 'invalid';
}

export type TelegramLinkRequest =
  | { state: 'waiting' | 'gone' }
  | { state: 'confirm'; kind: TelegramLinkKind; telegram: string; account: string };

/** The request as the session that made the code sees it. */
export async function telegramLinkRequest(db: PrismaClient, userId: string, requestId: string): Promise<TelegramLinkRequest> {
  const row = await db.linkingCode.findFirst({ where: { id: requestId, userId, expiresAt: { gt: new Date() } }, select: { code: true } });
  if (!row) return { state: 'gone' };
  const agreed = AGREED_RE.exec(row.code);
  if (!agreed) return { state: 'waiting' };
  const plan = await planTelegramLink(db, userId, agreed[2]!);
  if (typeof plan === 'string' || plan.kind !== agreed[1] || !plan.telegramUserId) return { state: 'gone' };
  return {
    state: 'confirm',
    kind: plan.kind,
    telegram: await telegramLabel(db, plan.telegramUserId),
    account: await accountLabel(db, userId),
  };
}

/** The second answer, from the session that made the code. Returns the account that stays, or null when nothing was done. */
export async function finishTelegramLink(db: PrismaClient, userId: string, requestId: string): Promise<string | null> {
  const row = await db.linkingCode.findFirst({ where: { id: requestId, userId, expiresAt: { gt: new Date() } }, select: { code: true } });
  const agreed = row && AGREED_RE.exec(row.code);
  if (!agreed) return null;
  // Spent before anything is written, as in claimLinkingCode
  const { count } = await db.linkingCode.deleteMany({ where: { id: requestId, userId, code: row.code } });
  if (count !== 1) return null;

  const plan = await planTelegramLink(db, userId, agreed[2]!);
  if (typeof plan === 'string' || plan.kind !== agreed[1] || !plan.telegramUserId) return null;
  const [emptyId, keepId] = plan.kind === 'absorb' ? [plan.telegramUserId, userId] : [userId, plan.telegramUserId];
  await mergeEmptyAccountInto(db, emptyId, keepId);
  return keepId;
}

/** "Cancel" in the session that made the code: the link stops working. */
export async function dropTelegramLink(db: PrismaClient, userId: string, requestId: string): Promise<void> {
  await db.linkingCode.deleteMany({ where: { id: requestId, userId } });
}
