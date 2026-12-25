import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { isCircleListKey, NETWORK_STALE_MS } from './circleLists';
import { currentNavigation, errorCode, isAborted, raiseActionError, wantsNotice } from './errors';
import { getTrpcClient } from './trpc';

/** The profile and the settings are read by almost every screen; an answer this fresh is reused by the next one. */
const ACCOUNT_STALE_MS = 60_000;

/**
 * The start asks for these before the screens mount (lib/startData.ts); the answer is new enough for them. After
 * the start every screen asks again, as for any query without a freshness of its own.
 */
const START_MS = 15_000;
const freshAtStart = () => (performance.now() < START_MS ? START_MS : 0);

/**
 * How long the answers that many screens share are reused, as tRPC procedure paths. Every mutation that changes one
 * of them invalidates it. An imperative `fetch()` or `prefetch()` follows these defaults too: a caller that needs
 * the server's answer of this moment passes `staleTime: 0`.
 */
const STALE_TIMES: Array<[path: string[], staleTime: number | (() => number)]> = [
  // Decided by the server's configuration; another account clears the whole cache
  [['faq', 'isAdmin'], Infinity],
  [['user', 'me'], ACCOUNT_STALE_MS],
  [['settings', 'get'], ACCOUNT_STALE_MS],
  [['connection', 'list'], NETWORK_STALE_MS],
  [['connection', 'graphSlice'], NETWORK_STALE_MS],
  [['connection', 'getCount'], freshAtStart],
  [['invite', 'getByToken'], freshAtStart],
  [['collection', 'askAccess'], freshAtStart],
  [['pending', 'acceptedRecent'], freshAtStart],
  [['moderation', 'myOpenReviews'], freshAtStart],
  [['notification', 'pulse'], freshAtStart],
];

/** The session check ProtectedRoute runs ([['user','me']] in tRPC's query-key shape). */
const ME_KEY = [['user', 'me']];

/**
 * A request was refused because the session ended. An UNAUTHORIZED result only gets this far when the
 * renewal in lib/trpc.ts (sessionLink, one renewal for all callers) was itself refused; a renewal that failed
 * for want of a connection arrives as a network error instead and keeps the session. Let the existing session
 * path decide: refetching `user.me` makes ProtectedRoute see the 401 and send the person to sign in again,
 * back to the same screen afterwards. One check at a time: a refetch already running is joined, not restarted.
 */
function recheckSession(client: QueryClient, error: unknown) {
  if (errorCode(error) !== 'UNAUTHORIZED') return;
  void client.invalidateQueries({ queryKey: ME_KEY }, { cancelRefetch: false });
}

/** The navigation each running mutation started on, so a failure that arrives after the person navigated is not shown. */
const mutationOrigin = new WeakMap<object, number>();

function isMeQuery(key: readonly unknown[]): boolean {
  const path = key[0];
  return Array.isArray(path) && path.join('.') === 'user.me';
}

function createQueryClient(): QueryClient {
  // Mark Circle lists for the next mount without refetching them. Do this before any hook-level success refresh.
  const markCircleListsStale = () => {
    void client.invalidateQueries({ predicate: (query) => isCircleListKey(query.queryKey), refetchType: 'none' });
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      // user.me itself is ProtectedRoute's own signal
      onError: (error, query) => {
        if (!isMeQuery(query.queryKey)) recheckSession(client, error);
      },
    }),
    // The safety net for actions: every failed mutation says "Not saved" at the top of the screen, unless its
    // call site tells the person itself (meta.notifyOnError, lib/errors.ts). A cancelled request is never told.
    // Nothing is refetched here: the message asks the person to refresh, and a call site that knows which data
    // went stale refetches exactly that (the Need page does).
    mutationCache: new MutationCache({
      onMutate: (_variables, mutation) => {
        mutationOrigin.set(mutation, currentNavigation());
      },
      onSuccess: markCircleListsStale,
      onError: (error, _variables, _context, mutation) => {
        markCircleListsStale();
        if (isAborted(error)) return;
        recheckSession(client, error);
        if (!wantsNotice(mutation.meta, error)) return;
        // The screen it was started on is gone: the failure belongs to that screen, not to this one
        raiseActionError(error, mutationOrigin.get(mutation));
      },
    }),
    // networkMode 'always': a request without a network fails at once and says so (the offline screens react to it)
    // instead of waiting paused; a mutation then fails visibly rather than firing later on its own.
    defaultOptions: {
      queries: {
        retry: 1,
        // The one retry waits 1–3 s, spread at random, so clients do not all return in the same second
        retryDelay: () => 1000 + Math.random() * 2000,
        refetchOnWindowFocus: false,
        networkMode: 'always',
      },
      mutations: { networkMode: 'always' },
    },
  });
  for (const [path, staleTime] of STALE_TIMES) client.setQueryDefaults([path], { staleTime });
  return client;
}

/** One client for the page, outside React, so the start-up can use it before the first render. */
export const queryClient = createQueryClient();
export const trpcClient = getTrpcClient();

// Another account signed in, signed out, or a session switched in another tab: nothing the previous account
// read may stay in memory under the new one (lists such as the connections are not keyed by account)
useAuth.subscribe((state, previous) => {
  if (state.userId !== previous.userId) queryClient.clear();
});

