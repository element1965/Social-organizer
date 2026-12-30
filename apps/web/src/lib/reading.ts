import { READING_LIMITS, type LandingPart, type LandingReading } from '@so/shared';
import { counted, post } from './visits';

/** A section passed on the way to another one was not read. */
const GLANCE_MS = 1000;
/** Without a scroll, a pointer or a key for this long, nobody is reading any more. */
const IDLE_MS = 60_000;
const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

// Since the site was opened: coming back to the landing from another page continues the same reading.
const reached = new Set<LandingPart>();
let depth = 0;
let sentDepth = 0;

/**
 * Which sections of the landing hold the reader: how long each was on the screen, how far down the page was read and
 * where it was pressed. A section is on the screen while at least half of it, or half of the window, shows it, so two
 * short ones can count together. A report goes out when the page is hidden or left, with what is new since the last
 * one; nothing is sent while reading.
 */
export function countReading(page: HTMLElement): (() => void) | undefined {
  if (!counted() || !('IntersectionObserver' in window)) return undefined;
  const opened = performance.now();
  const time = new Map<LandingPart, number>();
  const since = new Map<LandingPart, number>();
  const shown = new Set<LandingPart>();
  let clicks: LandingReading['clicks'] = [];
  let pressed = 0;
  let size: LandingReading['size'] | undefined;
  let running = document.visibilityState === 'visible';
  let active = opened;

  const measure = () => {
    const { scrollWidth, scrollHeight } = document.documentElement;
    size = { pageW: scrollWidth, pageH: scrollHeight, viewportW: window.innerWidth, viewportH: window.innerHeight };
    depth = Math.max(depth, Math.min(100, Math.round(((window.scrollY + window.innerHeight) / scrollHeight) * 100)));
  };

  const stop = (part: LandingPart) => {
    const from = since.get(part);
    if (from === undefined) return;
    since.delete(part);
    time.set(part, (time.get(part) ?? 0) + Math.max(0, Math.min(performance.now(), active + IDLE_MS) - from));
  };
  const pause = () => {
    running = false;
    for (const part of [...since.keys()]) stop(part);
  };
  const resume = () => {
    if (document.visibilityState !== 'visible') return;
    running = true;
    active = performance.now();
    for (const part of shown) if (!since.has(part)) since.set(part, active);
  };
  /** Runs on every scroll and pointer move, so it only compares two numbers. */
  const act = () => {
    const now = performance.now();
    if (running && now - active > IDLE_MS) pause();
    if (running) active = now;
    else resume();
  };

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting, intersectionRect, boundingClientRect } of entries) {
      const part = (target as HTMLElement).dataset.part as LandingPart;
      const half = Math.min(boundingClientRect.height, window.innerHeight) / 2;
      if (isIntersecting && intersectionRect.height >= half) {
        shown.add(part);
        if (running && !since.has(part)) since.set(part, performance.now());
      } else {
        shown.delete(part);
        stop(part);
      }
    }
    measure();
  }, { threshold: STEPS });
  page.querySelectorAll('[data-part]').forEach((el) => observer.observe(el));

  const report = () => {
    pause();
    // A redirect passes through the landing faster than this.
    if (!size || performance.now() - opened < GLANCE_MS) return;
    const parts: LandingReading['parts'] = [];
    for (const [part, ms] of time) {
      if (ms < GLANCE_MS) continue;
      parts.push([part, Math.min(READING_LIMITS.seconds, Math.round(ms / 1000)), reached.has(part) ? 0 : 1]);
      reached.add(part);
      time.delete(part);
    }
    const deeper = depth > sentDepth;
    if (!parts.length && !clicks.length && !deeper) return;
    post('/api/visit/reading', { parts, depth: deeper ? depth : undefined, size, clicks } satisfies LandingReading);
    sentDepth = depth;
    clicks = [];
  };

  const onClick = (event: MouseEvent) => {
    // A key press on a button is a click without a place.
    if (!event.detail || pressed >= READING_LIMITS.clicks) return;
    pressed += 1;
    measure();
    clicks.push([event.clientX, event.clientY, event.pageX, event.pageY].map((n) => Math.max(0, Math.round(n))) as [number, number, number, number]);
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') return resume();
    measure();
    report();
  };
  const listening = new AbortController();
  const quiet = { passive: true, signal: listening.signal };
  document.addEventListener('click', onClick, { ...quiet, capture: true });
  document.addEventListener('visibilitychange', onVisibility, quiet);
  for (const sign of ['scroll', 'pointermove', 'pointerdown', 'keydown', 'focus']) window.addEventListener(sign, act, quiet);
  window.addEventListener('blur', pause, quiet);
  window.addEventListener('pagehide', report, quiet);
  return () => {
    listening.abort();
    observer.disconnect();
    // The landing is already gone from the page here, so its size is the last one measured.
    report();
  };
}
