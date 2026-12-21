import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { hideBackButton, isTelegramWebApp, showBackButton } from '@so/tg-adapter';
import { trpc } from '../lib/trpc';
import { currentNavigation, raiseActionError } from '../lib/errors';
import { cn } from '../lib/utils';
import { useAuth } from '../hooks/useAuth';
import { useGraphAnimation } from '../hooks/useGraphAnimation';
import { useNetworkFigure } from '../hooks/useNetworkFigure';
import { useCircleAttention } from '../hooks/useCircleAttention';
import { useAskAccess } from '../hooks/useAskAccess';
import { MILESTONE_KEYS, useDeclineNeed, useEvents, useNewEvents, type FeedEvent, type MilestoneKind } from '../hooks/useEvents';
import { useBanner } from '../components/ui2/Banner';
import { Button } from '../components/ui2/Button';
import { MainBar } from '../components/ui2/MainBar';
import { Sheet } from '../components/ui2/Sheet';
import { useShellMode } from '../components/ui2/shell-mode';
import { BrandMark } from '../components/ui2/BrandMark';
import { Avatar } from '../components/ui2/Avatar';
import { Chip } from '../components/ui2/Chip';
import { IconBack, IconBell, IconSearch } from '../components/ui2/icons';
import { CircleGraph, type CircleGraphHandle } from '../components/circle/CircleGraph';
import { useCircleStore, type Ring } from '../components/circle/circle-store';
import { AcquaintSheet, type AcquaintRequest } from '../components/circle/AcquaintSheet';
import { EventFeed } from '../components/circle/EventFeed';
import { ReviewFeedRows } from '../components/moderation/ReviewFeedRows';
import { NetStats } from '../components/circle/NetStats';
import { GrowStrip, PathToRequestSheet } from '../components/circle/PathToRequest';
import { PersonCard, type CardPerson } from '../components/circle/PersonCard';
import { HandshakeRows } from '../components/circle/HandshakeRows';
import { useFarRings } from '../components/circle/far-rings';
import { StartCard } from '../components/circle/StartCard';
import { GrowthCard } from '../components/circle/GrowthCard';
import { NetworkBar } from '../components/circle/NetworkBar';
import { WaitingCard, type WaitingPerson } from '../components/circle/WaitingCard';
import { JoinCard } from '../components/circle/JoinCard';
import { firstConnectionCount } from '../components/circle/first-connection';
import { GetAppCard } from '../components/app/GetApp';
import { useCircleNetwork } from '../components/circle/network';
import { IconAim, IconFit, IconMinus, IconPlus, IconShrink, IconUp } from '../components/circle/icons';
import { ASK_MIN_DIRECT } from '@so/shared';
import type { GraphLabelExclusion } from '@so/graph-3d';

type Layer = 'feed' | 'graph' | 'person';
const GRAPH_CONTROL =
  'so-focus grid h-11 w-11 place-items-center rounded-md border border-node-1/15 bg-scene-2/80 text-node-1 backdrop-blur-md hover:bg-scene-3';

const HINT_KEY = 'so.circle.gestureHint';
/**
 * Impulses (incoming Needs) handed to the graph, nearest ring first. The graph draws the first five that have a
 * run on the shown rings, so a few more are passed: one entirely on a hidden ring must not take a slot.
 */
const MAX_IMPULSES = 12;
const SCENE_BG =
  'bg-scene bg-[radial-gradient(120%_90%_at_50%_38%,rgb(var(--so-scene-2))_0%,rgb(var(--so-scene))_60%)]';

/** The drag handle and bottom padding sit outside the measured feed content. */
const FEED_HANDLE_HEIGHT = 44;
const SHEET_CHROME = FEED_HANDLE_HEIGHT + 16;
const GRAPH_CHIP_BOTTOM = 76;
/**
 * The handshake block is the feed's first card on the phone: the sheet is this much taller, about what the ring
 * chips used to cover over the graph, so the first event still shows under the block without scrolling.
 */
const HANDSHAKE_ROOM = 72;
const LABEL_CLEARANCE = 8;

type RenderGraph = (insetTop: number, labelInsetBottom: number, exclusions?: readonly GraphLabelExclusion[]) => React.ReactNode;

