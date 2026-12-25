import { WEB_ROUTES, DEV_WEB_ROUTES, SOS_PREVIEW_PATH } from '@so/shared';
import { NATIVE_AUTH_SCHEME, WEB_APP_HOSTS } from './lib/deployment';
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { trpc, getTrpcClient } from './lib/trpc';
import { TelegramBootstrap } from './components/TelegramBootstrap';
import { ProtectedRoute } from './components/ProtectedRoute';
import { ShakeProvider } from './components/shake/ShakeProvider';
import { NativePushBootstrap } from './components/NativePushBootstrap';
import { AppLoader } from './components/ui2/AppLoader';
import { ProfileRedirect } from './components/ui2/stubs';
import { useAuth } from './hooks/useAuth';
import { afterSignInPath, safeInviteToken, safeMasked, safePath, setPendingInvite, takeSignInRedirect } from './components/onboarding/flow';
import { GetRedirect, RedirectHome, SlugRedirect } from './components/site/redirects';
import { HomeGate, OfflineRouteBoundary, PeopleGate, PersonGate, screenKey } from './components/offline/gates';
import { onRecovery } from './lib/connectivity';
import { authLinkUsed, markAuthLinkUsed } from './lib/usedAuthLinks';
import { currentNavigation, errorCode, isAborted, raiseActionError, wantsNotice } from './lib/errors';
import { ActionErrorHost } from './components/errors/ActionErrorHost';
import { applyLinkLanguage } from './lib/i18n';
import { rememberCampaign } from './lib/campaign';
import { isCircleListKey } from './lib/circleLists';
import { preparedLazy } from './lib/preparedLazy';
import { quietly } from './lib/quietly';
import { Skeleton, SkeletonBar } from './components/ui2/Skeleton';

/** Named-export pages, each its own chunk. */
function lazyPage<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return preparedLazy(() =>
    load()
      .catch(() => load())
      .then((module: M | undefined) => {
        // main.tsx cancels Vite's own error for a missing file, and the import then resolves to nothing. The name
        // is the one OfflineRouteBoundary recognises.
        if (!module) throw Object.assign(new Error(`The code of ${String(name)} did not load`), { name: 'ChunkLoadError' });
        return module[name] as ComponentType;
      }),
  );
}

/**
 * Light stand-in while a route chunk loads. The shell stays put and the screen's place holds grey shapes, the same
 * ones the screens show while their data loads (the Circle: a spinner); public pages cover the viewport.
 */
function RouteFallback({ full = false, home = false }: { full?: boolean; home?: boolean }) {
  const { t } = useTranslation();
  // The full-page fallback is the start-up loader, the same picture as the one in index.html
  if (full) return <AppLoader />;
  // The Circle is a graph, not a list: grey cards would promise another screen
  if (home) {
    return (
      <div className="grid min-h-[40vh] place-items-center" role="status">
        <span className="sr-only">{t('common.loading')}</span>
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-line border-t-care" aria-hidden />
      </div>
    );
  }
  return (
    <div className="px-4 pb-6">
      <div className="flex h-12 items-center justify-center lg:h-16 lg:justify-start" aria-hidden>
        <SkeletonBar className="h-5 w-32" />
      </div>
      <Skeleton variant={['card', 'rows']} className="lg:mx-auto lg:max-w-[680px]" />
    </div>
  );
}

/*
 * The router changes screens inside a React transition, and a transition keeps the old screen, tab bar included,
 * until the code of the new one arrives: on a slow connection a tap seemed to do nothing. A boundary with a key of
 * its own per screen is new to React each time, so its fallback shows at once.
 */
function PublicRoutes() {
  const { pathname } = useLocation();
  return (
    <Suspense key={pathname} fallback={<RouteFallback full />}>
      <Outlet />
    </Suspense>
  );
}

