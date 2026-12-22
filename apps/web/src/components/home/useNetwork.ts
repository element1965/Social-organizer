import { useEffect, useRef, type RefObject } from 'react';
import { createNetwork, type Frame, type Label, type Network } from './network';

/** Same breakpoint as home.css: the words stand under the network instead of beside it. */
export const STACKED = '(max-width: 900px), (orientation: portrait)';
/** A beat of a pinned section rests for this share of its scroll before the next one starts to move in. */
const REST = 0.42;

const ease = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

export interface HomeParts {
  root: RefObject<HTMLElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  stories: Record<StoryId, RefObject<HTMLElement | null>>;
  facts: RefObject<HTMLElement | null>;
  start: RefObject<HTMLElement | null>;
  /** The network gathers around this card in the last section (absent on phones). */
  card: RefObject<HTMLElement | null>;
}

/** The pinned sections: the story position of their first beat and how many beats they have (see SHOTS in network.ts). */
export const STORIES = { grow: { first: 1, beats: 4 }, together: { first: 5, beats: 2 }, need: { first: 7, beats: 4 } } as const;
export type StoryId = keyof typeof STORIES;
const IDS = Object.keys(STORIES) as StoryId[];
/** The way in, after the last beat. */
const LAST = 11;

interface Space { top: number; bottom: number }
const none: Space = { top: 0, bottom: 1 };
interface Stretch { first: number; beats: number; top: number; end: number }

/** Scroll position to story position. A section that is not pinned (reduced motion) shows its last beat. */
function storyAt(y: number, screen: number, stretches: Stretch[], facts: number): number {
  let from = 0;
  let left = 0;
  for (const { first, beats, top, end } of stretches) {
    const pinned = end - top > screen * 0.5;
    const last = first + beats - 1;
    if (y < top) {
      const t = (y - left) / Math.max(1, top - left);
      if (!pinned) return t < 0.5 ? from : last;
      return from + (first - from) * ease(t);
    }
    if (y <= end) {
      if (!pinned) return last;
      const at = ((y - top) / (end - top)) * beats;
      const beat = Math.min(beats - 1, Math.floor(at));
      return first + (beat === beats - 1 ? beat : beat + ease((at - beat - REST) / (1 - REST)));
    }
    from = last;
    left = end;
  }
  return y < facts ? from : LAST;
}

/**
 * Runs the network behind the page: maps scroll to the story, frames it beside the words, follows theme and size.
 * `still` (reduced motion) jumps between states and draws only when something changes.
 */
