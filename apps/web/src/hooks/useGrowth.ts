import { trpc } from '../lib/trpc';
import { useAuth } from './useAuth';
import { scopedRetry } from './accountScope';
import { NETWORK_POLL_MS, NETWORK_STALE_MS } from '../components/circle/network';

/**
 * How many new people each person of my first handshake brings me, how many have no connection besides me yet, and when
 * "Remind them" is available (growth.firstHandshake). One query for the network screen and People.
 * While it loads there is no number: 0 means "brings nobody new", so it is never shown as a placeholder.
 */
export function useGrowth(enabled = true) {
  const account = useAuth((s) => s.userId);
  const query = trpc.growth.firstHandshake.useQuery(account ? { account } : undefined, {
    enabled: enabled && !!account,
    refetchInterval: NETWORK_POLL_MS,
    staleTime: NETWORK_STALE_MS,
    retry: scopedRetry,
  });
  const byId = new Map<string, number>((query.data?.people ?? []).map((p) => [p.userId, p.newForYou]));
  return { data: query.data ?? null, newForYou: (id: string): number | null => (query.data ? (byId.get(id) ?? null) : null), query };
}