function ShellRoutes() {
  const { pathname } = useLocation();
  return (
    <Suspense key={screenKey(pathname)} fallback={<RouteFallback home={pathname === '/'} />}>
      <OfflineRouteBoundary>
        <Outlet />
      </OfflineRouteBoundary>
    </Suspense>
  );
}

/**
 * Warm the Circle chunk as soon as a session exists, so the signed-in home is ready. The other screens (about
 * 70 KB together, gzipped) follow a little later, the tabs first, so they open without waiting for their code: a
 * screen that has to wait shows its placeholder for 300 ms at least. One at a time, so they hardly slow down what is
 * on screen, and quietly: a file that does not come must not reload the page. Once fetched, the service worker keeps
 * them, so they open without a connection too. A guest gets the sign-in and the pages the footer links to.
 */
function PrefetchScreens() {
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  useEffect(() => {
    let wanted = true;
    if (isAuthenticated) void quietly(CirclePage.prepare).catch(() => undefined);
    const pages = isAuthenticated
      ? [AskPage, AddPage, ProfilePage, PeoplePage, PersonPage, CollectionPage, AccountPage, StakePage, HistoryPage,
        HelpPage, FaqScreen, AssistantPage, SupportChatPage, QrPage, ScanPage]
      : [LoginPage, HowPage, TermsPage, PrivacyPage];
    const prepareInTurn = async () => {
      for (const page of pages) {
        if (!wanted) return;
        await quietly(page.prepare).catch(() => undefined);
      }
    };
    const timer = window.setTimeout(() => {
      const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
      if (!connection?.saveData) void prepareInTurn();
    }, 4000);
    return () => {
      wanted = false;
      window.clearTimeout(timer);
    };
  }, [isAuthenticated]);
  return null;
}

function hasStoredSession(): boolean {
  try {
    return !!localStorage.getItem('accessToken');
  } catch {
    return false;
  }
}

/** Start the guest home alongside the locale on a direct visit. */
const loadLanding = () => import('./pages/LandingPage');
const directGuestHome = window.location.pathname === WEB_ROUTES.HOME
  && !Capacitor.isNativePlatform()
  && !hasStoredSession()
  && !safeInviteToken(new URLSearchParams(window.location.search).get('invite'));
let landingPrefetch = directGuestHome ? loadLanding() : null;
void landingPrefetch?.catch(() => undefined);
const LandingPage = lazyPage(() => {
  const pending = landingPrefetch;
  landingPrefetch = null;
  return pending ?? loadLanding();
}, 'LandingPage');

