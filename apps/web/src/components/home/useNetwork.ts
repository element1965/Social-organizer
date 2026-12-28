import { useEffect, useRef, useState, type RefObject } from 'react';
import { createNetwork, type Face, type Frame, type Network } from './network';

/** Same breakpoint as home.css: the words stand above the network instead of beside it. */
export const STACKED = '(max-width: 900px)';

/** The night sections the network is seen through, with their shot (SHOTS in network.ts). */
const SCENES = { hero: 0, demo: 1, start: 2 } as const;
export type SceneId = keyof typeof SCENES;
const IDS = Object.keys(SCENES) as SceneId[];
/** How long before a section is on the screen its picture is drawn, in pixels. */
const AHEAD = 160;

export interface HomeParts {
  root: RefObject<HTMLElement | null>;
  /** The layer of the canvas. It lies in the page at the section it is drawn for, so the browser scrolls both as one. */
  layer: RefObject<HTMLElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
}

/** In page coordinates. */
interface Place {
  top: number;
  bottom: number;
  /** The part of the page the canvas covers for this section. */
  from: number;
  to: number;
  stage: { x: number; y: number; width: number; height: number };
  /** Where the words beside the network end; null when they are not beside it. */
  words: { side: 'left' | 'right'; edge: number } | null;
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
 * Runs the network behind the night sections. Each of them (`[data-scene]`) has an empty `[data-stage]` the network is
 * centred on, and `[data-words]` it fades out under. The canvas is moved from one of them to the next while neither is
 * on the screen; between those moves scrolling changes nothing it draws. With reduced motion it draws only when something changes.
 */
export function useNetwork(
  parts: HomeParts,
  { still, onReady, onChain }: {
    still: boolean;
    onReady: (ready: boolean) => void;
    onChain: (faces: readonly Face[], shown: number) => void;
  },
): RefObject<Network | null> {
  const network = useRef<Network | null>(null);
  const painted = usePainted();
  const calls = useRef({ onReady, onChain });
  calls.current = { onReady, onChain };

  useEffect(() => {
    const canvas = parts.canvas.current;
    const layer = parts.layer.current;
    const root = parts.root.current;
    if (!painted || !canvas || !layer || !root) return;
    const stacked = window.matchMedia(STACKED);
    let screen = window.innerHeight;
    let wide = document.documentElement.clientWidth;
    let places = new Map<SceneId, Place>();
    let current: SceneId = 'hero';

    const frame = (): Frame => {
      // In pixels of the canvas.
      const place = places.get(current);
      if (!place) return { x: wide / 2, y: screen / 2, room: screen / 2, towards: 'up', fade: [screen * 3, screen * 2] };
      const { stage, words } = place;
      const tall = place.to - place.from;
      const top = stage.y - place.from;
      const bottom = top + stage.height;
      const x = stage.x + stage.width / 2;
      // Out from under the header while the section stands at the top of the screen.
      const under: [number, number] = [place.top + 70 - place.from, place.top + 130 - place.from];
      // The ball rises over the edge of the panel like a dome; you stand just above it.
      if (current === 'demo') {
        const room = Math.min(stage.width * 0.52, stage.height * 0.84);
        return { x, y: bottom - 56, room, towards: 'up', fade: [bottom + 30, bottom], lid: [top - 60, top + 20] };
      }
      const open = current === 'hero';
      if (stacked.matches) {
        const room = Math.min(stage.width * 0.62, stage.height * 0.56);
        return { x, y: top + stage.height / 2, room, towards: 'up', fade: [bottom + 6, bottom - 70], lid: [top - 20, top + 50], bare: true };
      }
      // The chain climbs to the upper right, so you stand left of the middle and below it.
      const room = Math.min(stage.width * 0.62, stage.height * 0.6);
      const at = { x: open ? stage.x + stage.width * 0.36 : x, y: top + stage.height * (open ? 0.6 : 0.5), room, lid: under };
      if (!words) return { ...at, towards: 'up', fade: [tall * 3, tall * 2] };
      return words.side === 'left'
        ? { ...at, towards: 'right', fade: [words.edge - 40, words.edge + 150] }
        : { ...at, towards: 'left', fade: [words.edge + 40, words.edge - 150] };
    };

    let gone = false;
    let stop = () => {};
    const net = createNetwork({
      canvas, root: layer, frame,
      onChain: (faces, shown) => calls.current.onChain(faces, shown),
      onReady: (ready) => {
        // A driver that refuses a shader must not take the page with it.
        if (!ready) stop();
        calls.current.onReady(ready);
      },
    });
    network.current = net;
    if (!net) {
      calls.current.onReady(false);
      return;
    }

    /** Puts the canvas where the current section is. */
    const settle = () => {
      const place = places.get(current);
      if (!place) return;
      layer.style.top = `${place.from}px`;
      layer.style.height = `${place.to - place.from}px`;
      net.resize();
    };
    const update = () => {
      const y = window.scrollY;
      let best = 0;
      let next: SceneId | null = null;
      for (const [id, { from, to }] of places) {
        // A little ahead, so that the picture is there when the section comes.
        const seen = Math.min(to, y + screen + AHEAD) - Math.max(from, y - AHEAD);
        if (to > from && seen > best) {
          best = seen;
          next = id;
        }
      }
      net.setShown(next !== null);
      if (!next || next === current) return;
      current = next;
      settle();
      net.go(SCENES[next], true);
    };
    const measure = () => {
      if (gone) return;
      screen = window.innerHeight;
      wide = document.documentElement.clientWidth;
      const at = window.scrollY;
      places = new Map();
      for (const id of IDS) {
        const section = root.querySelector<HTMLElement>(`[data-scene="${id}"]`);
        const stage = section?.querySelector('[data-stage]')?.getBoundingClientRect();
        if (!section || !stage) continue;
        const box = section.getBoundingClientRect();
        const words = [...section.querySelectorAll('[data-words]')].map((el) => el.getBoundingClientRect());
        const from = Math.min(...words.map((r) => r.left));
        const to = Math.max(...words.map((r) => r.right));
        const middle = stage.left + stage.width / 2;
        const top = box.top + at;
        const bottom = box.bottom + at;
        const y = stage.top + at;
        // The ball is wider than its stage, but no more than by half of it, and never leaves its section.
        const spare = stage.height * 0.5;
        places.set(id, {
          top,
          bottom,
          from: Math.max(top, y - spare),
          to: Math.min(bottom, y + stage.height + spare),
          stage: { x: stage.left, y, width: stage.width, height: stage.height },
          words: !words.length || stacked.matches ? null : (from + to) / 2 < middle ? { side: 'left', edge: to } : { side: 'right', edge: from },
        });
      }
      settle();
      update();
    };
    measure();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', measure);
    // Fonts, opened questions and a longer story all move the sections below them.
    const sizes = new ResizeObserver(measure);
    sizes.observe(root);
    stop = () => {
      gone = true;
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', measure);
      sizes.disconnect();
      net.destroy();
      network.current = null;
    };
    return () => stop();
    // The refs are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [painted]);

  useEffect(() => { network.current?.setPlaying(!still); }, [painted, still]);
  return network;
}

export type { Face, Network };
