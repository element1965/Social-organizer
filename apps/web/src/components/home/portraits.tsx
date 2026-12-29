import { useEffect, type CSSProperties, type RefObject } from 'react';
import { loadPicture } from '../../lib/loadPicture';
import { usePrefersReducedMotion } from '../../lib/scrollPlay';
import film from './icons/people.mp4';
import sheet from './icons/people.webp';

/**
 * The people of the opening's chain: you first, then four handshakes. Generated portraits, nobody real.
 * One silent looped film holds them all: a column for each place in the chain, a row for each person who takes it by
 * turns. The sheet is the film's first frame, for the time before it plays and for readers who ask for less motion.
 */
const PLACES = 5;
const TURNS = 3;
const CELL = 192;
/** Every so often the next place along the chain gets its next person. */
const STEP = 2200;
const FADE = 600;

export function Portrait({ who }: { who: number }) {
  const style: CSSProperties = { backgroundImage: `url(${sheet})`, backgroundPositionX: `${(who * 100) / (PLACES - 1)}%` };
  return <canvas className="home-portrait" width={CELL} height={CELL} style={style} data-portrait={who} />;
}

/** Plays the film on every `Portrait` inside `box` while it is on the screen. */
export function useLivePortraits(box: RefObject<HTMLElement | null>) {
  const still = usePrefersReducedMotion();
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const places = [...root.querySelectorAll<HTMLCanvasElement>('canvas[data-portrait]')]
      .map((canvas) => ({ who: Number(canvas.dataset.portrait), pen: canvas.getContext('2d') }));
    const picture = new Image();
    // Drawn as soon as it is here: the background of a portrait is asked for only once and may have failed.
    const stopLoading = loadPicture(picture, sheet, () => {
      const size = picture.naturalWidth / PLACES;
      for (const { who, pen } of places) pen?.drawImage(picture, who * size, 0, size, size, 0, 0, CELL, CELL);
    });
    if (still) return stopLoading;
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = film;

    let frame = 0;
    let clock = 0;
    let last = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      // The film has 24 frames a second, there is nothing new to show more often.
      const passed = now - last;
      if (passed < 38) return;
      last = now;
      // A phone that saves power may refuse to play: the faces then change by turns as still pictures.
      const source = !video.paused && video.readyState >= 2 ? video : picture;
      if (source === picture && !(picture.complete && picture.naturalWidth)) return;
      clock += Math.min(passed, 100);
      const size = (source === video ? video.videoWidth : picture.naturalWidth) / PLACES;
      for (const { who, pen } of places) {
        if (!pen) continue;
        const since = clock - (who + 1) * STEP;
        const turns = Math.floor(since / (STEP * PLACES)) + 1;
        const fade = turns > 0 ? Math.min(1, (since - (turns - 1) * STEP * PLACES) / FADE) : 1;
        const show = (turn: number, alpha: number) => {
          pen.globalAlpha = alpha;
          pen.drawImage(source, who * size, (turn % TURNS) * size, size, size, 0, 0, CELL, CELL);
        };
        if (fade < 1) show(turns - 1, 1);
        show(Math.max(0, turns), fade);
      }
    };
    const watch = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      if (entry?.isIntersecting) {
        video.play().catch(() => undefined);
        frame = requestAnimationFrame(draw);
      } else video.pause();
    });
    const scene = document.getElementById('top');
    if (scene) watch.observe(scene);
    return () => {
      stopLoading();
      watch.disconnect();
      cancelAnimationFrame(frame);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [box, still]);
}
