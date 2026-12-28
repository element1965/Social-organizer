import type { PrismaClient } from '@so/db';
import { NEED_REQUEST_TYPES } from './notify-routing.service.js';

/**
 * Who sees a person's phone and contacts. One rule for everybody, with no switch:
 * - the person themselves and their confirmed acquaintances;
 * - the people notified about a Need of theirs, while it is open;
 * - the author and a participant of the same Need, both ways, also after it is closed (they may still have
 *   something to settle). A withdrawn Participation does not count.
 */
export async function canViewContacts(
  db: PrismaClient,
  viewerUserId: string,
  targetUserId: string,
): Promise<boolean> {
  if (viewerUserId === targetUserId) return true;

  const [userAId, userBId] = [viewerUserId, targetUserId].sort() as [string, string];
  const connection = await db.connection.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
    select: { id: true },
  });
  if (connection) return true;

  const participation = await db.obligation.findFirst({
    where: {
      unsubscribedAt: null,
      OR: [
        { userId: viewerUserId, collection: { creatorId: targetUserId } },
        { userId: targetUserId, collection: { creatorId: viewerUserId } },
      ],
    },
    select: { id: true },
  });
  if (participation) return true;

  const notified = await db.notification.findFirst({
    where: {
      userId: viewerUserId,
      type: { in: [...NEED_REQUEST_TYPES] },
      collection: { creatorId: targetUserId, status: { in: ['ACTIVE', 'BLOCKED'] } },
    },
    select: { id: true },
  });
  return !!notified;
}
