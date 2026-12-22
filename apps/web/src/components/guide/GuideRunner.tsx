import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { hideBackButton, isTelegramWebApp, showBackButton } from '@so/tg-adapter';
import { trpc } from '../../lib/trpc';
import { CIRCLE_STALE_MS } from '../../lib/circleLists';
import { useOffline } from '../../lib/connectivity';
import { useAuth } from '../../hooks/useAuth';
import { useNetworkFigure } from '../../hooks/useNetworkFigure';
import { NETWORK_STALE_MS } from '../circle/network';
import { firstConnectionCount } from '../circle/first-connection';
import { useJoining } from '../circle/joining';
import { useShellMode } from '../ui2/shell-mode';
import { findAnchor, isCovered } from './anchors';
import { GuideOverlay } from './GuideOverlay';
import { isGuideEntry } from './GuideGate';
import { useGuideSeen, useMarkGuideSeen } from './seen';
import { afterMove, hereFrom, indexOfStep, pickRoute, planFor, readProgress, skipMissing, startIndex, type GuideRoute, type StepKey } from './steps';
import { useGuide } from './store';

/** The screen is seen first, then it dims. */
const START_MS = 700;
const RETRY_MS = 500;
/** The graph has just appeared: time for the first connection to come into view. */
const SCENE_MS = 1200;
/** A graph that does not load (no WebGL, no connection) does not hold the guide back for longer than this. */
const SCENE_WAIT_MS = 10_000;
const CLOSE_MS = 280;
/** A Back that follows a tap on the lit element within this time is the app's own (a card that closes itself). */
const OWN_BACK_MS = 700;

const progressKey = (userId: string | null) => `so.guideStep:${userId ?? ''}`;

function saveProgress(userId: string | null, value: string | null) {
  try {
    if (value) sessionStorage.setItem(progressKey(userId), value);
    else sessionStorage.removeItem(progressKey(userId));
  } catch {
    /* storage blocked: a reload starts the route again */
  }
}

function loadProgress(userId: string | null): string | null {
  try {
    return sessionStorage.getItem(progressKey(userId));
  } catch {
    return null;
  }
}

/**
 * Starts the guide when its moment comes, keeps it in step with the screen, and records that it was seen.
 * Loaded only for people who have a route ahead of them or asked for the hints again (GuideGate).
 */