const AppShell = lazyPage(() => import('./components/ui2/AppShell'), 'AppShell');
const NotFoundPage = lazyPage(() => import('./pages/NotFoundPage'), 'NotFoundPage');
const CirclePage = lazyPage(() => import('./pages/CirclePage'), 'CirclePage');
const LoginPage = lazyPage(() => import('./pages/LoginPage'), 'LoginPage');
const AskPage = lazyPage(() => import('./pages/AskPage'), 'AskPage');
const CollectionPage = lazyPage(() => import('./pages/CollectionPage'), 'CollectionPage');
const InvitePage = lazyPage(() => import('./pages/InvitePage'), 'InvitePage');
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'), 'ProfilePage');
const AccountPage = lazyPage(() => import('./pages/AccountPage'), 'AccountPage');
const StakePage = lazyPage(() => import('./pages/StakePage'), 'StakePage');
const HistoryPage = lazyPage(() => import('./pages/HistoryPage'), 'HistoryPage');
const HelpPage = lazyPage(() => import('./pages/HelpPage'), 'HelpPage');
const PersonPage = lazyPage(() => import('./pages/PersonPage'), 'PersonPage');
const AdminStatsPage = lazyPage(() => import('./pages/AdminStatsPage'), 'AdminStatsPage');
const AllNetworksPage = lazyPage(() => import('./pages/AllNetworksPage'), 'AllNetworksPage');
const AssistantPage = lazyPage(() => import('./pages/AssistantPage'), 'AssistantPage');
const BroadcastScreen = lazyPage(() => import('./pages/BroadcastScreen'), 'BroadcastScreen');
const FaqScreen = lazyPage(() => import('./pages/FaqScreen'), 'FaqScreen');
const IntroPage = lazyPage(() => import('./pages/IntroPage'), 'IntroPage');
const SeedPage = lazyPage(() => import('./pages/SeedPage'), 'SeedPage');
const SosLandingPage = lazyPage(() => import('./pages/SosLandingPage'), 'SosLandingPage');
const SupportChatPage = lazyPage(() => import('./pages/SupportChatPage'), 'SupportChatPage');
const PrivacyPage = lazyPage(() => import('./pages/PrivacyPage'), 'PrivacyPage');
const TermsPage = lazyPage(() => import('./pages/TermsPage'), 'TermsPage');
const DeleteAccountPage = lazyPage(() => import('./pages/DeleteAccountPage'), 'DeleteAccountPage');
const HowPage = lazyPage(() => import('./pages/HowPage'), 'HowPage');
const GroupsPage = lazyPage(() => import('./pages/GroupsPage'), 'GroupsPage');
const PressPage = lazyPage(() => import('./pages/PressPage'), 'PressPage');
const GoogleCallbackPage = lazyPage(() => import('./pages/GoogleCallbackPage'), 'GoogleCallbackPage');
const AppleCallbackPage = lazyPage(() => import('./pages/AppleCallbackPage'), 'AppleCallbackPage');
const TelegramCallbackPage = lazyPage(() => import('./pages/TelegramCallbackPage'), 'TelegramCallbackPage');
const PeoplePage = lazyPage(() => import('./pages/PeoplePage'), 'PeoplePage');
const AddPage = lazyPage(() => import('./pages/AddPage'), 'AddPage');
const QrPage = lazyPage(() => import('./pages/QrPage'), 'QrPage');
const ScanPage = lazyPage(() => import('./pages/ScanPage'), 'ScanPage');

const isNativeApp = Capacitor.isNativePlatform();

const DevUI = import.meta.env.DEV
  ? lazy(() => import('./components/ui2/DevUIPage').then((module) => ({ default: module.DevUIPage })))
  : null;

const ModerationPreview = import.meta.env.DEV
  ? lazy(() => import('./pages/ModerationPreviewPage').then((module) => ({ default: module.ModerationPreviewPage })))
  : null;

/**
 * In-app path for an https App Link / Universal Link on our origin: /invite/<token>, /i/<id> and /sos/<id>, as declared
 * in AndroidManifest.xml and apple-app-site-association. Anything else stays in the browser.
 */
