import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { AllNetworksGraphHandle, NetworksInsets } from '@so/graph-3d';
import { readNetworks, type NetworksData } from '@so/graph-3d/networks';
import { trpc } from '../lib/trpc';
import { cn } from '../lib/utils';
import { useAuth } from '../hooks/useAuth';
import { useGraphAnimation } from '../hooks/useGraphAnimation';
import { useIsDark } from '../hooks/useIsDark';
import { MyNetworkLink, type NetworksOrigin } from '../components/admin/networks/NetworkSwitch';
import { Heading, NetworksList, NetworksPerson, NetworksTotals, Swatch, type Choice } from '../components/admin/networks/NetworksPanel';
import { GraphErrorBoundary, SceneSkeleton } from '../components/circle/CircleGraph';
import { IconFit, IconMinus, IconPlus, IconUp } from '../components/circle/icons';
import { QueryState } from '../components/profile/QueryState';
import { IconBack } from '../components/ui2/icons';
import { MainBar } from '../components/ui2/MainBar';
import { Screen } from '../components/ui2/Screen';
import { useShellMode } from '../components/ui2/shell-mode';

const LazyGraph = lazy(() => import('@so/graph-3d').then((m) => ({ default: m.AllNetworksGraph })));

const SCENE_BG = 'bg-scene';
const CONTROL =
  'so-focus grid h-11 w-11 place-items-center rounded-md border border-node-1/15 bg-scene-2/80 text-node-1 backdrop-blur-md hover:bg-scene-3';
/** `?network=` of the people without connections; every other value is the id of the member a network is named after */
const ALONE = 'none';

/**
 * Admins: everybody on one picture, every separate network with its own colour, the people without
 * connections in one place. The other side of the home graph, which shows one person's network.
 */
export function AllNetworksPage() {
  const { t } = useTranslation();
  const admin = trpc.faq.isAdmin.useQuery(undefined, { staleTime: Infinity });
  const isAdmin = admin.data?.isAdmin === true;
  // The picture stays as it is while it is being looked at: opening the page again after a minute refreshes it
  const map = trpc.cluster.map.useQuery(undefined, { enabled: isAdmin, staleTime: 60_000 });
  const data = useMemo(() => (map.data ? readNetworks(map.data) : null), [map.data]);

  if (!admin.isLoading && !isAdmin) return <Navigate to="/me" replace />;
  if (!data) {
    return (
      <Screen title={t('adminNet.title')} back={{ label: t('common.back'), to: '/me' }} width="column">
        <QueryState isLoading={admin.isLoading || map.isLoading} isError={map.isError} error={map.error} onRetry={() => void map.refetch()} shape="card" className="mt-2" />
      </Screen>
    );
  }
  return <AllNetworks data={data} />;
}

