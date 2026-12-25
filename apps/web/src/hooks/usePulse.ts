import { useEffect, useRef } from 'react';
import { trpc } from '../lib/trpc';
import { useOffline } from '../lib/connectivity';
import { useAuth } from './useAuth';
import { refreshNetwork } from '../lib/refreshNetwork';

/** The shortest interval any of the replaced timers had (incoming requests). */
export const PULSE_MS = 20_000;
/**
 * A safety net: every list is re-read this often whatever the pulse says. It catches what no stamp stands
 * for (a milestone reached through other people's connections, a changed name or photo in a list) and
 * keeps the lists alive if the pulse itself keeps failing. In a hidden tab it waits until the person comes back.
 */
export const SAFETY_MS = 5 * 60_000;

type Utils = ReturnType<typeof trpc.useUtils>;

/** The lists the pulse can re-read. */
const LISTS = {
  notifications: (u: Utils) => u.notification.list.invalidate(),
  unread: (u: Utils) => u.notification.unreadCount.invalidate(),
  attention: (u: Utils) => u.notification.attention.invalidate(),
  incoming: (u: Utils) => u.pending.incoming.invalidate(),
  incomingCount: (u: Utils) => u.pending.incomingCount.invalidate(),
  outgoing: (u: Utils) => u.pending.myPending.invalidate(),
  accepted: (u: Utils) => u.pending.acceptedRecent.invalidate(),
  mine: (u: Utils) => u.collection.myActive.invalidate(),
  participating: (u: Utils) => u.collection.myParticipating.invalidate(),
  milestones: (u: Utils) => u.milestone.list.invalidate(),
  reviews: (u: Utils) => u.moderation.myOpenReviews.invalidate(),
  connectionCount: (u: Utils) => u.connection.getCount.invalidate(),
  // Everything derived from the person's own connections (a request confirmed in the bot, a join on another
  // device): the one shared refresh, the same as after a connection made in this app (lists, graph, network
  // figure, network stats, request gate, milestones). Not part of the safety net: those queries poll on their own.
  network: (u: Utils) => refreshNetwork(u),
} satisfies Record<string, (u: Utils) => Promise<unknown>>;

type List = keyof typeof LISTS;

/**
 * Which lists each group of the pulse stands for. Invalidation refetches the lists on screen and marks the
 * others stale, so they are read again when a screen mounts them.
 */
const DEPENDENTS: Record<string, List[]> = {
  notifications: ['notifications', 'unread', 'attention'],
  incoming: ['incoming', 'incomingCount', 'attention'],
  outgoing: ['outgoing'],
  accepted: ['accepted'],
  mine: ['mine'],
  // Joining a Need ends its request in the badge, and the notices carry my own pledge on it
  participating: ['participating', 'attention', 'notifications'],
  milestones: ['milestones'],
  reviews: ['reviews'],
  // A change in the person's own connections: the shared network refresh (lists, graph, figure, stats, gate,
  // the connection count the Circle watches to announce a join, and the milestones that carry the same number).
  connections: ['network'],
};

/**
 * One light "what changed" poll for the whole signed-in app (notification.pulse), in place of a timer per list.
 * The first answer only seeds the memory; after that every group that differs from the previous answer re-reads
 * exactly the lists that depend on it (each list once). The lists still load on mount and after mutations as
 * before. A failed poll changes nothing here: connectivity is judged by the shared fetch (lib/trpc.ts) as for
 * any query, and the next tick simply tries again. Offline it rests: the connectivity check asks the server
 * itself, and everything is re-read when the connection is back (onRecovery in App.tsx).
 */
export function usePulse() {
  const userId = useAuth((s) => s.userId);
  const utils = trpc.useUtils();
  const offline = useOffline();
  const pulse = trpc.notification.pulse.useQuery(undefined, {
    enabled: !!userId,
    refetchInterval: offline ? false : PULSE_MS,
    retry: false,
  });
  const last = useRef<{ userId: string; groups: Record<string, string> } | null>(null);

  useEffect(() => {
    const data = pulse.data as Record<string, unknown> | undefined;
    if (!data || !userId) return;
    const prev = last.current?.userId === userId ? last.current.groups : null;
    const groups: Record<string, string> = {};
    for (const key of Object.keys(DEPENDENTS)) {
      const group = data[key];
      // A group the server could not read this time (null) keeps its previous value: no refetch for it
      groups[key] = group == null ? (prev?.[key] ?? '') : JSON.stringify(group);
    }
    last.current = { userId, groups };
    if (!prev) return;
    const stale = new Set<List>();
    for (const key of Object.keys(DEPENDENTS)) {
      if (prev[key] && groups[key] && prev[key] !== groups[key]) for (const list of DEPENDENTS[key]!) stale.add(list);
    }
    for (const list of stale) void LISTS[list](utils);
  }, [pulse.data, userId, utils]);

  useEffect(() => {
    if (!userId) return;
    let missed = false;
    const refresh = () => {
      missed = document.visibilityState === 'hidden';
      if (missed) return;
      for (const list of Object.keys(LISTS) as List[]) if (list !== 'network') void LISTS[list](utils);
    };
    const onReturn = () => {
      if (missed) refresh();
    };
    const timer = window.setInterval(refresh, SAFETY_MS);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [userId, utils]);
}