function appLinkPath(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const ours = WEB_APP_HOSTS.includes(host) || host === window.location.hostname.toLowerCase();
  if (!ours || !/^\/(invite|i|sos)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null;
  return url.pathname + url.search;
}

function GoogleAuthDeepLinkHandler() {
  const login = useAuth((s) => s.login);
  const navigate = useNavigate();
  // Deduplicate by exact URL: getLaunchUrl() and the appUrlOpen listener can both
  // deliver the SAME deep link. On iPad getLaunchUrl() keeps returning the auth
  // deep link after navigation, so a full-page reload re-ran this handler on every
  // load. Each auth URL is processed once, then we navigate in-app.
  const processedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isNativeApp) return;

    const handleUrl = (event: { url?: string }) => {
      const url = event?.url;
      if (!url) return;
      // App Links: an https invite link (phone camera, Lens, a messenger) opened the app. Show its page in-app.
      const appPath = appLinkPath(url);
      if (appPath) {
        if (processedRef.current.has(url)) return;
        processedRef.current.add(url);
        navigate(appPath);
        return;
      }
      if (!url.startsWith(`${NATIVE_AUTH_SCHEME}://auth-`)) return;
      if (processedRef.current.has(url)) return;
      processedRef.current.add(url);
      markAuthLinkUsed(url);

      Browser.close().catch(() => {});

      if (!url.startsWith(`${NATIVE_AUTH_SCHEME}://auth-success`)) {
        const errParams = new URLSearchParams(url.split('?')[1] || '');
        const reason = errParams.get('reason');
        // account_exists may carry the masked e-mail ("an•••@gmail.com"); cancelled is a calm notice, not an error
        const masked = reason === 'account_exists' ? safeMasked(errParams.get('m')) : null;
        const known = reason === 'account_exists' || reason === 'cancelled' ? reason : 'failed';
        navigate(`/login?error=${known}${masked ? `&m=${encodeURIComponent(masked)}` : ''}`, { replace: true });
        return;
      }
      try {
        const params = new URLSearchParams(url.split('?')[1] || '');
        const at = params.get('at');
        const rt = params.get('rt');
        const uid = params.get('uid');
        if (at && rt && uid) {
          const pendingInvite = safeInviteToken(params.get('inv'));
          if (pendingInvite) setPendingInvite(pendingInvite);
          const path = afterSignInPath(uid, params.get('isNew') === '1', takeSignInRedirect());
          login(at, rt, uid);
          navigate(path, { replace: true });
        } else {
          navigate('/login', { replace: true });
        }
      } catch {
        navigate('/login', { replace: true });
      }
    };

    CapApp.getLaunchUrl().then((result) => {
      // The launch link outlives a page reload: one already used must not undo a sign-out
      if (result?.url && !authLinkUsed(result.url)) handleUrl({ url: result.url });
    }).catch(() => {});

    const listenerPromise = CapApp.addListener('appUrlOpen', handleUrl);
    return () => { listenerPromise.then(h => h.remove()); };
  }, [login, navigate]);

  return null;
}

/** Guest home is the landing page. A signed-in home is the circle, inside the shell. */
function CampaignAndLanguage() {
  const { search } = useLocation();
  // `?lang=` is applied once per value in a session (lib/linkLanguageOnce.ts): other query changes (a sign-in
  // step) and Back to an old entry keep the language the visitor picked
  useEffect(() => {
    if (!useAuth.getState().isAuthenticated) rememberCampaign(search);
    applyLinkLanguage(search);
  }, [search]);
  return null;
}

function HomeIndex() {
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const [params] = useSearchParams();

  if (!isAuthenticated && isNativeApp) {
    const inviteParam = safeInviteToken(params.get('invite'));
    if (inviteParam) return <Navigate to={`/invite/${inviteParam}`} replace />;
    const redirectParam = safePath(params.get('redirect'));
    return <Navigate to={redirectParam ? `/login?redirect=${encodeURIComponent(redirectParam)}` : '/login'} replace />;
  }

  if (!isAuthenticated) {
    return (
      <Suspense fallback={<RouteFallback full />}>
        <LandingPage />
      </Suspense>
    );
  }
  return (
    <HomeGate>
      <CirclePage />
    </HomeGate>
  );
}

const INVITE_REDIRECT_KEY = 'so.inviteRedirected';
let inviteRedirectClaim: string | null = null;
let inviteRedirectStored = false;

function inviteRedirectSeen(token: string): boolean {
  try {
    return sessionStorage.getItem(INVITE_REDIRECT_KEY) === token;
  } catch {
    return inviteRedirectStored && inviteRedirectClaim === token;
  }
}

/** One redirect per token per tab. A second pass renders the shell instead of looping. */
function InviteRedirect({ token }: { token: string }) {
  useEffect(() => {
    inviteRedirectClaim = token;
    inviteRedirectStored = true;
    try {
      sessionStorage.setItem(INVITE_REDIRECT_KEY, token);
    } catch {
      /* private mode: the module flag above is the record */
    }
  }, [token]);
  return <Navigate to={`/invite/${token}`} replace />;
}