function AllNetworks({ data }: { data: NetworksData }) {
  const { t, i18n } = useTranslation();
  const mode = useShellMode();
  const phone = mode === 'tabs';
  const isDark = useIsDark();
  const location = useLocation();
  const navigate = useNavigate();
  const userId = useAuth((s) => s.userId);
  const graphRef = useRef<AllNetworksGraphHandle>(null);
  const from = (location.state as NetworksOrigin)?.networksFrom;
  const backLabel = from === 'stats' ? t('profile.statistics') : from === 'profile' ? t('nav.profile') : null;

  // The choice lives in the address: a visit to a person's page and Back finds it again
  const [params, setParams] = useSearchParams();
  const position = useMemo(() => new Map(data.ids.map((id, i) => [id, i])), [data]);
  const personId = params.get('person');
  const networkId = params.get('network');
  const choice = useMemo<Choice>(() => {
    const person = personId ? position.get(personId) ?? null : null;
    if (person !== null || !networkId) return { person, network: null };
    if (networkId === ALONE) return { person, network: data.alone > 0 ? data.networks.length : null };
    const at = position.get(networkId);
    const network = at === undefined ? undefined : data.networkOf[at];
    return { person, network: network !== undefined && network < data.networks.length ? network : null };
  }, [data, position, personId, networkId]);
  const choose = useCallback((next: Choice) => {
    const search = new URLSearchParams();
    if (next.person !== null) search.set('person', data.ids[next.person]!);
    else if (next.network !== null) {
      const network = data.networks[next.network];
      search.set('network', network ? data.ids[network.root]! : ALONE);
    }
    setParams(search, { replace: true, state: location.state });
  }, [data, setParams, location.state]);
  const onPerson = useCallback((person: number | null) => choose({ person, network: null }), [choose]);

  const chosen = choice.person !== null || choice.network !== null;
  useEffect(() => {
    if (!chosen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) choose({ person: null, network: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chosen, choose]);

  const panel = { data, isDark, choice, onChoose: choose, me: userId ? position.get(userId) ?? -1 : -1 };
  const scene = (insets: NetworksInsets) => (
    <Scene graphRef={graphRef} data={data} isDark={isDark} choice={choice} onPerson={onPerson} insets={insets} />
  );
  // On a phone two fingers zoom: only the way back to the whole picture takes room there
  const controls = (className: string) => (
    <div className={cn('absolute z-10 flex flex-col gap-2', className)}>
      {phone ? null : (
        <>
          <button type="button" className={CONTROL} aria-label={t('circle.zoomIn')} onClick={() => graphRef.current?.zoomIn()}>
            <IconPlus className="h-5 w-5" />
          </button>
          <button type="button" className={CONTROL} aria-label={t('circle.zoomOut')} onClick={() => graphRef.current?.zoomOut()}>
            <IconMinus className="h-5 w-5" />
          </button>
        </>
      )}
      <button
        type="button"
        className={CONTROL}
        aria-label={t('adminNet.everything')}
        title={t('adminNet.everything')}
        onClick={() => {
          if (chosen) choose({ person: null, network: null });
          else graphRef.current?.fit();
        }}
      >
        <IconFit className="h-5 w-5" />
      </button>
    </div>
  );

  if (phone) {
    return (
      <PhoneNetworks
        panel={panel}
        scene={scene}
        controls={controls}
        back={backLabel ? { label: backLabel, onClick: () => navigate(-1) } : null}
      />
    );
  }

  const network = choice.network !== null ? data.networks[choice.network] : undefined;
  const rtl = i18n.dir() === 'rtl';
  return (
    <div className="scene-follows-theme flex h-[calc(100dvh-var(--sa-top)-var(--sa-bottom))] flex-col">
      <MainBar title={t('adminNet.title')} sub={t('adminNet.sub')} back={backLabel ? { label: backLabel } : undefined} />
      <div className={cn('flex min-h-0 flex-1 gap-4 pb-4', mode === 'sidebar' ? 'px-7' : 'px-4')}>
        <div className={cn('relative min-w-0 flex-1 overflow-hidden rounded-xl', SCENE_BG)}>
          {scene({ top: 16, bottom: 68, left: rtl ? 64 : 16, right: rtl ? 16 : 64 })}
          {controls('end-4 top-4')}
          <MyNetworkLink className="absolute bottom-4 start-4 z-10 max-w-[calc(100%-2rem)]" />
        </div>
        <aside className={cn('flex min-h-0 shrink-0 flex-col gap-3', mode === 'sidebar' ? 'w-[360px]' : 'w-[264px]')}>
          <NetworksTotals {...panel} />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg bg-surface p-3 shadow-card">
            {choice.person !== null ? (
              <NetworksPerson {...panel} person={choice.person} />
            ) : (
              <>
                {network ? (
                  <div className="mb-3">
                    <Heading
                      title={data.names[network.root] ?? ''}
                      lead={<Swatch index={network.index} isDark={isDark} />}
                      onClose={() => choose({ person: null, network: null })}
                    >
                      <NetworkLine data={data} index={network.index} />
                    </Heading>
                  </div>
                ) : null}
                <NetworksList {...panel} />
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

type PhoneProps = {
  panel: Parameters<typeof NetworksList>[0];
  scene: (insets: NetworksInsets) => React.ReactNode;
  controls: (className: string) => React.ReactNode;
  back: { label: string; onClick: () => void } | null;
};

/** Phone: the scene fills the screen, the panel lies over its lower end and opens upwards. */
function PhoneNetworks({ panel, scene, controls, back }: PhoneProps) {
  const { t } = useTranslation();
  const { data, isDark, choice, onChoose } = panel;
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(120);
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    // The open list covers the map for a moment; the picture does not shrink into what is left of it
    const measure = () => { if (!open) setHeight(el.offsetHeight); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);
  // The scene runs up under the status bar, like the home graph
  useEffect(() => {
    document.documentElement.classList.add('scene-under-bar');
    return () => document.documentElement.classList.remove('scene-under-bar');
  }, []);
  // A choice from the list closes it: the answer is on the map
  const pick = (next: Choice) => {
    setOpen(false);
    onChoose(next);
  };
  const network = choice.person === null && choice.network !== null ? choice.network : null;
  const named = network !== null ? data.networks[network] : undefined;

  return (
    <div
      className={cn('scene-follows-theme relative overflow-hidden', SCENE_BG)}
      style={{ marginTop: 'calc(-1 * var(--sa-top))', height: 'calc(100dvh - var(--so-tab-bar-space))' }}
    >
      <div className="absolute inset-0">{scene({ top: 64, bottom: height + 8, left: 8, right: 8 })}</div>
      <div className="absolute inset-x-4 top-[calc(0.5rem+var(--sa-top))] z-10 flex items-center justify-between gap-2">
        {back ? (
          <button
            type="button"
            onClick={back.onClick}
            aria-label={back.label}
            title={back.label}
            className={cn(CONTROL, 'shrink-0')}
          >
            <IconBack className="h-[18px] w-[18px]" />
          </button>
        ) : null}
        {/* The map runs under it, so the title has the same backing as the buttons beside it */}
        <h1 className="flex min-h-11 min-w-0 items-center rounded-md border border-node-1/15 bg-scene-2/80 px-3 text-body font-extrabold leading-tight text-node-1 backdrop-blur-md">
          {t('adminNet.title')}
        </h1>
        <MyNetworkLink className="ms-auto min-w-0 max-w-[60%]" />
      </div>
      {open ? null : <div className="absolute inset-x-0" style={{ bottom: height }}>{controls('bottom-3 end-3')}</div>}
      <div
        ref={panelRef}
        className="absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-2xl bg-surface px-3 pb-3 shadow-sheet"
        style={{ maxHeight: choice.person !== null && !open ? '46%' : 'calc(100% - 4.5rem - var(--sa-top))' }}
      >
        {choice.person !== null ? (
          <div className="min-h-0 overflow-y-auto overscroll-contain pt-2">
            <NetworksPerson {...panel} onChoose={pick} person={choice.person} />
          </div>
        ) : (
          <>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className="so-focus flex min-h-11 w-full shrink-0 items-center justify-center gap-1.5 rounded-md text-label font-bold text-ink-muted"
            >
              {t('adminNet.list')}
              <IconUp className={cn('h-4 w-4 transition-transform duration-base ease-so motion-reduce:transition-none', open && 'rotate-180')} />
            </button>
            {named && !open ? (
              <Heading
                title={data.names[named.root] ?? ''}
                lead={<Swatch index={named.index} isDark={isDark} />}
                onClose={() => onChoose({ person: null, network: null })}
              >
                <NetworkLine data={data} index={named.index} />
              </Heading>
            ) : (
              <>
                <p className="mb-2 px-2 text-center text-label font-semibold text-ink-muted">{t('adminNet.sub')}</p>
                <NetworksTotals {...panel} onChoose={pick} />
              </>
            )}
            {open ? (
              <div className="mt-3 min-h-0 overflow-y-auto overscroll-contain" style={{ height: '58dvh' }}>
                <NetworksList {...panel} onChoose={pick} />
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function NetworkLine({ data, index }: { data: NetworksData; index: number }) {
  const { t, i18n } = useTranslation();
  const nf = new Intl.NumberFormat(i18n.language);
  const network = data.networks[index]!;
  return (
    <p className="text-label font-semibold text-ink-muted">
      {`${t('cluster.members')} ${nf.format(network.people)} · ${t('adminNet.ties', { name: data.names[network.hub], value: nf.format(data.degree[network.hub]!) })}`}
    </p>
  );
}

type SceneProps = {
  graphRef: RefObject<AllNetworksGraphHandle | null>;
  data: NetworksData;
  isDark: boolean;
  choice: Choice;
  onPerson: (person: number | null) => void;
  insets: NetworksInsets;
};

function Scene({ graphRef, data, isDark, choice, onPerson, insets }: SceneProps) {
  const { t, i18n } = useTranslation();
  const animation = useGraphAnimation((state) => state.enabled);
  const [progress, setProgress] = useState(0);
  const percent = Math.floor(progress * 100);
  return (
    <GraphErrorBoundary>
      <Suspense fallback={<SceneSkeleton />}>
        <LazyGraph
          ref={graphRef}
          data={data}
          sceneTheme={isDark ? 'dark' : 'light'}
          person={choice.person}
          network={choice.network}
          onPerson={onPerson}
          onProgress={setProgress}
          insets={insets}
          motionPaused={!animation}
          label={t('adminNet.scene')}
          deletedLabel={t('person.deleted')}
          aloneLabel={t('adminNet.alone')}
          language={i18n.language}
        />
      </Suspense>
      {progress < 1 ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={t('adminNet.placing', { percent })}
          className="pointer-events-none absolute start-4 z-10 max-w-[60%] rounded-md bg-scene-2/80 px-3 py-1.5 text-micro font-bold text-node-1 backdrop-blur-md"
          style={{ top: insets.top }}
        >
          <span className="tabular-nums">{t('adminNet.placing', { percent })}</span>
          <span className="mt-1 block h-1 overflow-hidden rounded-pill bg-node-1/15">
            <span className="block h-full rounded-pill bg-care-scene" style={{ width: `${percent}%` }} />
          </span>
        </div>
      ) : null}
    </GraphErrorBoundary>
  );
}