export default function GuideRunner() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const navigation = useNavigationType();
  const phone = useShellMode() === 'tabs';
  const offline = useOffline();
  const userId = useAuth((s) => s.userId);
  const utils = trpc.useUtils();
  const seen = useGuideSeen();
  const markSeen = useMarkGuideSeen();
  const asked = useGuide((s) => s.asked);
  const run = useGuide((s) => s.run);
  const closing = useGuide((s) => s.closing);

  const here = useMemo(() => hereFrom(location.pathname, location.search, phone), [location.pathname, location.search, phone]);
  // A reload in the middle goes on from its screen, which need not be home
  const resumed = useMemo(() => loadProgress(userId) != null, [userId]);
  const wanted = here.path === '/' || run != null || resumed;

  /* ----- what the choice of a route depends on (the queries the Circle reads as well) ----- */

  const connections = trpc.connection.list.useQuery(undefined, { enabled: wanted, staleTime: NETWORK_STALE_MS });
  const incoming = trpc.pending.incoming.useQuery(undefined, { enabled: wanted, staleTime: CIRCLE_STALE_MS });
  const milestones = trpc.milestone.list.useQuery(undefined, { enabled: wanted, staleTime: CIRCLE_STALE_MS });
  const direct = connections.data?.length ?? null;
  const slice = trpc.connection.graphSlice.useQuery(undefined, { enabled: wanted && !!direct, staleTime: NETWORK_STALE_MS });
  const { figure } = useNetworkFigure();

  // The list is newest first: the guide speaks about the first acquaintance
  const first = connections.data?.[connections.data.length - 1];
  const name = first ? first.displayName || first.name : null;
  // "… connects you to all of them" holds only while there is one acquaintance
  const people = direct === 1 ? firstConnectionCount(figure?.people, direct) : null;
  const route = direct == null || !seen ? null : pickRoute({ direct, seen, replay: asked });

  const plan = useMemo(() => (run ? planFor(run.route, { phone, people: people != null }) : []), [run, phone, people]);
  const index = run ? indexOfStep(run.route, plan, run.key) : 0;
  const step = plan[index];

  /* ----- start ----- */

  // Someone waits for an answer: that comes first, and the guide steps aside until it is given
  const asking = (incoming.data ?? []).filter((item) => !run?.known.includes(item.id));
  // The new person's network is on the scene, so the first step has something to show. A replay does not wait for
  // them: in a large network the graph may leave the oldest acquaintance out. Nor does anyone wait for a graph that
  // failed or has settled without that person: until this route is seen, the first-connection sheet stays away too.
  const sceneReady = route !== 'joined' || asked || slice.isError
    || (first != null && (slice.data?.nodes.some((node) => node.id === first.userId) ?? false))
    || (slice.isSuccess && !slice.isFetching);
  // This route takes the place of the first-connection sheet, so it has to know whether that one is still waiting
  const milestonesReady = route !== 'joined' || asked || milestones.isSuccess || milestones.isError;
  const startPlan = useMemo(() => (route ? planFor(route, { phone, people: true }) : []), [route, phone]);
  const saved = route && !asked ? readProgress(loadProgress(userId), route) : null;
  const begin = route ? startIndex(route, startPlan, saved, here) : null;
  const ready = !run && !closing && !offline && route != null && begin != null && incoming.isSuccess && sceneReady && milestonesReady
    && (asked || incoming.data.length === 0);

  const go = useCallback((key: StepKey) => {
    const current = useGuide.getState().run;
    if (!current) return;
    useGuide.setState({ run: { ...current, key } });
    saveProgress(userId, `${current.route}:${key}`);
  }, [userId]);

  const markMilestone = trpc.milestone.markSeen.useMutation({
    meta: { notifyOnError: false },
    onSuccess: () => void utils.milestone.list.invalidate(),
  });

  // The first-connection sheet does not follow this route, also when its milestone is reported only while the route is on
  const sheetWaits = run?.route === 'joined'
    && (milestones.data?.items.some((item) => item.kind === 'FIRST_CONNECTION' && item.achievedAt && !item.seen) ?? false);
  const markFirst = markMilestone.mutate;
  useEffect(() => {
    if (sheetWaits) markFirst({ kind: 'FIRST_CONNECTION' });
  }, [sheetWaits, markFirst]);

  const start = () => {
    if (!route || begin == null) return;
    const key = startPlan[begin]!.key;
    useGuide.setState({ asked: false, run: { route, key, known: asked ? (incoming.data ?? []).map((item) => item.id) : [] } });
    saveProgress(userId, `${route}:${key}`);
    if (route === 'joined') {
      // This route says what the "joining" card says
      useJoining.getState().clear();
    }
    // An entry of its own, so Back closes the guide and leaves the person on the same screen. Not over an open graph
    // layer: its Back button counts the entries itself.
    if (here.layer === 'feed' && !isGuideEntry(location.state)) {
      navigate(location.pathname + location.search, { state: { ...(location.state as object | null), guide: true } });
    }
  };
  // Like every ref here, written after the commit: a render in the background must not reach the timers
  const startRef = useRef(start);
  useLayoutEffect(() => { startRef.current = start; });
  useEffect(() => {
    if (!ready) return;
    const since = Date.now();
    let loading = false;
    let timer = window.setTimeout(function attempt() {
      if (document.querySelector('[data-scene-loading]') && Date.now() - since < SCENE_WAIT_MS) {
        loading = true;
        timer = window.setTimeout(attempt, 200);
      } else if (loading) {
        loading = false;
        timer = window.setTimeout(attempt, SCENE_MS);
      } else if (document.visibilityState === 'visible' && !isCovered()) startRef.current();
      else timer = window.setTimeout(attempt, RETRY_MS);
    }, START_MS);
    return () => window.clearTimeout(timer);
  }, [ready]);

  /* ----- end ----- */

  const shown = useRef(false);
  const ownPop = useRef(false);
  const litTapAt = useRef(0);

  const finish = useCallback(() => {
    const current = useGuide.getState().run;
    if (!current) return;
    markSeen(current.route);
    saveProgress(userId, null);
    useGuide.setState({ run: null, closing: true });
  }, [markSeen, userId]);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => useGuide.setState({ closing: false }), CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);

  /** Skip, Done, Escape: the guide's own history entry goes with it. */
  const leave = useCallback(() => {
    finish();
    if (isGuideEntry(location.state)) navigate(-1);
  }, [finish, location.state, navigate]);

  // The first connection came while the route for an empty network was on: the other route takes over at home
  useEffect(() => {
    if (!run || direct == null) return;
    if (pickRoute({ direct, seen: { start: false, joined: false }, replay: true }) === run.route) return;
    saveProgress(userId, null);
    useGuide.setState({ run: null, closing: true });
  }, [run, direct, userId]);

  /* ----- the screen changed ----- */

  const key = useRef(location.key);
  useLayoutEffect(() => {
    if (key.current === location.key) return;
    key.current = location.key;
    const own = ownPop.current || Date.now() - litTapAt.current < OWN_BACK_MS;
    ownPop.current = false;
    if (!run) return;
    if (navigation === 'POP' && !own && shown.current) {
      // Back steps out of the guide; GuideGate then passes the entry it left behind
      finish();
      return;
    }
    const next = afterMove(plan, index, here, shown.current);
    if (next === 'finished') finish();
    else if (next !== index) go(plan[next]!.key);
  }, [location.key, navigation, run, plan, index, here, finish, go]);

  // Telegram's own Back button, on the home screen only. The open graph layer has one of its own (CirclePage), which
  // leads here as a Back; so do the inner screens (useTelegramBackButton), and the other tabs have none.
  const leaveRef = useRef(leave);
  useLayoutEffect(() => { leaveRef.current = leave; });
  const telegramBack = run != null && here.path === '/' && here.layer === 'feed' && isTelegramWebApp();
  useEffect(() => {
    if (!telegramBack) return;
    const back = () => leaveRef.current();
    showBackButton(back);
    return () => hideBackButton(back);
  }, [telegramBack, location.key]);

  const next = () => {
    const target = plan[index + 1];
    if (!target) {
      leave();
      return;
    }
    go(target.key);
    if (target.fits(here)) return;
    // From the graph or a person's card back to the feed, the way the Circle itself goes back
    const pushed = (location.state as { pushed?: boolean } | null)?.pushed && location.key !== 'default';
    if (pushed) {
      ownPop.current = true;
      navigate(-1);
    } else navigate('/', { replace: true });
  };

  const tapTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(tapTimer.current), [run?.key]);
  const onLitTap = () => {
    litTapAt.current = Date.now();
    if (!step?.afterTapMs) return;
    window.clearTimeout(tapTimer.current);
    tapTimer.current = window.setTimeout(() => nextRef.current(), step.afterTapMs);
  };
  const nextRef = useRef(next);
  useLayoutEffect(() => { nextRef.current = next; });

  const onMissing = (giveUp: boolean) => {
    const found = skipMissing(plan, index, here, (candidate) => findAnchor(candidate.anchors) != null, giveUp);
    if (found === 'finished') leave();
    else if (found != null) go(plan[found]!.key);
  };

  /* ----- the words ----- */

  // The overlay keeps the last step while it fades out
  const [content, setContent] = useState<{ step: NonNullable<typeof step>; route: GuideRoute; at: number; total: number } | null>(null);
  const current = run && step ? { step, route: run.route, at: index + 1, total: plan.length } : closing ? content : null;
  useEffect(() => {
    if (run && step) setContent({ step, route: run.route, at: index + 1, total: plan.length });
  }, [run, step, index, plan.length]);

  if (!current) return null;
  const words = {
    // The name keeps its own direction inside the sentence
    name: `\u2068${name ?? ''}\u2069`,
    people: people == null ? '' : new Intl.NumberFormat(i18n.language).format(people),
  };
  return (
    <GuideOverlay
      step={current.step}
      title={t(`guide.${current.route}.${current.step.key}.title`)}
      text={t(`guide.${current.route}.${current.step.key}.text`, words)}
      at={current.at}
      total={current.total}
      last={current.at === current.total}
      active={run != null && current.step.fits(here) && asking.length === 0}
      closing={closing}
      onNext={next}
      onSkip={leave}
      onLitTap={onLitTap}
      onShown={(on) => { shown.current = on; }}
      onMissing={onMissing}
    />
  );
}