function ShellGate() {
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const location = useLocation();
  const [params] = useSearchParams();

  const inviteParam = safeInviteToken(params.get('invite'));
  if (location.pathname === '/' && inviteParam) {
    return <Navigate to={`/invite/${inviteParam}`} replace />;
  }

  if (!isAuthenticated) {
    if (location.pathname === '/') return <Outlet />;
    const redirectPath = location.pathname + location.search;
    if (isNativeApp) return <Navigate to={`/login?redirect=${encodeURIComponent(redirectPath)}`} replace />;
    return <Navigate to={`/?redirect=${encodeURIComponent(redirectPath)}`} replace />;
  }

  if (location.pathname === '/') {
    const storedInvite = localStorage.getItem('pendingInviteToken');
    const pendingInvite = safeInviteToken(storedInvite);
    if (storedInvite && !pendingInvite) localStorage.removeItem('pendingInviteToken');
    if (pendingInvite) {
      if (inviteRedirectSeen(pendingInvite)) {
        localStorage.removeItem('pendingInviteToken');
      } else {
        inviteRedirectClaim = pendingInvite;
        return <InviteRedirect token={pendingInvite} />;
      }
    }
  }

  return (
    <ProtectedRoute>
      <Suspense fallback={<RouteFallback full />}><AppShell /></Suspense>
    </ProtectedRoute>
  );
}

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
  return client;
}

