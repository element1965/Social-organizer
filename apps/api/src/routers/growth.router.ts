import { router, protectedProcedure } from '../trpc.js';
import { accountScope, assertAccount } from '../services/account-scope.js';
import { growthSummary, remindQuietPeople } from '../services/network-growth.service.js';

/**
 * The «Сеть» tab's growth block: how many new people each person of my first handshake brings me, how many
 * bring nobody yet, and "Remind them" (network-growth.service).
 */
export const growthRouter = router({
  firstHandshake: protectedProcedure.input(accountScope).query(async ({ ctx, input }) => {
    assertAccount(ctx.userId, input);
    return growthSummary(ctx.db, ctx.userId);
  }),

  remind: protectedProcedure.mutation(async ({ ctx }) => remindQuietPeople(ctx.db, ctx.userId)),
});
