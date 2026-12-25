import { createTRPCQueryUtils } from '@trpc/react-query';
import { scopedRetry } from '../hooks/accountScope';
import { useAuth } from '../hooks/useAuth';
import { queryClient, trpcClient } from './queryClient';

/**
 * Asks for the Circle's first data before React mounts, for a stored session on the home page. The inputs are the
 * ones the screens use (each line names its hook), so they find these answers, or join the running requests, in
 * place of asking again (lib/queryClient.ts says for how long an answer is reused). The usual client sends them:
 * it renews the session and handles a refusal as for any request. A failure is quiet here; the screen asks again.
 */
export function prefetchCircle() {
  const account = useAuth.getState().userId;
  if (!account) return;
  const utils = createTRPCQueryUtils({ queryClient, client: trpcClient });
  const scoped = { retry: scopedRetry };

  // A request of its own: the shell waits for it (ProtectedRoute), and a batch is as slow as its slowest query
  void utils.user.me.prefetch();
  // The batch link sends in a timer, so these go into the next batch
  window.setTimeout(() => {
    void utils.connection.graphSlice.prefetch(); // useGraphSync, useCircleNetwork
    void utils.connection.list.prefetch(); // useGraphSync, useCircleNetwork
    void utils.connection.getCount.prefetch(); // useCircleNetwork
    void utils.stats.networkFigure.prefetch({ account }, scoped); // useNetworkFigure
    void utils.collection.askAccess.prefetch({ account }, scoped); // useAskAccess
    void utils.growth.firstHandshake.prefetch({ account }, scoped); // useGrowth
    void utils.notification.list.prefetch({ limit: 100, includeWaiting: true }); // useEvents
    void utils.notification.attention.prefetch(); // useCircleAttention
    void utils.notification.pulse.prefetch(undefined, { retry: false }); // usePulse
    void utils.pending.incoming.prefetch(); // useEvents
    void utils.pending.myPending.prefetch(); // useEvents
    void utils.pending.acceptedRecent.prefetch(); // useAcceptedRecent
    void utils.collection.myParticipating.prefetch(); // useEvents
    void utils.collection.myActive.prefetch(); // useEvents
    void utils.milestone.list.prefetch(); // useEvents
    void utils.moderation.myOpenReviews.prefetch(undefined, { retry: false }); // ReviewFeedRows
  }, 0);
}
