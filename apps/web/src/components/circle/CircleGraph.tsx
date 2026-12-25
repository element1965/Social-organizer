import { Component, forwardRef, Fragment, lazy, memo, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';
import type { GraphImpulse, GraphLabelExclusion, GraphNode, GraphView, NetworkGraphHandle } from '@so/graph-3d';
import { useCircleStore, type Ring } from './circle-store';
import { useIsDark } from '../../hooks/useIsDark';
import type { NetPerson } from './network';

const LazyNetworkGraph = lazy(() => import('@so/graph-3d').then((m) => ({ default: m.NetworkGraph })));

export type { GraphView };

/** A growing canvas takes its new height once the box has kept it for this long (ms)… */
const SETTLE_MS = 120;
/** …or sooner, when the drawn picture is stretched more than this and starts to look soft. */
const MAX_STRETCH = 1.3;

export type CircleGraphHandle = Pick<NetworkGraphHandle, 'zoomIn' | 'zoomOut' | 'fit' | 'focusOnMe' | 'getView' | 'setView'>;

type CircleGraphProps = {
  myId: string | null;
  people: Map<string, NetPerson>;
  edges: Array<{ from: string; to: string }>;
  links?: Array<{ from: string; to: string }>;
  /** Ids from me to the selected person. Empty when nobody is selected. */
  highlightPath: string[];
  /** Active incoming Needs, nearest first: ids from the asker to me. The graph runs a pulse along each. */
  impulses?: GraphImpulse[];
  motionPaused?: boolean;
  /** The opened feed hides the scene: the graph stops drawing. */
  covered?: boolean;
  hiddenRings: Ring[];
  onNodeTap: (id: string) => void;
  /** Dim the scene while the person card is open. */
  dimmed?: boolean;
  /** The person whose card is open: the camera flies to them and slowly orbits. */
  focusId?: string | null;
  /** Fraction of the height to raise the focused person by (room for a card at the bottom). */
  focusLift?: number;
  /** The rounded count of the 4th to 6th rings (one shell), drawn as anonymous dust around the ball. */
  farRings?: number[];
  /** Height in CSS px of the header over the canvas. */
  insetTop?: number;
  /** Height in CSS px of the UI over the bottom of the canvas. */
  labelInsetBottom?: number;
  /** UI over the top and bottom of the canvas (CSS px): with nobody focused, the picture is centred between them. */
  viewInsetTop?: number;
  viewInsetBottom?: number;
  labelExclusions?: readonly GraphLabelExclusion[];
};

/**
 * The only place that talks to @so/graph-3d.
 *
 * Colours: the graph defaults (`GRAPH_COLORS`) are the dark v2 scene tokens (`--so-scene`, `--so-node-1..3`,
 * `--so-care-scene`, `--so-care-bright`), which the app does not redefine per theme, so no `colors` prop is
 * passed for the dark theme; the light theme gets the light scene (`sceneTheme`, `GRAPH_COLORS_LIGHT`) and the light tooltip.
 *
 * Camera: the view is saved to the Circle store when the graph unmounts (navigation to Person, Collection,
 * People, or a phone/desktop layout switch) and handed back as `initialView`, which skips the intro fly.
 *
 * Memoised: most changes on the Circle page do not concern the graph. Keep the props stable there.
 */
export const CircleGraph = memo(forwardRef<CircleGraphHandle, CircleGraphProps>(function CircleGraph(
  { myId, people, edges, links, highlightPath, impulses, motionPaused, covered, hiddenRings, onNodeTap, dimmed, focusId, focusLift, farRings, insetTop, labelInsetBottom, viewInsetTop, viewInsetBottom, labelExclusions },
  ref,
) {
  const boxRef = useRef<HTMLDivElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<NetworkGraphHandle | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const saveView = useCircleStore((s) => s.saveView);
  // The scene follows the app theme: a pale scene in the light theme (scene tokens are scoped in CirclePage)
  const dark = useIsDark();

  useEffect(() => {
    const el = boxRef.current;
    const picture = pictureRef.current;
    if (!el || !picture) return;
    let width = 0;
    let height = 0;
    let timer: number | undefined;
    let canvas: HTMLCanvasElement | null = null;
    const apply = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      width = w;
      height = h;
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : w > 0 && h > 0 ? { w, h } : prev));
    };
    // The height follows a finger or a transition, frame by frame. A new WebGL size on each frame is slow and the
    // canvas takes it some frames late, so while the box grows the drawn picture is scaled: a taller canvas would
    // show the same picture, larger in the same ratio. A shrinking box resizes the canvas at once: scaled down, the
    // picture would not reach the sides.
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === 0 || h === 0) return;
      const drawn = picture.querySelector('canvas');
      if (drawn && drawn !== canvas) {
        if (canvas) observer.unobserve(canvas);
        canvas = drawn;
        observer.observe(canvas);
      }
      const stretch = drawn && drawn.clientHeight > 0 && w === width ? h / drawn.clientHeight : 1;
      picture.style.transform = stretch > 1.002 ? `scale(${stretch})` : '';
      window.clearTimeout(timer);
      // The canvas has not taken the last size yet: one resize at a time
      const pending = drawn != null && Math.abs(drawn.clientHeight - height) > 1;
      if (stretch <= 1.002 || (stretch > MAX_STRETCH && !pending)) apply();
      else timer = window.setTimeout(apply, SETTLE_MS);
    };
    // The canvas is observed too: the scale goes in the same frame in which the canvas gets its new size
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // A layout-effect cleanup runs before the child graph drops its imperative handle, so getView() still works.
  useLayoutEffect(
    () => () => {
      const view = graphRef.current?.getView();
      if (view) saveView(view);
    },
    [saveView],
  );

  const nodes = useMemo(() => [...people.values()].map((p): GraphNode => ({
    id: p.id,
    name: p.name,
    photoUrl: p.photoUrl,
    isCenter: p.id === myId,
    depth: p.depth,
    connectionCount: p.connectionCount,
    lastSeen: p.lastSeen,
  })), [people, myId]);
  const treeEdges = useMemo(() => edges.map((e) => ({ source: e.from, target: e.to })), [edges]);
  const extraLinks = useMemo(() => links?.map((e) => ({ source: e.from, target: e.to })), [links]);

  const handleTap = useCallback((node: GraphNode) => onNodeTap(node.id), [onNodeTap]);

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => graphRef.current?.zoomIn(),
      zoomOut: () => graphRef.current?.zoomOut(),
      fit: () => graphRef.current?.fit(),
      focusOnMe: () => graphRef.current?.focusOnMe(),
      getView: () => graphRef.current?.getView() ?? null,
      setView: (view, options) => graphRef.current?.setView(view, options),
    }),
    [],
  );

  // Read when the graph mounts (NetworkGraph applies initialView once), so a view saved by a graph that
  // unmounted in the same commit is already in the store.
  const initialView = useCircleStore.getState().view ?? undefined;

  return (
    <div
      ref={boxRef}
      className="absolute inset-0 overflow-hidden"
      style={{ opacity: dimmed ? 0.55 : 1, transition: 'opacity 420ms cubic-bezier(0.22, 0.8, 0.24, 1)' }}
    >
      <div ref={pictureRef} className="absolute inset-0 origin-top">
        {size && nodes.length > 0 ? (
          <GraphErrorBoundary>
          <Suspense fallback={<SceneSkeleton />}>
            <LazyNetworkGraph
              ref={graphRef}
              nodes={nodes}
              edges={treeEdges}
              extraLinks={extraLinks}
              width={size.w}
              height={size.h}
              onNodeTap={handleTap}
              highlightPath={highlightPath}
              impulses={impulses}
              motionPaused={motionPaused}
              covered={covered}
              hiddenRings={hiddenRings}
              initialView={initialView}
              resumeRotationOnRestore
              focusId={focusId ?? null}
              focusLift={focusLift}
              farRings={farRings}
              insetTop={insetTop}
              labelInsetBottom={labelInsetBottom}
              viewInsetTop={viewInsetTop}
              viewInsetBottom={viewInsetBottom}
              labelExclusions={labelExclusions}
              constrainLabelsDuringMotion
              showControls={false}
              logoUrl="/logo.webp"
              theme={dark ? 'dark' : 'light'}
              sceneTheme={dark ? 'dark' : 'light'}
            />
          </Suspense>
          </GraphErrorBoundary>
        ) : (
          <SceneSkeleton />
        )}
      </div>
    </div>
  );
}));

/**
 * A WebGL failure (no context, a lost GPU, a chunk that did not load) stays inside the scene: the Circle
 * sheet, the lists and the navigation keep working instead of the whole app falling to the reload screen.
 */
export class GraphErrorBoundary extends Component<PropsWithChildren, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<{ failed: boolean }> {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[CircleGraph] the 3D scene failed:', error);
  }

  retry = () => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }));

  render() {
    if (this.state.failed) return <GraphFailed onRetry={this.retry} />;
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

function GraphFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="absolute inset-0 grid place-items-center px-6" role="status">
      <div className="flex max-w-xs flex-col items-center gap-3 text-center">
        <p className="text-body-s font-semibold text-ink-muted">{t('circle.graphFailed')}</p>
        <button
          type="button"
          onClick={onRetry}
          className="so-focus h-11 rounded-lg bg-surface px-4 text-caption font-bold text-ink shadow-sheet"
        >
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
}

export function SceneSkeleton() {
  return (
    <div data-scene-loading className="absolute inset-0 grid place-items-center" aria-hidden>
      <span className="h-40 w-40 animate-pulse rounded-full bg-scene-3/60 motion-reduce:animate-none" />
    </div>
  );
}
