import type { PrismaClient } from '@so/db';
import { countConnections } from './connection-request.service.js';
import { invalidateGraph } from './graph-cache.service.js';
import { clearSignInData } from './account-deletion.service.js';

interface DeletedAccount { id: string; deletedAt: Date | null; monthlyBudget: number | null }

/** True for an account its owner deleted, false for a working one and for one the bot muted (see below). */
export async function isDeletedByOwner(db: PrismaClient, user: DeletedAccount): Promise<boolean> {
  return !!user.deletedAt && !user.monthlyBudget && (await countConnections(db, user.id)) === 0;
}

/**
 * Bring back an account the Telegram bot muted.
 *
 * Two things set `deletedAt`: the person's own deletion (or the 2-year inactivity cleanup), which always
 * removes every connection and sets the budget to 0 (`deleteUserAccount`), and the bot, which mutes a person it
 * believes blocked it and keeps both (`removeBlockedUser`). So a deleted account that still has connections or a
 * budget was muted by the bot, not by its owner. When that person signs in again, the account comes back instead of
 * answering "Account has been deleted" to every request, which is what pushed a newcomer to create a
 * second account on 11.11.2026.
 *
 * Returns true when the account was restored. Accounts deleted by their owner stay deleted.
 */
export async function restoreMutedAccount(
  db: PrismaClient,
  userId: string,
  profile: { name?: string | null; photoUrl?: string | null } = {},
): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, deletedAt: true, name: true, photoUrl: true, monthlyBudget: true } });
  if (!user?.deletedAt || (await isDeletedByOwner(db, user))) return false;

  const name = profile.name?.trim() || (user.name && user.name !== 'Deleted user' ? user.name : 'User');
  await db.user.update({
    where: { id: userId },
    data: {
      deletedAt: null,
      // Their kept budget counts again; the network's budget sync reads this column
      budgetUpdatedAt: new Date(),
      name,
      ...(profile.photoUrl && !user.photoUrl ? { photoUrl: profile.photoUrl } : {}),
    },
  });
  invalidateGraph([userId]);
  console.log(`[account-restore] restored muted account ${userId} on sign-in`);
  return true;
}

/**
 * A person signs in with an identity that points to this account.
 * - `active`: the account works (or was muted by the bot and is back);
 * - `released`: its owner deleted it. Accounts deleted before their sign-in data was cleared still hold the
 *   identity: it is freed here, and the person starts with a new account, as the deletion screen promises.
 */
export async function returnToAccount(
  db: PrismaClient,
  userId: string,
  profile: { name?: string | null; photoUrl?: string | null } = {},
): Promise<'active' | 'released'> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { deletedAt: true } });
  if (!user?.deletedAt || (await restoreMutedAccount(db, userId, profile))) return 'active';
  await db.$transaction((tx) => clearSignInData(tx, userId));
  return 'released';
}