export function useNetwork(
  parts: HomeParts,
  { playing, still, rtl, onReady, onStory }: {
    playing: boolean;
    still: boolean;
    rtl: boolean;
    onReady: (network: Network | null) => void;
    onStory: (story: number, wave: number) => void;
  },
) {
  const network = useRef<Network | null>(null);
  const calls = useRef({ onReady, onStory });
  calls.current = { onReady, onStory };
  const motion = useRef({ playing, still });
  motion.current = { playing, still };

  useEffect(() => {
    const canvas = parts.canvas.current;
    const root = parts.root.current;
    if (!canvas || !root) return;
    const stackedQuery = window.matchMedia(STACKED);
    let screen = window.innerHeight;
    let wide = window.innerWidth;
    let stretches: Stretch[] = [];
    let tops = { facts: 1, start: 1, end: 1 };
    let card: DOMRect | null = null;
    let cardTop = 0;
    /** Where the headline ends, from the side the words are on. */
    let headline = 0;
    /** On a phone or an upright tablet: the free height between the heading (or the header) and the words. */
    const spaces: Record<'hero' | StoryId | 'start', Space> = { hero: none, grow: none, together: none, need: none, start: none };

    const frame = (story: number): Frame => {
      if (stackedQuery.matches) {
        const at = (space: Space) => {
          const room = Math.min(wide * 0.5, (space.bottom - space.top) / 1.36, screen * 0.36);
          return { y: space.top + (space.bottom - space.top) * 0.47, room, clear: space.bottom };
        };
        const mix = (a: ReturnType<typeof at>, b: ReturnType<typeof at>, t: number) => ({
          y: a.y + (b.y - a.y) * t, room: a.room + (b.room - a.room) * t, clear: a.clear + (b.clear - a.clear) * t,
        });
        let f = at(spaces.hero);
        let before = 0;
        for (const id of IDS) {
          const { first, beats } = STORIES[id];
          if (story > before) f = mix(f, at(spaces[id]), ease((story - before) / (first - before)));
          before = first + beats - 1;
        }
        if (story > LAST - 0.98) {
          // The way in scrolls with its words.
          const moved = tops.start - window.scrollY;
          f = at(spaces.start);
          f.y += moved;
          f.clear += moved;
        }
        return { x: wide / 2, y: f.y, room: f.room, towards: 'up', fade: [f.clear + screen * 0.02, f.clear - screen * 0.07] };
      }
      const wrap = Math.min(1280, wide - 96);
      const left = (wide - wrap) / 2;
      const words = left + wrap * (wide < 1200 ? 0.45 : 0.4);
      const end = wide - left * 0.4;
      let x = words + (end - words) * 0.53;
      let y = screen * 0.52;
      let room = Math.min((end - words) * 0.56, screen * 0.47);
      const first = 1 - ease(story);
      room *= 1 + first * 0.22;
      x += first * wrap * 0.03;
      if (story > LAST - 0.98 && card) {
        // The way in: the network stands around the QR card and moves with it.
        x = rtl ? wide - (card.left + card.width / 2) : card.left + card.width / 2;
        y = cardTop - window.scrollY + card.height / 2;
        room = Math.min(room, screen * 0.44);
      }
      const clear = words - wrap * 0.02 + Math.max(0, headline - words + wrap * 0.02) * first;
      const full = clear + wrap * 0.18;
      return rtl
        ? { x: wide - x, y, room, towards: 'left', fade: [wide - clear, wide - full] }
        : { x, y, room, towards: 'right', fade: [clear, full] };
    };

    const net = createNetwork({ canvas, root, frame, onStory: (story, wave) => calls.current.onStory(story, wave) });
    network.current = net;
    calls.current.onReady(net);
    if (!net) return;

    let covered = false;
    let before = 0;
    let lastY = window.scrollY;
    let down = true;
    /** Scroll positions at which a step stands still: the opening, the middle of every beat, the questions, the way in. */
    let rests: number[] = [];
    let idle = 0;
    let gliding = 0;
    let byTab = false;

    const stopGlide = () => {
      cancelAnimationFrame(gliding);
      gliding = 0;
    };
    /**
     * The reader stopped between two steps: finish the step they were heading for. Nothing happens on a step that
     * already stands, inside questions taller than the screen, or below the way in; any input takes over at once.
     */
    const settle = () => {
      const y = window.scrollY;
      const story = storyAt(y, screen, stretches, tops.facts);
      const standing = stretches.some(({ top, end }) => y >= top && y <= end) && Number.isInteger(story);
      const reading = y > tops.facts && y + screen < tops.start;
      if (standing || reading || byTab || motion.current.still || y >= tops.start || document.documentElement.dataset.leaping) return;
      const next = rests.findIndex((rest) => rest > y);
      if (next < 1) return;
      const from = rests[next - 1]!;
      const share = (y - from) / (rests[next]! - from);
      const to = share > (down ? 0.22 : 0.78) ? rests[next]! : from;
      const way = to - y;
      if (Math.abs(way) < 2) return;
      const time = 320 + Math.min(420, Math.abs(way) * 0.8);
      const began = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - began) / time);
        window.scrollTo(0, y + way * (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2));
        gliding = t < 1 ? requestAnimationFrame(step) : 0;
      };
      gliding = requestAnimationFrame(step);
    };
    const later = () => {
      clearTimeout(idle);
      if (!gliding) idle = window.setTimeout(settle, 170);
    };
    const touching = { on: false };
    const onInput = (event: Event) => {
      stopGlide();
      byTab = event instanceof KeyboardEvent && event.key === 'Tab';
      touching.on = event.type === 'touchstart';
      if (touching.on) clearTimeout(idle);
      else if (event.type !== 'keydown') later();
    };
    const inputs = ['wheel', 'touchstart', 'touchend', 'touchcancel', 'pointerdown', 'keydown'] as const;
    for (const name of inputs) window.addEventListener(name, onInput, { passive: true });

    const update = (jump = false) => {
      const y = window.scrollY;
      const leap = Math.abs(y - lastY) > screen * 1.4;
      if (y !== lastY) down = y > lastY;
      lastY = y;
      root.dataset.at = y < screen * 0.5 ? 'first' : y > tops.start - screen * 0.5 ? 'last' : 'between';
      const was = covered;
      covered = (y > tops.facts && y < tops.start - screen) || y > tops.end;
      net.setShown(!covered);
      const story = storyAt(y, screen, stretches, tops.facts);
      // The last step is set while the questions cover the network, so it needs no way there.
      net.go(story, jump || leap || was || motion.current.still || (story === LAST) !== (before === LAST));
      before = story;
    };
    const measure = () => {
      screen = window.innerHeight;
      wide = document.documentElement.clientWidth;
      const box = (ref: RefObject<HTMLElement | null>) => {
        const r = ref.current?.getBoundingClientRect();
        return r ? { top: r.top + window.scrollY, height: r.height } : { top: 0, height: 0 };
      };
      stretches = IDS.map((id) => {
        const { top, height } = box(parts.stories[id]);
        return { ...STORIES[id], top: Math.max(1, top), end: top + height - screen };
      });
      const facts = box(parts.facts);
      const start = box(parts.start);
      tops = {
        facts: facts.top,
        start: start.top,
        end: start.top + start.height,
      };
      rests = [0, ...stretches.flatMap(({ beats, top, end }) => (
        end - top > screen * 0.5 ? Array.from({ length: beats }, (_, i) => top + ((end - top) * (i + REST / 2)) / beats) : [top]
      )), facts.top, start.top].map(Math.round);
      card = parts.card.current?.getBoundingClientRect() ?? null;
      if (card && !card.width) card = null;
      cardTop = card ? card.top + window.scrollY : 0;
      headline = Math.max(0, ...[...root.querySelectorAll('.home-hero .word')].map((word) => {
        const r = word.getBoundingClientRect();
        return rtl ? wide - r.left : r.right;
      }));
      const header = root.querySelector('header')?.clientHeight ?? 0;
      const inside = (selector: string, from: 'hero' | StoryId | 'start', heading: boolean) => {
        const section = root.querySelector<HTMLElement>(selector);
        const pin = section?.querySelector<HTMLElement>('.pin') ?? section;
        const words = section?.querySelector<HTMLElement>('.told, .words');
        if (!pin || !words) return;
        const base = pin.getBoundingClientRect().top;
        const top = heading ? pin.querySelector('h2')!.getBoundingClientRect().bottom - base : header;
        // On a phone the group labels stand above and below the network, so it leaves them a line or two.
        const labels = from === 'together' && wide < 600 ? 30 : 0;
        spaces[from] = { top: top + labels, bottom: words.getBoundingClientRect().top - base - labels };
      };
      inside('.home-hero', 'hero', false);
      for (const id of IDS) inside(`.home-story.${id}`, id, true);
      inside('.home-start', 'start', false);
      net.resize();
      update(true);
    };
    const onScroll = () => {
      update();
      if (!touching.on) later();
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    const sizes = new ResizeObserver(measure);
    for (const ref of [...IDS.map((id) => parts.stories[id]), parts.facts, parts.start]) if (ref.current) sizes.observe(ref.current);
    const visible = () => { if (document.visibilityState === 'visible') update(true); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearTimeout(idle);
      stopGlide();
      for (const name of inputs) window.removeEventListener(name, onInput);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', visible);
      sizes.disconnect();
      net.destroy();
      network.current = null;
    };
    // The refs are stable; the network is rebuilt only when the page flips side.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rtl]);

  useEffect(() => { network.current?.setPlaying(playing); }, [playing, rtl]);
}

export type { Label, Network };