function useLabelExclusion(active: boolean, direction: string) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [exclusions, setExclusions] = useState<GraphLabelExclusion[]>();
  useLayoutEffect(() => {
    const scene = sceneRef.current;
    const overlay = overlayRef.current;
    if (!active || !scene || !overlay) return;
    const measure = () => {
      const canvas = scene.getBoundingClientRect();
      const box = overlay.getBoundingClientRect();
      const x0 = box.left - canvas.left - LABEL_CLEARANCE;
      const y0 = box.top - canvas.top - LABEL_CLEARANCE;
      const x1 = box.right - canvas.left + LABEL_CLEARANCE;
      const y1 = box.bottom - canvas.top + LABEL_CLEARANCE;
      setExclusions((previous) => {
        const old = previous?.[0];
        return old?.x0 === x0 && old.y0 === y0 && old.x1 === x1 && old.y1 === y1
          ? previous
          : [{ x0, y0, x1, y1 }];
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scene);
    observer.observe(overlay);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [active, direction]);
  return [sceneRef, overlayRef, active ? exclusions : undefined] as const;
}

function useBoxMetrics<T extends HTMLElement>(mounted = true) {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ height: 0, top: 0 });
  // Layout effect: the first paint already uses the measured sizes (the feed sheet fits its content at once)
  useLayoutEffect(() => {
    if (!mounted) return;
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      const top = el.offsetTop;
      setBox((previous) => previous.height === height && previous.top === top ? previous : { height, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mounted]);
  return [ref, mounted ? box.height : 0, mounted ? box.top : 0] as const;
}

/** Circle: the network scene, numbers, ring chips and the event feed (screens.md §1, §16). */
export function CirclePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const mode = useShellMode();
  const phone = mode === 'tabs';
  const banner = useBanner();
  const utils = trpc.useUtils();

  const myId = useAuth((s) => s.userId);
  const net = useCircleNetwork();
  // The network figure and its ring chips: the query shared with Profile, My intention and the Need screen
  const { figure } = useNetworkFigure();
  // The request gate, only for the "N of 5" strip (the same query the tab ring reads)
  const gate = useAskAccess();
  const me = trpc.user.me.useQuery();
  const { events, impulses, loading, markAcceptedSeen, dismissAccepted } = useEvents({ displayName: net.displayName });
  const waitingCount = useCircleAttention();

  const hiddenRings = useCircleStore((s) => s.hiddenRings);
  const setSelected = useCircleStore((s) => s.setSelected);
  const setHighlightPath = useCircleStore((s) => s.setHighlightPath);

  const [params, setParams] = useSearchParams();
  const selectedId = params.get('person');
  // The graph layer exists only on the phone; tablet and desktop always show scene and feed.
  const layer: Layer = selectedId ? 'person' : params.get('graph') && phone ? 'graph' : 'feed';

  // Confirmations are highlighted until they have appeared in the feed.
  const unseenAccepted = events.some((e) => e.kind === 'accepted' && e.hot);
  const feedVisible = !phone || layer === 'feed';
  useEffect(() => {
    if (!unseenAccepted || !feedVisible) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') markAcceptedSeen();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [unseenAccepted, feedVisible, markAcceptedSeen]);

  const graphRef = useRef<CircleGraphHandle | null>(null);
  const graphAnimation = useGraphAnimation((state) => state.enabled);
  const lastNodeTap = useRef(0);
  const [acquaint, setAcquaint] = useState<AcquaintRequest | null>(null);
  const [pathOpen, setPathOpen] = useState(false);
  const [milestone, setMilestone] = useState<MilestoneKind | null>(null);
  const [hint, setHint] = useState(false);

  /* ----- numbers ----- */

  // A person who joined a moment ago counts before the list of connections is read again
  const direct = Math.max(net.connections.data?.length ?? 0, net.joining ? 1 : 0);
  const connectionsReady = net.connections.isSuccess || net.joining != null;
  const empty = connectionsReady && direct === 0;
  // The network figure (people up to the 6th handshake and their declared participation) with its chips, as one
  // value from one answer; it carries its own zeros (a person without connections gets 0 from the server)
  const counts: Record<Ring, number> = figure?.rings ?? { 1: 0, 2: 0, 3: 0 };
  // Header people = 1st + 2nd + 3rd + the far chip (4th–6th, one rounded count, also drawn as anonymous dust)
  // null while there is no figure (loading, nothing live or saved): the header shows its placeholder, never 0
  const peopleCount = figure?.people ?? null;
  const far = useFarRings(figure?.far);
  const farRings = far.dots;
  // An empty circle waiting for my first request: who has to confirm it (the inviter, usually)
  const intro = trpc.pending.introStatus.useQuery(undefined, { enabled: empty, staleTime: 30_000, refetchInterval: empty ? 30_000 : false });
  const waitingFor: WaitingPerson | null = empty && intro.data?.state === 'waiting' && intro.data.person
    ? { id: intro.data.person.id, name: intro.data.person.name, photoUrl: intro.data.person.photoUrl ?? null }
    : null;

  /* ----- layers and URL (system Back closes the graph and the card) ----- */

  const openLayer = useCallback(
    (next: Layer, personId?: string) => {
      const search = next === 'person' && personId ? `?person=${encodeURIComponent(personId)}` : next === 'graph' ? '?graph=1' : '';
      if (next === 'feed') {
        // Only step back over an entry this page pushed itself; a cold load or a deep link
        // (initial history entry) replaces instead, so Back never leaves the app.
        const pushed = (location.state as { pushed?: boolean } | null)?.pushed && location.key !== 'default';
        if (pushed) navigate(-1);
        else setParams({}, { replace: true });
        return;
      }
      // Stack one entry over the feed; switching between graph and person replaces it.
      const replace = layer !== 'feed';
      const pushed = replace ? Boolean((location.state as { pushed?: boolean } | null)?.pushed) : true;
      navigate({ pathname: '/', search }, { replace, state: { pushed } });
    },
    [layer, location.key, location.state, navigate, setParams],
  );

  const closeCard = useCallback(() => {
    if (phone) openLayer('graph');
    else openLayer('feed');
  }, [openLayer, phone]);

  // Telegram BackButton closes the card, then the graph (phone layers only).
  useEffect(() => {
    if (!isTelegramWebApp() || !phone || layer === 'feed') return;
    const back = () => (layer === 'person' ? closeCard() : openLayer('feed'));
    showBackButton(back);
    return () => hideBackButton(back);
  }, [closeCard, layer, openLayer, phone]);

  // A person outside the loaded graph (deep link, old link) opens the Person screen instead.
  useEffect(() => {
    if (!selectedId || !net.slice.isSuccess || net.people.has(selectedId)) return;
    navigate(`/person/${encodeURIComponent(selectedId)}`, { replace: true });
  }, [selectedId, net.slice.isSuccess, net.people, navigate]);

  // Escape closes the card, then the graph (unless a sheet has the focus and handles it).
  useEffect(() => {
    if (layer === 'feed') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      if (layer === 'person') closeCard();
      else openLayer('feed');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeCard, layer, openLayer]);

  // Gesture hint: once per session, three seconds, the first time the graph opens.
  useEffect(() => {
    if (layer !== 'graph') return;
    try {
      if (sessionStorage.getItem(HINT_KEY)) return;
      sessionStorage.setItem(HINT_KEY, '1');
    } catch {
      /* no storage: show it anyway */
    }
    setHint(true);
    const timer = window.setTimeout(() => setHint(false), 3000);
    return () => window.clearTimeout(timer);
  }, [layer]);

  /* ----- selection, path, saved camera ----- */

  // The selection path is the highlight. Active incoming Needs are separate: the graph runs a pulse along each
  // path (asker to me) and, with nobody selected, highlights those paths itself.
  const pathTo = net.pathTo;
  // While a new person's network loads, the line to them is lit: the join is visible on the scene itself
  const joiningId = net.joining && !net.joining.loaded ? net.joining.person.id : null;
  const highlightPath = useMemo(
    () => (selectedId ? pathTo(selectedId) : joiningId ? pathTo(joiningId) : []),
    [selectedId, joiningId, pathTo],
  );
  const impulsePaths = useMemo(() => {
    const list: Array<{ id: string; ring: number; at: number; path: string[] }> = [];
    for (const need of impulses) {
      const asker = net.people.get(need.personId);
      // Inside the drawn rings: the path the graph uses everywhere. Beyond them: the path the notice recorded;
      // the graph draws the part of it that is in the picture.
      const path = asker ? [...pathTo(need.personId)].reverse() : need.path;
      if (path.length < 2) continue;
      list.push({ id: need.id, ring: asker?.depth ?? 9, at: need.at, path });
    }
    list.sort((a, b) => a.ring - b.ring || b.at - a.at);
    return list.slice(0, MAX_IMPULSES).map(({ id, path }) => ({ id, path }));
  }, [impulses, net.people, pathTo]);

  useEffect(() => {
    setSelected(selectedId);
    setHighlightPath(highlightPath);
  }, [selectedId, highlightPath, setSelected, setHighlightPath]);

  const cardPerson = useMemo<CardPerson | null>(() => {
    if (!selectedId) return null;
    const p = net.people.get(selectedId);
    if (!p) return null;
    const request = events.find((e) => e.kind === 'request' && e.personId === selectedId);
    return {
      id: p.id,
      name: p.name,
      accountName: p.accountName,
      photoUrl: p.photoUrl,
      depth: p.depth,
      via: net.viaNames(p.id),
      collection: request?.collectionId ? { id: request.collectionId, amount: request.amountValue ?? null } : null,
    };
  }, [selectedId, net, events]);

  // The card steps through the people of the same handshake, ordered by name (the same order as the lists)
  const step = useMemo(() => {
    if (!cardPerson) return undefined;
    const collator = new Intl.Collator(i18n.language, { sensitivity: 'base' });
    const same = [...net.people.values()]
      .filter((p) => p.depth === cardPerson.depth && p.id !== net.myId)
      .sort((a, b) => collator.compare(a.name, b.name));
    const index = same.findIndex((p) => p.id === cardPerson.id);
    if (index < 0 || same.length < 2) return undefined;
    const go = (delta: number) => openLayer('person', same[(index + delta + same.length) % same.length]!.id);
    return { index, total: same.length, onPrev: () => go(-1), onNext: () => go(1) };
  }, [cardPerson, net.people, net.myId, i18n.language, openLayer]);

  const onNodeTap = useCallback(
    (id: string) => {
      lastNodeTap.current = Date.now();
      if (id === net.myId) return;
      openLayer('person', id);
    },
    [net.myId, openLayer],
  );

  /* ----- feed actions ----- */

  const markRead = trpc.notification.markRead.useMutation({
    meta: { notifyOnError: false },
    onSuccess: () => {
      void utils.notification.list.invalidate();
      void utils.notification.unreadCount.invalidate();
      void utils.notification.attention.invalidate();
    },
  });
  // One swipe is one decision: its notices are dismissed together and a failure is told once (below)
  const dismiss = trpc.notification.dismiss.useMutation({
    meta: { notifyOnError: false },
    onSettled: () => {
      void utils.notification.list.invalidate();
      void utils.notification.unreadCount.invalidate();
      void utils.notification.attention.invalidate();
    },
  });
  const dismissOne = dismiss.mutateAsync as unknown as (input: { id: string }) => Promise<unknown>;
  const declineNeed = useDeclineNeed();
  // A request row is dismissed as a whole Need (read notices too), so its impulse ends with it
  const dismissEvent = useCallback(
    (event: FeedEvent) => {
      const origin = currentNavigation();
      const ids = event.notificationIds ?? [];
      const outcome: Promise<unknown | null> = event.kind === 'request' && event.collectionId
        // All open notices of the Need in one call: recorded whole, or the row stays to try again
        ? declineNeed(event.collectionId)
        : Promise.all(ids.map((id) => dismissOne({ id }).then(() => null, (error: unknown) => error ?? new Error('Dismiss failed'))))
          .then((errors) => errors.find((error) => error != null) ?? null);
      // Resolves false on failure, so the feed unfolds the row again
      return outcome.then((error) => {
        if (error) raiseActionError(error, origin);
        return !error;
      });
    },
    [declineNeed, dismissOne],
  );
  const markMilestone = trpc.milestone.markSeen.useMutation({
    meta: { notifyOnError: false },
    onSuccess: () => void utils.milestone.list.invalidate(),
  });

  const openEvent = useCallback(
    (event: FeedEvent) => {
      // The Need page marks all its request waves read in one update.
      if (event.kind !== 'request' && event.kind !== 'participating') {
        for (const id of event.notificationIds ?? []) markRead.mutate({ id });
      }
      switch (event.kind) {
        case 'incoming':
          if (event.pendingId && event.personId) {
            setAcquaint({ pendingId: event.pendingId, personId: event.personId, name: event.title });
          }
          return;
        case 'milestone':
          if (event.milestone) setMilestone(event.milestone);
          return;
        case 'accepted':
          // One tap is enough: open the person and take the row off the feed
          dismissAccepted(event.id.replace(/^acc:/, ''));
          if (event.personId && !phone && net.people.has(event.personId)) openLayer('person', event.personId);
          else if (event.personId) navigate(`/person/${event.personId}`);
          return;
        case 'waiting':
          if (event.personId && !phone && net.people.has(event.personId)) openLayer('person', event.personId);
          else if (event.personId) navigate(`/person/${event.personId}`);
          return;
        case 'blocked':
          return;
        default:
          if (event.collectionId) navigate(`/collection/${event.collectionId}`, { state: { needOrigin: 'circle' } });
      }
    },
    [markRead, navigate, net.people, openLayer, phone, dismissAccepted],
  );

  // Show the first-handshake walkthrough once, using the same milestone as the feed.
  // It waits while another sheet is open (acquaintance, path to request, contacts…).
  const autoMilestone = useRef(false);
  const firstMilestone = events.some((e) => e.kind === 'milestone' && e.milestone === 'FIRST_CONNECTION');
  // The first-connection screen shows this number when it is known; without it the screen still lets the person on
  const firstConnectionPeople = firstConnectionCount(peopleCount, direct);
  const otherSheetOpen = acquaint != null || pathOpen;
  useEffect(() => {
    if (autoMilestone.current || !firstMilestone || otherSheetOpen) return;
    const timer = window.setTimeout(() => {
      if (document.querySelector('[role="dialog"]')) return;
      autoMilestone.current = true;
      setMilestone('FIRST_CONNECTION');
    }, 600);
    return () => window.clearTimeout(timer);
  }, [firstMilestone, otherSheetOpen]);

  // Seen once its first screen is on a visible page, not only when closed with the button: leaving the screen
  // (Android back, another tab) used to keep it unseen, so the same "First handshake with …" came back on every
  // device. A sheet opened while the page is in the background waits until the person comes back to it.
  const markMilestoneRef = useRef(markMilestone.mutate);
  markMilestoneRef.current = markMilestone.mutate;
  useEffect(() => {
    if (!milestone) return;
    const kind = milestone;
    if (document.visibilityState === 'visible') {
      markMilestoneRef.current({ kind });
      return;
    }
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', onVisible);
      markMilestoneRef.current({ kind });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [milestone]);
  const closeMilestone = () => setMilestone(null);

  // New event while the app is open: banner on top, the row slides into the feed.
  useNewEvents(events, !loading, (fresh) => {
    const top = fresh[0];
    if (!top) return;
    banner.show({ kicker: t('common.appName'), title: top.title, body: top.subtitle, icon: <IconBell className="h-5 w-5" /> });
  });

  /* ----- pieces ----- */

  const renderGraph: RenderGraph = (insetTop, labelInsetBottom, exclusions) => empty ? (
    <EmptyScene name={me.data?.name ?? ''} waitingFor={waitingFor} />
  ) : (
    <CircleGraph
      ref={graphRef}
      motionPaused={!graphAnimation}
      myId={net.myId}
      people={net.people}
      edges={net.edges}
      links={net.links}
      highlightPath={highlightPath}
      impulses={impulsePaths}
      hiddenRings={hiddenRings}
      onNodeTap={onNodeTap}
      dimmed={layer === 'person' && phone}
      focusId={selectedId}
      focusLift={phone ? 0.16 : 0}
      farRings={farRings}
      insetTop={insetTop}
      labelInsetBottom={labelInsetBottom}
      labelExclusions={exclusions}
    />
  );


  const feedBody = empty ? (
    <>
      <ReviewFeedRows />
      {/* The first person who comes by the link is an incoming request: it must show here, above the start steps.
          A sent request ("waiting") is already told by the start card itself. */}
      {events.some((e) => e.kind !== 'waiting') ? (
        <EventFeed
          myId={myId}
          events={events.filter((e) => e.kind !== 'waiting')}
          waitingCount={waitingCount}
          loading={loading}
          onOpen={openEvent}
          onDismiss={dismissEvent}
        />
      ) : null}
      <StartCard waiting={waitingFor != null || events.some((e) => e.kind === 'waiting')} />
      {waitingFor ? <WaitingCard person={waitingFor} /> : null}
      <GetAppCard />
    </>
  ) : (
    <>
      {net.joining ? <JoinCard joining={net.joining} onDone={net.clearJoining} /> : null}
      <ReviewFeedRows />
      {/* Not for someone already allowed to ask (authors, developers, admins): the ring and the sheet say "open" */}
      {connectionsReady && direct < ASK_MIN_DIRECT && gate.data?.allowed !== true ? <GrowStrip direct={direct} onOpen={() => setPathOpen(true)} /> : null}
      <EventFeed
        myId={myId}
        events={events}
        waitingCount={waitingCount}
        loading={loading}
        onOpen={openEvent}
        onDismiss={dismissEvent}
      />
      {/* Below the events (what waits for the person comes first): the network's potential and its growth */}
      <GrowthCard people={peopleCount} first={figure ? counts[1] : null} />
      {/* Below the events: what waits for the person matters more than the install prompt */}
      <GetAppCard />
    </>
  );

  // The first confirmed connection: one screen with the newcomer's network (essentially the inviter's), the bar
  // to 10 000 and the invitation. Without a usable number the title says the connection is confirmed.
  const firstConnection = milestone === 'FIRST_CONNECTION';
  const milestoneTitle = firstConnection
    ? firstConnectionPeople !== null
      ? t('circle.growth.firstTitle', { people: new Intl.NumberFormat(i18n.language).format(firstConnectionPeople) })
      : t('circle.milestone.confirmedTitle')
    : milestone ? t(MILESTONE_KEYS[milestone].title) : '';
  const milestoneDescription = firstConnection
    ? undefined
    : milestone ? t(MILESTONE_KEYS[milestone].body, { tab: t('nav.ask') }) : undefined;
  const milestoneAction = firstConnection ? (
    <Button onClick={() => {
      closeMilestone();
      navigate('/add');
    }}>{t('circle.invite')}</Button>
  ) : <Button onClick={closeMilestone}>{t('circle.milestone.ok')}</Button>;

  const sheets = (
    <>
      <AcquaintSheet request={acquaint} onClose={() => setAcquaint(null)} />
      <PathToRequestSheet open={pathOpen} onClose={() => setPathOpen(false)} />
      <Sheet
        open={milestone != null}
        onClose={closeMilestone}
        title={milestoneTitle}
        description={milestoneDescription}
        footer={milestoneAction}
      >
        {firstConnection && firstConnectionPeople !== null ? <NetworkBar people={firstConnectionPeople} /> : null}
      </Sheet>
    </>
  );

  if (!phone) {
    return (
      <DesktopCircle
        sidebar={mode === 'sidebar'}
        renderGraph={renderGraph}
        graphRef={graphRef}
        empty={empty}
        counts={counts}
        farLabel={far.label}
        hiddenRings={hiddenRings}
        stats={<NetStats variant="card" people={peopleCount} />}
        newCount={events.filter((e) => e.hot).length}
        feed={feedBody}
        person={cardPerson ? <PersonCard person={cardPerson} variant="column" onClose={closeCard} step={step} /> : null}
        sheets={sheets}
      />
    );
  }

  return (
    <PhoneCircle
      layer={layer}
      renderGraph={renderGraph}
      graphRef={graphRef}
      empty={empty}
      counts={counts}
      farLabel={far.label}
      hiddenRings={hiddenRings}
      stats={<NetStats variant="header" people={peopleCount} />}
      feed={feedBody}
      hint={hint}
      person={cardPerson ? <PersonCard person={cardPerson} variant="floating" onClose={closeCard} step={step} /> : null}
      onOpenGraph={() => openLayer('graph')}
      onBackToFeed={() => openLayer('feed')}
      onSceneTap={() => {
        // A node tap fires first; an empty-space tap opens the graph or closes the card.
        window.setTimeout(() => {
          if (Date.now() - lastNodeTap.current < 400) return;
          if (layer === 'feed') openLayer('graph');
          else if (layer === 'person') closeCard();
        }, 60);
      }}
      sheets={sheets}
    />
  );
}

/* ---------- phone: layers over one scene ---------- */

type PhoneProps = {
  layer: Layer;
  renderGraph: RenderGraph;
  graphRef: React.RefObject<CircleGraphHandle | null>;
  empty: boolean;
  counts: Record<Ring, number>;
  farLabel: string | undefined;
  hiddenRings: Ring[];
  stats: React.ReactNode;
  feed: React.ReactNode;
  hint: boolean;
  person: React.ReactNode;
  onOpenGraph: () => void;
  onBackToFeed: () => void;
  onSceneTap: () => void;
  sheets: React.ReactNode;
};

function PhoneCircle({
  layer,
  renderGraph,
  graphRef,
  empty,
  counts,
  farLabel,
  hiddenRings,
  stats,
  feed,
  hint,
  person,
  onOpenGraph,
  onBackToFeed,
  onSceneTap,
  sheets,
}: PhoneProps) {
  const { t, i18n } = useTranslation();
  const [sceneRef, personRef, exclusions] = useLabelExclusion(layer === 'person' && !!person, i18n.dir());
  const [headerRef, headerHeight] = useBoxMetrics<HTMLDivElement>();
  const [chipsRef, chipsHeight] = useBoxMetrics<HTMLDivElement>(!empty);
  const [rootRef, height, safeTop] = useBoxMetrics<HTMLDivElement>();
  const [feedRef, feedContentH] = useBoxMetrics<HTMLDivElement>();
  // An empty circle has nothing to show in the graph, so the sheet grows to fit the start card and its
  // button (up to ~70% of the screen) instead of hiding the button under the tab bar.
  const baseSheetH = Math.max(280, Math.round(height * 0.42)) + (empty ? 0 : HANDSHAKE_ROOM);
  let sheetH = baseSheetH;
  // A short feed fits exactly: no scrollbar (a 1px rounding gap must not show one and rewrap the text)
  const feedFits = !empty && feedContentH > 0 && feedContentH + SHEET_CHROME <= baseSheetH;
  if (feedContentH > 0) {
    const contentH = feedContentH + SHEET_CHROME;
    sheetH = empty
      ? Math.max(baseSheetH, Math.min(Math.round(height * 0.7), contentH))
      : Math.min(baseSheetH, Math.max(160, contentH));
  }
  // Expanded feed: the sheet covers the scene, for reading a long feed. Not kept in the URL.
  const fullH = Math.max(sheetH, height - 8);
  const feedLayer = layer === 'feed';
  const sceneBottom = feedLayer ? sheetH - 24 : 0;
  const chipsBottom = feedLayer ? sheetH + 12 : GRAPH_CHIP_BOTTOM;
  const labelTop = feedLayer ? headerHeight : safeTop + (hint && layer === 'graph' ? 80 : 56);
  const labelBottom = layer === 'person' ? 0 : chipsBottom - sceneBottom + safeTop + chipsHeight + LABEL_CLEARANCE;
  const [expanded, setExpanded] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const dragStart = useRef<number | null>(null);
  const down = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!feedLayer) setExpanded(false);
  }, [feedLayer]);

  // The scene runs up under the status bar (clock, battery), as in the mockup:
  // the solid strip that normally covers it is switched off while this screen is shown.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('scene-under-bar');
    return () => root.classList.remove('scene-under-bar');
  }, []);

  // The expanded feed closes with a downward swipe anywhere on it once the list is scrolled to the top,
  // like a system sheet, not only from the handle. Native listeners: touchmove must be non-passive to stop
  // the browser from treating the pull as an overscroll.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !feedLayer || !expanded) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let dy = 0;
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || el.scrollTop > 0) {
        start = null;
        return;
      }
      start = { x: touch.clientX, y: touch.clientY };
      pulling = false;
      dy = 0;
    };
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!start || !touch) return;
      dy = touch.clientY - start.y;
      if (!pulling) {
        const dx = touch.clientX - start.x;
        if (dy < -6 || Math.abs(dx) > Math.abs(dy)) {
          start = null; // scrolling the list up or a sideways gesture: leave it to the browser
          return;
        }
        if (dy < 8 || el.scrollTop > 0) return;
        pulling = true;
      }
      event.preventDefault();
      setDrag(Math.max(0, dy));
    };
    const onEnd = () => {
      if (pulling) {
        setDrag(null);
        if (dy > 60) setExpanded(false);
      }
      start = null;
      pulling = false;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [feedLayer, expanded]);

  const onHandleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragStart.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag(0);
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStart.current == null) return;
    setDrag(event.clientY - dragStart.current);
  };
  const onHandleUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStart.current == null) return;
    const dy = event.clientY - dragStart.current;
    dragStart.current = null;
    setDrag(null);
    if (Math.abs(dy) < 6) {
      setExpanded((value) => !value); // a tap on the handle toggles
    } else if (expanded) {
      if (dy > 60) setExpanded(false);
    } else if (dy < -60) {
      setExpanded(true);
    } else if (dy > 80) {
      onOpenGraph();
    }
  };

  // The collapsed "Events" pill can be pulled up like a sheet handle: the feed rises with the finger and opens past
  // a short pull; a tap still opens it through onClick.
  const [pull, setPull] = useState<number | null>(null);
  const pullStart = useRef<number | null>(null);
  const pulledAt = useRef(0);
  const onPillDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    pullStart.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPillMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pullStart.current == null) return;
    const dy = Math.min(0, event.clientY - pullStart.current);
    if (pull != null || dy < -6) setPull(Math.max(-(sheetH + 16), dy));
  };
  const onPillUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pullStart.current == null) return;
    const dy = event.clientY - pullStart.current;
    pullStart.current = null;
    setPull(null);
    if (dy < -6) {
      pulledAt.current = Date.now(); // the click that follows a pull is not a second tap
      if (dy < -40) onBackToFeed();
    }
  };

  // Sheet height and offset while dragging: up grows it (to full), down shrinks it when expanded,
  // or slides the normal sheet away toward the graph
  const d = drag ?? 0;
  const baseH = expanded ? fullH : sheetH;
  const liveH = drag == null ? baseH : Math.min(fullH, Math.max(sheetH, baseH - d));
  const slide = drag != null && !expanded && d > 0 ? d : 0;

  const ease = 'transition-[transform,opacity,bottom,height] duration-screen ease-so motion-reduce:transition-none';

  return (
    <div
      className={cn('scene-follows-theme relative overflow-hidden', SCENE_BG)}
      // Runs up under the status bar for looks only; everything is laid out in the area below it.
      style={{ marginTop: 'calc(-1 * var(--sa-top))', height: 'calc(100dvh - var(--so-tab-bar-space))' }}
    >
      {/* The usable area under the status bar: sheet sizes are measured from it, as before. */}
      <div ref={rootRef} aria-hidden className="pointer-events-none invisible absolute inset-x-0 bottom-0 top-[var(--sa-top)]" />
      {/* Scene: shrinks to the space above the feed, grows to full height in the graph layer.
          It grows by the status bar height at both ends (the bottom part is clipped), so the
          graph centre stays exactly where it is without the status bar strip. */}
      <div
        ref={sceneRef}
        className={cn('absolute inset-x-0 top-0', ease)}
        style={{ bottom: `calc(${sceneBottom}px - var(--sa-top))` }}
        onPointerDown={(event) => {
          down.current = { x: event.clientX, y: event.clientY };
        }}
        onClick={(event) => {
          const start = down.current;
          down.current = null;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
          onSceneTap();
        }}
      >
        {renderGraph(labelTop, labelBottom, exclusions)}
      </div>

      {/* Header: brand and numbers; fades out when the graph opens. */}
      <div
        ref={headerRef}
        inert={!feedLayer}
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 z-10 circle-header-scrim circle-app-header px-5 pb-[var(--circle-header-fade)] pt-[calc(0.5rem+var(--sa-top))]',
          ease,
          feedLayer ? 'opacity-100' : '-translate-y-4 opacity-0',
        )}
      >
        <div className="mb-2.5 flex items-center gap-2 text-body-s font-extrabold tracking-tight text-node-1">
          <BrandMark size={26} />
          {t('common.appName')}
        </div>
        <div className={feedLayer ? 'pointer-events-auto' : undefined}>{stats}</div>
      </div>

      {/* Back to the feed (graph and person layers). */}
      <button
        type="button"
        onClick={onBackToFeed}
        className={cn(
          'so-focus absolute start-4 top-[calc(0.5rem+var(--sa-top))] z-20 inline-flex min-h-11 items-center gap-1 rounded-md border border-node-1/15 bg-scene-2/80 ps-2 pe-3 text-caption font-bold text-node-1 backdrop-blur-md',
          ease,
          feedLayer ? 'pointer-events-none -translate-y-2.5 opacity-0' : 'opacity-100',
        )}
        inert={feedLayer}
      >
        <IconBack className="h-[18px] w-[18px]" />
        {t('nav.circle')}
      </button>
      <p
        className={cn(
          'pointer-events-none absolute inset-x-0 top-[calc(3.5rem+var(--sa-top))] z-10 text-center text-micro font-semibold text-node-2',
          ease,
          hint && layer === 'graph' ? 'opacity-100' : 'opacity-0',
        )}
        aria-hidden={!hint || layer !== 'graph'}
      >
        {t('circle.gestureHint')}
      </p>

      {/* Keeps the handshake block readable over the expanded graph. */}
      {empty ? null : (
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-x-0 z-10 circle-rings-scrim',
            ease,
            layer === 'graph' ? 'opacity-100' : 'opacity-0',
          )}
          style={{ bottom: sceneBottom, height: chipsBottom - sceneBottom + chipsHeight + 32 }}
        />
      )}

      {/* Over the scene: "Back to me" at its lower end corner; on the expanded graph also the handshake block,
          which over the feed is the sheet's first card. */}
      {empty ? null : (
        <div
          ref={chipsRef}
          inert={layer === 'person' || (feedLayer && expanded)}
          className={cn(
            'pointer-events-none absolute inset-x-4 z-20 flex flex-col items-end gap-2',
            ease,
            (layer === 'person' || (feedLayer && expanded)) && 'translate-y-16 opacity-0',
          )}
          style={{ bottom: chipsBottom }}
        >
          <Chip
            variant="onscene"
            aria-label={t('circle.toSelf')}
            title={t('circle.toSelf')}
            className="pointer-events-auto shrink-0 text-node-1 backdrop-blur-md max-sm:w-[34px] max-sm:min-w-0 max-sm:px-0 max-sm:before:-start-1 max-sm:before:-end-2"
            onClick={() => graphRef.current?.focusOnMe()}
          >
            <IconAim className="h-4 w-4" />
            <span className="max-sm:hidden">{t('circle.toSelf')}</span>
          </Chip>
          {layer === 'graph' ? (
            <HandshakeRows tone="scene" counts={counts} farLabel={farLabel} hiddenRings={hiddenRings} className="pointer-events-auto w-full" />
          ) : null}
        </div>
      )}

      {/* Feed sheet. */}
      <section
        aria-label={t('circle.feed.title')}
        className={cn(
          'absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-[30px] bg-canvas shadow-sheet',
          drag == null && pull == null && ease,
        )}
        style={{
          height: liveH,
          transform: feedLayer
            ? slide
              ? `translateY(${slide}px)`
              : undefined
            : `translateY(${sheetH + 16 + (pull ?? 0)}px)`,
        }}
        inert={!feedLayer}
      >
        <div
          className="so-focus grid shrink-0 cursor-grab touch-none place-items-center"
          style={{ height: FEED_HANDLE_HEIGHT }}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={() => {
            dragStart.current = null;
            setDrag(null);
          }}
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          aria-label={t(expanded ? 'circle.feedCollapse' : 'circle.feedExpand')}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (!event.repeat) setExpanded((value) => !value);
          }}
        >
          <span className="h-[5px] w-10 rounded-pill bg-line-strong" />
        </div>
        <div ref={scrollRef} className={cn('min-h-0 flex-1 overscroll-contain px-4 pb-4', feedFits ? 'overflow-y-hidden' : 'overflow-y-auto')}>
          <div ref={feedRef} className="flow-root">
            {empty ? null : <HandshakeRows counts={counts} farLabel={farLabel} hiddenRings={hiddenRings} className="mb-4" />}
            {feed}
          </div>
        </div>
      </section>

      {/* Collapsed feed (graph layer). */}
      <button
        type="button"
        onClick={() => {
          if (Date.now() - pulledAt.current < 400) return;
          onBackToFeed();
        }}
        onPointerDown={onPillDown}
        onPointerMove={onPillMove}
        onPointerUp={onPillUp}
        onPointerCancel={() => {
          pullStart.current = null;
          setPull(null);
        }}
        className={cn(
          'so-focus absolute bottom-4 left-1/2 z-20 inline-flex h-11 -translate-x-1/2 touch-none items-center gap-2 whitespace-nowrap rounded-lg bg-surface ps-3.5 pe-4 text-caption font-bold text-ink shadow-sheet',
          pull == null && ease,
          layer === 'graph' ? 'opacity-100' : 'pointer-events-none translate-y-20 opacity-0',
        )}
        style={pull != null ? { transform: `translate(-50%, ${pull}px)`, opacity: Math.max(0, 1 + pull / 120) } : undefined}
        inert={layer !== 'graph'}
      >
        {empty ? t('circle.startPill') : t('circle.eventsPill')}
        <IconUp className="h-4 w-4 text-ink-subtle" />
      </button>

      {/* Person card (person layer). */}
      {layer === 'person' && person ? <div ref={personRef} className="absolute inset-x-4 bottom-4 z-30">{person}</div> : null}

      {sheets}
    </div>
  );
}