export function App() {
  const [queryClient] = useState(createQueryClient);
  const [trpcClient] = useState(() => getTrpcClient());

  // Another account signed in, signed out, or a session switched in another tab: nothing the previous account
  // read may stay in memory under the new one (lists such as the connections are not keyed by account)
  useEffect(() => useAuth.subscribe((state, previous) => {
    if (state.userId !== previous.userId) queryClient.clear();
  }), [queryClient]);

  // The connection came back (the browser says so, or the server answers again): refresh what is on screen
  // (spread over a few seconds: after an outage every open app comes back at the same moment)
  useEffect(() => onRecovery(() => {
    window.setTimeout(() => void queryClient.invalidateQueries(), Math.random() * 4000);
  }), [queryClient]);

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <TelegramBootstrap>
          <NativePushBootstrap />
          <GoogleAuthDeepLinkHandler />
          <CampaignAndLanguage />
          <PrefetchScreens />
          <ShakeProvider />
          <Routes>
            <Route path={WEB_ROUTES.WELCOME} element={<RedirectHome />} />
            <Route path={WEB_ROUTES.ARVUT} element={<RedirectHome />} />
            <Route path={WEB_ROUTES.GET} element={<GetRedirect />} />
            <Route path={WEB_ROUTES.DASHBOARD} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.NETWORK} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.NOTIFICATIONS} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.CREATE} element={<Navigate to="/ask" replace />} />
            <Route path={WEB_ROUTES.SETTINGS} element={<Navigate to="/me" replace />} />
            <Route path={WEB_ROUTES.FAQ} element={<Navigate to="/me/help" replace />} />
            <Route path={WEB_ROUTES.ONBOARDING} element={<Navigate to="/intro" replace />} />
            <Route path={WEB_ROUTES.MATCHES} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.SKILLS} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.NEEDS} element={<Navigate to="/" replace />} />
            <Route path={WEB_ROUTES.PROFILE_REDIRECT} element={<ProfileRedirect />} />
            {/* Short personal link orginizer.com/i/<slug> */}
            <Route path={WEB_ROUTES.INVITE_SLUG} element={<SlugRedirect />} />

            <Route element={<PublicRoutes />}>
              <Route path={WEB_ROUTES.LOGIN} element={<LoginPage />} />
              <Route path={WEB_ROUTES.GOOGLE_CALLBACK} element={<GoogleCallbackPage />} />
              <Route path={WEB_ROUTES.APPLE_DONE} element={<AppleCallbackPage />} />
              <Route path={WEB_ROUTES.TELEGRAM_CALLBACK} element={<TelegramCallbackPage />} />
              <Route path={WEB_ROUTES.PRIVACY} element={<PrivacyPage />} />
              <Route path={WEB_ROUTES.TERMS} element={<TermsPage />} />
              <Route path={WEB_ROUTES.DELETE_ACCOUNT} element={<DeleteAccountPage />} />
              <Route path={WEB_ROUTES.INVITE} element={<InvitePage />} />
              <Route path={WEB_ROUTES.SOS} element={<SosLandingPage />} />
              {!import.meta.env.DEV && <Route path={SOS_PREVIEW_PATH} element={<NotFoundPage />} />}
              <Route path={WEB_ROUTES.HOW} element={<HowPage />} />
              <Route path={WEB_ROUTES.GROUPS} element={<GroupsPage />} />
              <Route path={WEB_ROUTES.PRESS} element={<PressPage />} />
              <Route path={WEB_ROUTES.INTRO} element={<ProtectedRoute><IntroPage /></ProtectedRoute>} />
              <Route path={WEB_ROUTES.SEED} element={<ProtectedRoute><SeedPage /></ProtectedRoute>} />
            </Route>

            {DevUI ? (
              <Route
                path={DEV_WEB_ROUTES.DEV_UI}
                element={
                  <Suspense fallback={<RouteFallback full />}>
                    <DevUI />
                  </Suspense>
                }
              />
            ) : null}
            {ModerationPreview ? (
              <Route
                path={DEV_WEB_ROUTES.DEV_MODERATION}
                element={
                  <Suspense fallback={<RouteFallback full />}>
                    <ModerationPreview />
                  </Suspense>
                }
              />
            ) : null}

            <Route element={<ShellGate />}>
              <Route element={<ShellRoutes />}>
                <Route path={WEB_ROUTES.HOME} element={<HomeIndex />} />
                <Route path={WEB_ROUTES.ASK} element={<AskPage />} />
                <Route path={WEB_ROUTES.ADD} element={<AddPage />} />
                <Route path={WEB_ROUTES.ADD_QR} element={<QrPage />} />
                <Route path={WEB_ROUTES.ADD_SCAN} element={<ScanPage />} />
                <Route path={WEB_ROUTES.ME} element={<ProfilePage />} />
                <Route path={WEB_ROUTES.ME_ACCOUNT} element={<AccountPage />} />
                <Route path={WEB_ROUTES.ME_STAKE} element={<StakePage />} />
                <Route path={WEB_ROUTES.ME_HISTORY} element={<HistoryPage />} />
                <Route path={WEB_ROUTES.ME_HELP} element={<HelpPage />} />
                <Route path={WEB_ROUTES.ME_FAQ} element={<FaqScreen />} />
                <Route path={WEB_ROUTES.ME_ASSISTANT} element={<AssistantPage />} />
                <Route path={WEB_ROUTES.ME_BROADCAST} element={<BroadcastScreen />} />
                <Route path={WEB_ROUTES.ME_STATS} element={<AdminStatsPage />} />
                <Route path={WEB_ROUTES.ME_NETWORKS} element={<AllNetworksPage />} />
                <Route path={WEB_ROUTES.ME_SETTINGS} element={<Navigate to="/me" replace />} />
                <Route path={WEB_ROUTES.PEOPLE} element={<PeopleGate><PeoplePage /></PeopleGate>} />
                <Route path={WEB_ROUTES.PEOPLE_RING} element={<PeopleGate><PeoplePage /></PeopleGate>} />
                <Route path={WEB_ROUTES.PERSON} element={<PersonGate><PersonPage /></PersonGate>} />
                <Route path={WEB_ROUTES.COLLECTION} element={<CollectionPage />} />
                <Route path={WEB_ROUTES.SUPPORT} element={<SupportChatPage />} />
              </Route>
            </Route>

            {/* An address the app does not know: say so (in the shell when signed in) instead of a silent redirect */}
            <Route path="*" element={<Suspense fallback={<RouteFallback full />}><NotFoundPage /></Suspense>} />
          </Routes>
          <ActionErrorHost />
          </TelegramBootstrap>
        </BrowserRouter>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
