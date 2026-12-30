import { WEB_ROUTES, DEV_WEB_ROUTES, SOS_PREVIEW_PATH } from '@so/shared';
import { NATIVE_AUTH_SCHEME, WEB_APP_HOSTS } from './lib/deployment';
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { isTelegramWebApp } from '@so/tg-adapter';
import { trpc } from './lib/trpc';
import { queryClient, trpcClient } from './lib/queryClient';
import { TelegramBootstrap } from './components/TelegramBootstrap';
import { TelegramLinkConfirm } from './components/TelegramLinkConfirm';
import { ProtectedRoute } from './components/ProtectedRoute';
import { NativePushBootstrap } from './components/NativePushBootstrap';
import { AppLoader } from './components/ui2/AppLoader';
import { ProfileRedirect } from './components/ui2/stubs';
import { useAuth } from './hooks/useAuth';
import { afterSignInPath, safeInviteToken, safeMasked, safePath, setPendingInvite, takeSignInRedirect } from './components/onboarding/flow';
import { GetRedirect, RedirectHome, SlugRedirect } from './components/site/redirects';
import { HomeGate, OfflineRouteBoundary, PeopleGate, PersonGate, screenKey } from './components/offline/gates';
import { isOffline, onRecovery } from './lib/connectivity';
import { authLinkUsed, markAuthLinkUsed } from './lib/usedAuthLinks';
import { ActionErrorHost } from './components/errors/ActionErrorHost';
import { applyLinkLanguage, languageInUse } from './lib/i18n';
import { loadHomeCopy } from './components/home/copy/load';
import { rememberCampaign } from './lib/campaign';
import { countVisit } from './lib/visits';
import { firstScreen } from './lib/firstScreen';
import { preparedLazy } from './lib/preparedLazy';
import { prefetchCircle, takeEarlyInvite } from './lib/startData';
import { whenIdle } from './lib/whenIdle';
import { quietly } from './lib/quietly';
import { LazyNetworkGraph } from './components/circle/graph-part';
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
      // On a slow connection the first screen may still be waiting for its own code
      await firstScreenCode;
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

/**
 * Shaking phones to connect is not part of any first screen, so its code comes when the start is over. Kept in
 * state, not in Suspense: a fallback here would hold back the screen that is about to appear.
 */
function ShakeWhenIdle() {
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const [Shake, setShake] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    if (!isAuthenticated || Shake) return;
    let wanted = true;
    const callOff = whenIdle(() => {
      quietly(() => import('./components/shake/ShakeProvider').then(({ ShakeProvider }) => {
        if (wanted) setShake(() => ShakeProvider);
      })).catch(() => {
        if (wanted) setFailed((times) => times + 1);
      });
      // 2 seconds after the start; when the file did not come, again in 8, 32…
    }, 2000 * 4 ** failed);
    return () => {
      wanted = false;
      callOff();
    };
  }, [isAuthenticated, Shake, failed]);
  return Shake ? <Shake /> : null;
}

// Its words come beside its code, in the reader's language only
const LandingPage = lazyPage(
  () => Promise.all([import('./pages/LandingPage'), loadHomeCopy(languageInUse())]).then(([page]) => page),
  'LandingPage',
);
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

/** Settles when the code of the first screen, the graph included, has come or failed. */
let firstScreenCode: Promise<unknown> = Promise.resolve();

function hasStored(key: string): boolean {
  try {
    return !!localStorage.getItem(key);
  } catch {
    return false;
  }
}

/**
 * Starts loading the code, and for the Circle the data, of the screen this visit opens. Resolves once the screen
 * can be drawn without a fallback; never rejects: what did not load is loaded again by the screen itself, with the
 * usual recovery.
 */
export function prepareFirstScreen(): Promise<unknown> {
  const telegram = isTelegramWebApp();
  const screen = firstScreen({
    pathname: window.location.pathname,
    search: window.location.search,
    session: hasStored('accessToken'),
    pendingInvite: hasStored('pendingInviteToken'),
    native: isNativeApp,
    telegram,
  });
  const parts: Array<Promise<void>> = [];
  let graph: Promise<void> | undefined;
  if (screen === 'landing') parts.push(LandingPage.prepare());
  if (screen === 'invite') {
    // The Mini App signs in first; the page then asks for the account
    if (!telegram) takeEarlyInvite();
    parts.push(InvitePage.prepare());
  }
  if (screen === 'app') {
    // The Mini App signs in again first and may end up in another account, so it asks for no data here
    if (!telegram && !isOffline()) prefetchCircle();
    parts.push(AppShell.prepare(), CirclePage.prepare());
  }
  const loaded = Promise.allSettled(parts);
  // The graph is four times the rest of the Circle and the screen can be shown without it, so on a slow connection
  // it must not share the line with what the screen waits for. Quietly: an empty circle has no graph, and a circle
  // that shows one asks for the file again
  if (screen === 'app') graph = loaded.then(() => quietly(LazyNetworkGraph.prepare));
  firstScreenCode = Promise.allSettled([loaded, graph]);
  // The Mini App's sign-in starts with the first render: nothing may delay it
  return telegram ? Promise.resolve() : loaded;
}

const DevUI = import.meta.env.DEV
  ? lazy(() => import('./components/ui2/DevUIPage').then((module) => ({ default: module.DevUIPage })))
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
  const { pathname, search } = useLocation();
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  // Only guests are counted; signing in on the page ends the visit.
  useEffect(() => (isAuthenticated ? undefined : countVisit(pathname, search)),
    // The query of the first page names the campaign; a later change of it (a sign-in step) is not a new view
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pathname, isAuthenticated]);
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

export function App() {
  // The connection came back (the browser says so, or the server answers again): refresh what is on screen
  // (spread over a few seconds: after an outage every open app comes back at the same moment)
  useEffect(() => onRecovery(() => {
    window.setTimeout(() => void queryClient.invalidateQueries(), Math.random() * 4000);
  }), []);

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <TelegramBootstrap>
          <NativePushBootstrap />
          <GoogleAuthDeepLinkHandler />
          <CampaignAndLanguage />
          <PrefetchScreens />
          <ShakeWhenIdle />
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
          <TelegramLinkConfirm />
          </TelegramBootstrap>
        </BrowserRouter>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
