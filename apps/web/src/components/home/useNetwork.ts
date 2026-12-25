import { useEffect, useRef, useState, type RefObject } from 'react';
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

/** `lid` is where the heading ends: the network fades out under it. */
interface Space { top: number; bottom: number; lid: number }
const none: Space = { top: 0, bottom: 1, lid: -400 };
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

/** True once the words are on the screen: starting WebGL can hold a cold browser for a while, and they should not wait. */
function usePainted(): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setPainted(true)); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return painted;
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
  const painted = usePainted();
  const calls = useRef({ onReady, onStory });
  calls.current = { onReady, onStory };
  const motion = useRef({ playing, still });
  motion.current = { playing, still };

  useEffect(() => {
    const canvas = parts.canvas.current;
    const root = parts.root.current;
    if (!painted || !canvas || !root) return;
    const stackedQuery = window.matchMedia(STACKED);
    let screen = window.innerHeight;
    let wide = window.innerWidth;
    let stretches: Stretch[] = [];
    let tops = { facts: 1, start: 1, end: 1 };
    let card: DOMRect | null = null;
    let cardTop = 0;
    /** Where the headline ends, from the side the words are on. */
    let headline = 0;
    /** The floating buttons, which labels keep clear of. */
    let dock = { left: 0, right: 0, top: 0, bottom: 0 };
    /** On a phone or an upright tablet: the free height between the heading (or the header) and the words. */
    const spaces: Record<'hero' | StoryId | 'start', Space> = { hero: none, grow: none, together: none, need: none, start: none };

    const frame = (story: number): Frame => {
      if (stackedQuery.matches) {
        const at = (space: Space) => {
          const room = Math.min(wide * 0.5, (space.bottom - space.top) / 1.36, screen * 0.36);
          return { y: space.top + (space.bottom - space.top) * 0.47, room, clear: space.bottom, lid: space.lid };
        };
        const mix = (a: ReturnType<typeof at>, b: ReturnType<typeof at>, t: number) => ({
          y: a.y + (b.y - a.y) * t, room: a.room + (b.room - a.room) * t, clear: a.clear + (b.clear - a.clear) * t, lid: a.lid + (b.lid - a.lid) * t,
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
        return {
          x: wide / 2, y: f.y, room: f.room, towards: 'up', fade: [f.clear + screen * 0.02, f.clear - screen * 0.07],
          lid: [f.lid - 4, f.lid + screen * 0.05],
          area: { left: 8, right: wide - 8, top: f.lid + 6, bottom: f.clear - 6 },
          dock,
        };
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
      const area = { left: rtl ? 8 : words, right: rtl ? wide - words : wide - 8, top: 0, bottom: screen };
      return rtl
        ? { x: wide - x, y, room, towards: 'left', fade: [wide - clear, wide - full], area, dock }
        : { x, y, room, towards: 'right', fade: [clear, full], area, dock };
    };

    let stop = () => {};
    const net = createNetwork({
      canvas, root, frame,
      onStory: (story, wave) => calls.current.onStory(story, wave),
      onReady: (ready) => {
        // A driver that refuses a shader must not take the page with it: the still picture stands in.
        if (!ready) {
          stop();
          for (const mark of ['data-at', 'data-reading', 'data-passing']) root.removeAttribute(mark);
        }
        calls.current.onReady(ready ? net : null);
      },
    });
    network.current = net;
    if (!net) {
      calls.current.onReady(null);
      return;
    }

    let covered = false;
    let before = 0;
    let lastY = window.scrollY;
    let down = true;
    /** Scroll positions at which a step stands still: the opening, the middle of every beat, the questions, the way in. */
    let rests: number[] = [];
    let idle = 0;
    let gliding = 0;
    /** Where the current glide ends. */
    let aim = 0;
    let byTab = false;

    const stopGlide = () => {
      cancelAnimationFrame(gliding);
      gliding = 0;
    };
    const glide = (to: number) => {
      stopGlide();
      const y = window.scrollY;
      const way = to - y;
      if (Math.abs(way) < 2) return;
      aim = to;
      const time = 320 + Math.min(420, Math.abs(way) * 0.8);
      const began = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - began) / time);
        window.scrollTo(0, y + way * (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2));
        gliding = t < 1 ? requestAnimationFrame(step) : 0;
      };
      gliding = requestAnimationFrame(step);
    };
    /**
     * The reader stopped between two steps: finish the step they were heading for, once they are clearly on the way.
     * It never pulls back. Nothing happens on a step that already stands, inside questions taller than the screen,
     * or below the way in; any input takes over at once.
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
      const gap = rests[next]! - from;
      if ((down ? y - from : rests[next]! - y) > gap * 0.2) glide(down ? rests[next]! : from);
    };
    /** Page keys and Space go step by step through the pinned part; a screen at a time they would skip some. */
    const onPage = (event: KeyboardEvent) => {
      const space = event.key === ' ';
      if (!space && event.key !== 'PageDown' && event.key !== 'PageUp') return;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || motion.current.still) return;
      if (event.target instanceof Element && event.target.closest('a, button, input, select, textarea, [role="dialog"], [contenteditable]')) return;
      const up = event.key === 'PageUp' || (space && event.shiftKey);
      const y = gliding ? aim : window.scrollY;
      if (y > (stretches[stretches.length - 1]?.end ?? 0) + 2) return;
      const to = up ? rests.filter((rest) => rest < y - 2).pop() : rests.find((rest) => rest > y + 2);
      if (to == null) return;
      event.preventDefault();
      glide(to);
    };
    const later = () => {
      clearTimeout(idle);
      if (!gliding) idle = window.setTimeout(settle, 170);
    };
    const touching = { on: false };
    const onInput = (event: Event) => {
      if (event.defaultPrevented) return; // a page key, already on its way
      stopGlide();
      byTab = event instanceof KeyboardEvent && event.key === 'Tab';
      touching.on = event.type === 'touchstart';
      if (touching.on) clearTimeout(idle);
      else if (event.type !== 'keydown') later();
    };
    const inputs = ['wheel', 'touchstart', 'touchend', 'touchcancel', 'pointerdown', 'keydown'] as const;
    window.addEventListener('keydown', onPage);
    for (const name of inputs) window.addEventListener(name, onInput, { passive: true });

    const update = (jump = false) => {
      const y = window.scrollY;
      const leap = Math.abs(y - lastY) > screen * 1.4;
      if (y !== lastY) down = y > lastY;
      lastY = y;
      root.dataset.at = y < screen * 0.5 ? 'first' : y > tops.start - screen * 0.5 ? 'last' : 'between';
      const was = covered;
      covered = (y > tops.facts && y < tops.start - screen) || y > tops.end;
      root.toggleAttribute('data-reading', y > tops.facts - screen * 0.4 && y < tops.start - screen * 0.5);
      // Words move under the header everywhere but on the first screen, on a pinned step and on the last screen
      const still = y < 4 || Math.abs(y - tops.start) < 4 || stretches.some(({ top, end }) => y >= top && y <= end);
      root.toggleAttribute('data-passing', !still);
      net.setShown(!covered);
      const story = storyAt(y, screen, stretches, tops.facts);
      // The last step is set while the questions cover the network, so it needs no way there.
      net.go(story, jump || leap || was || motion.current.still || (story === LAST) !== (before === LAST));
      before = story;
    };
    const measure = () => {
      // A turned phone or a resized window keeps the reader on the same step
      const y = window.scrollY;
      const turned = stretches.length > 0 && document.documentElement.clientWidth !== wide && !motion.current.still && y > 0;
      const was = { story: Math.round(storyAt(y, screen, stretches, tops.facts)), facts: y - tops.facts, start: y - tops.start };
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
      )),
      // Questions taller than the screen are read freely, down to the way in
      ...(facts.height > screen * 1.02 ? [] : [facts.top, start.top])].map(Math.round);
      if (turned) {
        const to = was.start > -screen * 0.5 ? start.top + Math.max(0, was.start)
          : was.facts > -screen * 0.5 ? facts.top + Math.max(0, was.facts)
            : rests[Math.min(was.story, LAST - 1)];
        stopGlide();
        if (to != null) window.scrollTo(0, to);
      }
      card = parts.card.current?.getBoundingClientRect() ?? null;
      if (card && !card.width) card = null;
      cardTop = card ? card.top + window.scrollY : 0;
      headline = Math.max(0, ...[...root.querySelectorAll('.home-hero .word')].map((word) => {
        const r = word.getBoundingClientRect();
        return rtl ? wide - r.left : r.right;
      }));
      const header = root.querySelector('header')?.clientHeight ?? 0;
      dock = root.querySelector('.home-dock')?.getBoundingClientRect() ?? dock;
      const inside = (selector: string, from: 'hero' | StoryId | 'start', heading: boolean) => {
        const section = root.querySelector<HTMLElement>(selector);
        const pin = section?.querySelector<HTMLElement>('.pin') ?? section;
        const words = section?.querySelector<HTMLElement>('.told, .words');
        if (!pin || !words) return;
        const base = pin.getBoundingClientRect().top;
        const top = heading ? pin.querySelector('h2')!.getBoundingClientRect().bottom - base : header;
        // On a phone the group labels stand above and below the network, so it leaves them a line or two.
        const labels = from === 'together' && wide < 600 ? 30 : 0;
        spaces[from] = { top: top + labels, bottom: words.getBoundingClientRect().top - base - labels, lid: heading ? top : -screen * 0.4 };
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
    stop = () => {
      clearTimeout(idle);
      stopGlide();
      for (const name of inputs) window.removeEventListener(name, onInput);
      window.removeEventListener('keydown', onPage);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', visible);
      sizes.disconnect();
      net.destroy();
      network.current = null;
    };
    return () => stop();
    // The refs are stable; the network is rebuilt only when the page flips side.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rtl, painted]);

  useEffect(() => { network.current?.setPlaying(playing); }, [playing, rtl, painted]);
}

export type { Label, Network };
