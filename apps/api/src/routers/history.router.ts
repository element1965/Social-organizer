import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../trpc.js';
import { historyCounts, notificationHistory, participationHistory } from '../services/person-history.service.js';

const page = z.object({ limit: z.number().int().min(1).max(50).default(20), cursor: z.string().max(120).optional() });

/** The two kinds of history on a person's page and on /me/history (person-history.service). */
export const historyRouter = router({
  /** Open to every signed-in person, for anyone. */
  counts: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .query(async ({ ctx, input }) => {
      if (!(await ctx.db.user.count({ where: { id: input.userId } }))) throw new TRPCError({ code: 'NOT_FOUND' });
      return historyCounts(ctx.db, input.userId);
    }),

  /** Open to every signed-in person, for anyone; sums follow the rule of each Need. */
  participations: protectedProcedure
    .input(page.extend({ userId: z.string() }))
    .query(({ ctx, input }) => participationHistory(ctx.db, ctx.userId, input.userId, input)),

  /** The caller's own list. Nobody else can read it, admins included: there is no input for a person. */
  notifications: protectedProcedure
    .input(page)
    .query(({ ctx, input }) => notificationHistory(ctx.db, ctx.userId, input)),
});
