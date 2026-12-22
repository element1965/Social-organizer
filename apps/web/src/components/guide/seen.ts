import { useCallback, useEffect, useMemo, useRef } from 'react';
import { trpc } from '../../lib/trpc';
import { useAuth } from '../../hooks/useAuth';
import type { GuideRoute } from './steps';

const COLUMN = { start: 'guideStartSeenAt', joined: 'guideJoinedSeenAt' } as const;
const localKey = (userId: string, route: GuideRoute) => `so.guideSeen:${route}:${userId}`;

function seenHere(userId: string | null, route: GuideRoute): boolean {
  try {
    return !!userId && localStorage.getItem(localKey(userId, route)) === '1';
  } catch {
    return false;
  }
}

/**
 * Which routes this account has finished or skipped (kept on the server, users.guide*SeenAt), or null until the
 * account is loaded. A server that does not know the guide yet answers without the fields: nothing starts then.
 */
export function useGuideSeen(): { start: boolean; joined: boolean } | null {
  const userId = useAuth((s) => s.userId);
  const me = trpc.user.me.useQuery();
  const data = me.data;
  return useMemo(() => {
    if (!data) return null;
    return {
      start: data[COLUMN.start] !== null || seenHere(userId, 'start'),
      joined: data[COLUMN.joined] !== null || seenHere(userId, 'joined'),
    };
  }, [data, userId]);
}

/**
 * A save that failed (no connection) is sent again the next time the app opens, so the guide never comes back because
 * of it on another device. Belongs in the gate: with the last route seen, nothing else of the guide is loaded.
 */
export function useResendGuideSeen(): void {
  const userId = useAuth((s) => s.userId);
  const { mutate: send } = trpc.user.markGuideSeen.useMutation({ meta: { notifyOnError: false }, retry: 2 });
  const me = trpc.user.me.useQuery();
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!me.data || !userId || done.current === userId) return;
    done.current = userId;
    for (const route of ['start', 'joined'] as const) {
      if (me.data[COLUMN[route]] === null && seenHere(userId, route)) send({ route });
    }
  }, [me.data, userId, send]);
}

/** Records a route as seen: at once in memory and on this device, then on the server (see useResendGuideSeen). */
export function useMarkGuideSeen(): (route: GuideRoute) => void {
  const userId = useAuth((s) => s.userId);
  const utils = trpc.useUtils();
  const mark = trpc.user.markGuideSeen.useMutation({ meta: { notifyOnError: false }, retry: 2 });
  const send = mark.mutate;

  return useCallback((route) => {
    try {
      if (userId) localStorage.setItem(localKey(userId, route), '1');
    } catch {
      /* storage blocked: the server's record is enough */
    }
    utils.user.me.setData(undefined, (old) => (old ? { ...old, [COLUMN[route]]: old[COLUMN[route]] ?? new Date().toISOString() } : old));
    send({ route });
  }, [userId, utils, send]);
}