/**
 * Empty network: my mark and name with a dashed orbit where the first people will stand. While my request waits,
 * the person who has to confirm it already stands on the orbit, dashed: the first handshake in waiting.
 */
function EmptyScene({ name, waitingFor }: { name: string; waitingFor: WaitingPerson | null }) {
  return (
    <div className="absolute inset-0 grid place-items-center" aria-hidden>
      <div className="relative grid h-56 w-56 place-items-center rounded-full border border-dashed border-node-2/35">
        <div className="flex flex-col items-center gap-2">
          <BrandMark size={48} className="shadow-[0_0_40px_rgb(var(--so-care-scene)/0.35)]" />
          <span className="text-body-s font-extrabold text-node-1">{name}</span>
        </div>
        {waitingFor ? (
          // On the orbit (224 px across) at its end side, level with my mark: the top of the orbit runs under the header
          <div className="absolute start-full top-1/2 -translate-x-1/2 -translate-y-1/2 rtl:translate-x-1/2">
            <span className="block rounded-full border-2 border-dashed border-node-2/70 p-[3px]">
              <Avatar name={waitingFor.name} src={waitingFor.photoUrl} size={36} />
            </span>
            <span className="absolute start-1/2 top-full mt-1 max-w-[96px] -translate-x-1/2 truncate text-micro font-bold text-node-2 rtl:translate-x-1/2">
              {waitingFor.name.trim().split(/\s+/)[0]}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- tablet and desktop: scene + feed column ---------- */

type DesktopProps = {
  sidebar: boolean;
  renderGraph: RenderGraph;
  graphRef: React.RefObject<CircleGraphHandle | null>;
  empty: boolean;
  counts: Record<Ring, number>;
  farLabel: string | undefined;
  hiddenRings: Ring[];
  stats: React.ReactNode;
  newCount: number;
  feed: React.ReactNode;
  person: React.ReactNode;
  sheets: React.ReactNode;
};

function DesktopCircle({ sidebar, renderGraph, graphRef, empty, counts, farLabel, hiddenRings, stats, newCount, feed, person, sheets }: DesktopProps) {
  const { t, i18n } = useTranslation();
  const [sceneRef, toolbarRef, exclusions] = useLabelExclusion(!empty, i18n.dir());
  // Expanded: the scene takes the whole width and the feed column steps aside (the desktop "open the graph").
  const [wide, setWide] = useState(false);
  // The handshake block sits in the column; with the column hidden it moves over the scene
  const [chipsRef, chipsHeight] = useBoxMetrics<HTMLElement>(!empty && wide);
  const toggleWide = () => {
    setWide((value) => !value);
    // Refit once the canvas has its new size.
    window.setTimeout(() => graphRef.current?.fit(), 320);
  };
  useEffect(() => {
    if (!wide) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') toggleWide();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // toggleWide only reads refs and setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide]);
  // A person card needs the column: opening one leaves the expanded scene.
  useEffect(() => {
    if (person) setWide(false);
  }, [person]);

  return (
    <div className="scene-follows-theme flex h-[calc(100dvh-var(--sa-top)-var(--sa-bottom))] flex-col">
      <MainBar
        title={t('nav.circle')}
        action={
          <Link
            to="/people"
            aria-label={t('circle.searchPeople')}
            className="so-focus grid h-10 w-10 place-items-center rounded-md border border-line bg-surface text-ink hover:bg-surface-2"
          >
            <IconSearch className="h-5 w-5" />
          </Link>
        }
      />
      <div className={cn('flex min-h-0 flex-1 gap-4 pb-4', sidebar ? 'px-7' : 'px-4')}>
        <div ref={sceneRef} className={cn('relative min-w-0 flex-1 overflow-hidden rounded-xl', SCENE_BG)}>
          {renderGraph(chipsHeight + 16 + LABEL_CLEARANCE, 0, exclusions)}
          {empty ? null : (
            <>
              {wide ? (
                <HandshakeRows
                  ref={chipsRef}
                  tone="scene"
                  counts={counts}
                  farLabel={farLabel}
                  hiddenRings={hiddenRings}
                  className="absolute start-4 top-4 z-10 w-80"
                />
              ) : null}
              <div ref={toolbarRef} className="absolute end-4 top-4 z-10 flex flex-col gap-2">
                <button type="button" className={GRAPH_CONTROL} aria-label={t('circle.zoomIn')} onClick={() => graphRef.current?.zoomIn()}>
                  <IconPlus className="h-5 w-5" />
                </button>
                <button type="button" className={GRAPH_CONTROL} aria-label={t('circle.zoomOut')} onClick={() => graphRef.current?.zoomOut()}>
                  <IconMinus className="h-5 w-5" />
                </button>
                <button type="button" className={GRAPH_CONTROL} aria-label={t('circle.toSelf')} title={t('circle.toSelf')} onClick={() => graphRef.current?.focusOnMe()}>
                  <IconAim className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  className={GRAPH_CONTROL}
                  aria-pressed={wide}
                  aria-label={wide ? t('circle.feedExpand') : t('circle.openGraph')}
                  title={wide ? t('circle.feedExpand') : t('circle.openGraph')}
                  onClick={toggleWide}
                >
                  {wide ? <IconShrink className="h-5 w-5" /> : <IconFit className="h-5 w-5" />}
                </button>
              </div>
            </>
          )}
        </div>
        <aside
          className={cn('flex min-h-0 shrink-0 flex-col overflow-y-auto overflow-x-hidden', sidebar ? 'w-[400px] min-[1440px]:w-[440px]' : 'w-[280px]', wide && 'hidden')}
          inert={wide}
        >
          {person ?? (
            <>
              {stats}
              {empty ? null : <HandshakeRows counts={counts} farLabel={farLabel} hiddenRings={hiddenRings} className="mt-5" />}
              <div className="mx-1 mb-2 mt-5 flex items-baseline justify-between text-label font-bold text-ink-muted">
                <h2>{t('circle.feed.title')}</h2>
                {newCount > 0 ? <span>{t('circle.feed.newCount', { count: newCount })}</span> : null}
              </div>
              {feed}
            </>
          )}
        </aside>
      </div>
      {sheets}
    </div>
  );
}
