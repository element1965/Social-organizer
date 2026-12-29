import { z } from 'zod';
import { router, protectedProcedure } from '../trpc.js';
import { MILESTONES, recordMissing } from '../services/milestone.service.js';
import { directConnectionCount } from '../lib/request-memo.js';

const kindSchema = z.enum(MILESTONES);

export const milestoneRouter = router({
  /** The milestones of the current user, reached or not, with the current number of direct connections. */
  list: protectedProcedure.query(async ({ ctx }) => {
    const readRows = () => ctx.db.userMilestone.findMany({ where: { userId: ctx.userId } });
    const directCount = directConnectionCount(ctx);
    const [stored, current] = await Promise.all([readRows(), directCount]);
    // Catch up from stored facts (old accounts, a missed sync, a network that grew through other people)
    const { found } = await recordMissing(ctx.db, ctx.userId, stored, { restored: true });
    const rows = found ? await readRows() : stored;

    // The related person is shown only while they are still a direct connection and the account exists:
    // a removed connection or a deleted account reveals nothing (the date and the fact stay).
    const relatedIds = rows.map((r) => r.relatedUserId).filter((id): id is string => !!id);
    const visible = relatedIds.length
      ? await ctx.db.connection.findMany({
          where: {
            OR: relatedIds.flatMap((id) => [
              { userAId: ctx.userId, userBId: id },
              { userAId: id, userBId: ctx.userId },
            ]),
          },
          select: {
            userA: { select: { id: true, name: true, photoUrl: true, deletedAt: true } },
            userB: { select: { id: true, name: true, photoUrl: true, deletedAt: true } },
          },
        })
      : [];
    const people = new Map<string, { id: string; name: string; photoUrl: string | null }>();
    for (const c of visible) {
      const other = c.userA.id === ctx.userId ? c.userB : c.userA;
      if (!other.deletedAt) people.set(other.id, { id: other.id, name: other.name, photoUrl: other.photoUrl });
    }

    return {
      current,
      items: MILESTONES.map((kind) => {
        const row = rows.find((r) => r.kind === kind);
        return {
          kind,
          achievedAt: row?.achievedAt ?? null,
          seen: row ? row.seenAt != null : true,
          person: row?.relatedUserId ? people.get(row.relatedUserId) ?? null : null,
        };
      }),
    };
  }),

  /** The short confirmation was shown (or closed) — never show it again, on any device. */
  markSeen: protectedProcedure
    // NEED_UNLOCKED: a tab on an older build may still close its sheet
    .input(z.object({ kind: kindSchema.or(z.literal('NEED_UNLOCKED')) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.userMilestone.updateMany({
        where: { userId: ctx.userId, kind: input.kind, seenAt: null },
        data: { seenAt: new Date() },
      });
      return { ok: true };
    }),
});
